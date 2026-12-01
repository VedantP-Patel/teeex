import * as Y from 'yjs';
import { Awareness, encodeAwarenessUpdate, applyAwarenessUpdate } from 'y-protocols/awareness';
import * as buffer from 'lib0/buffer';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { getSupabaseClient, getAuthUid } from './supabaseClient';
import type { Collaborator, ProjectFile, ReviewComment, TrackedChange } from '../types/latex';

export const CHUNK_SIZE = 48000; // 48KB max slice to stay safely under WebSocket message limits

export interface YjsWireMessage {
  type: 'sync-step-1' | 'sync-step-2' | 'update' | 'chunk' | 'awareness';
  senderId: string;
  data?: string; // Base64 encoded payload
  transferId?: string;
  chunkIndex?: number;
  totalChunks?: number;
}

export interface PeerCursorInfo {
  fileId: string;
  line: number;
  col: number;
  anchor?: number;
  head?: number;
  updatedAt: number;
}

export class SupabaseYjsProvider {
  public projectId: string;
  public ydoc: Y.Doc;
  public awareness: Awareness;
  public selfUser: Collaborator;

  private supabaseChannel: RealtimeChannel | null = null;
  private localBroadcast: BroadcastChannel | null = null;
  private undoManagers: Map<string, Y.UndoManager> = new Map();
  private pendingChunkTransfers: Map<string, { total: number; chunks: Map<number, Uint8Array> }> = new Map();

  public isDestroyed = false;
  public shareToken?: string | null;
  private peerListeners: Set<(peers: Collaborator[]) => void> = new Set();
  private lastAwarenessBroadcastTime = 0;
  private pendingAwarenessTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingDocSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private idleCompactionTimer: ReturnType<typeof setTimeout> | null = null;
  private isChannelSubscribed = false;
  private pendingWireMessages: YjsWireMessage[] = [];
  private lastSavedStateVector = '';
  private cloudStateVersion = 1;
  private onDocSaveCallback?: (files: ProjectFile[]) => void;
  private hasReceivedRemoteSync = false;
  private p2pSocket: WebSocket | null = null;
  private rtcPeers: Map<string, { pc: RTCPeerConnection; dc: RTCDataChannel | null }> = new Map();
  private initSeedTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    projectId: string,
    selfUser: Collaborator,
    initialFiles?: ProjectFile[],
    onDocSave?: (files: ProjectFile[]) => void,
    shareToken?: string | null
  ) {
    this.projectId = projectId;
    this.selfUser = selfUser;
    this.onDocSaveCallback = onDocSave;
    this.shareToken = shareToken;

    // 1. Initialize root Y.Doc and Awareness
    this.ydoc = new Y.Doc({ gc: true });
    this.awareness = new Awareness(this.ydoc);

    // Seed initial files into Y.Text instances if provided
    if (initialFiles && initialFiles.length > 0) {
      this.initFiles(initialFiles);
    }

    // Configure local awareness state with current user profile
    this.awareness.setLocalStateField('user', {
      id: selfUser.id,
      name: selfUser.name,
      color: selfUser.color,
      colorLight: selfUser.color + '33',
      avatar: selfUser.avatar || selfUser.name.substring(0, 2).toUpperCase(),
    });
    this.awareness.setLocalStateField('clientCursor', {
      fileId: 'main.tex',
      line: 1,
      col: 1,
      updatedAt: Date.now(),
    });

    // 2. Set up Yjs local update listener
    this.ydoc.on('update', (update: Uint8Array, origin: unknown) => {
      // Do not re-broadcast updates that originated from our own remote provider
      if (origin === this) return;

      this.broadcastUpdate(update);
      this.scheduleDocSave();
      this.scheduleIdleCompaction();
    });

    // 3. Set up Awareness local change listener
    this.awareness.on('change', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) => {
      // Emit to subscribers
      this.notifyPeerListeners();

      // Broadcast local awareness changes to peers (throttled at 60ms)
      const localClientId = this.ydoc.clientID;
      if (added.includes(localClientId) || updated.includes(localClientId) || removed.includes(localClientId)) {
        this.throttleBroadcastAwareness();
      }
    });

    // 4. Initialize Local BroadcastChannel transport (same-browser / multi-tab / offline fallback)
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.localBroadcast = new BroadcastChannel(`teeex_yjs_${projectId}`);
        this.localBroadcast.onmessage = (event) => {
          this.handleWireMessage(event.data as YjsWireMessage);
        };
      } catch (err) {
        console.warn('[SupabaseYjsProvider] BroadcastChannel fallback unavailable:', err);
      }
    }

    // 5. Initialize Supabase Realtime transport (cross-machine / cloud)
    this.initSupabaseRealtime();

    // 5b. Serverless $0 WebRTC P2P fallback when sharing without Supabase
    if (!getSupabaseClient(this.shareToken) && this.shareToken) {
      this.initServerlessP2P();
    }

    // 6. Broadcast initial sync step 1
    this.sendSyncStep1();
  }

  // ============================================================================
  // File & CRDT Text Management
  // ============================================================================

  public getText(fileId: string): Y.Text {
    return this.ydoc.getText(`file:${fileId}`);
  }

  public initFiles(files: ProjectFile[]) {
    if (this.hasSeededOrContent()) return;

    // Owners seed immediately via idempotent CRDT meta guard.
    // Non-owner collaborators wait for remote sync-step-2/update (up to 1200ms fallback)
    // and re-check the replicated `__teeex_meta.seeded` flag so concurrent peers never double-insert.
    if (this.selfUser.role === 'owner' || !this.selfUser.role) {
      this.doSeedFiles(files);
    } else {
      if (this.initSeedTimer) clearTimeout(this.initSeedTimer);
      this.initSeedTimer = setTimeout(() => {
        this.initSeedTimer = null;
        if (!this.isDestroyed && !this.hasReceivedRemoteSync && !this.hasSeededOrContent()) {
          this.doSeedFiles(files);
        }
      }, 1200);
    }
  }

  private hasSeededOrContent(): boolean {
    if (this.ydoc.getMap<boolean>('__teeex_meta').get('seeded') === true) {
      return true;
    }
    for (const key of this.ydoc.share.keys()) {
      if (key.startsWith('file:') && this.ydoc.getText(key).length > 0) {
        return true;
      }
    }
    return false;
  }

  private doSeedFiles(files: ProjectFile[]) {
    this.ydoc.transact(() => {
      const meta = this.ydoc.getMap<boolean>('__teeex_meta');
      if (meta.get('seeded') === true) return;
      meta.set('seeded', true);
      for (const file of files) {
        const ytext = this.getText(file.id);
        if (ytext.length === 0 && file.content) {
          ytext.insert(0, file.content);
        }
      }
    }, this);
  }

  public getDoc(): Y.Doc {
    return this.ydoc;
  }

  public getUndoManager(fileId: string): Y.UndoManager {
    let um = this.undoManagers.get(fileId);
    if (!um) {
      um = new Y.UndoManager(this.getText(fileId), {
        trackedOrigins: new Set([null, undefined, 'local-editor']), // track local keystrokes and local-editor transactions
      });
      this.undoManagers.set(fileId, um);
    }
    return um;
  }

  public getCommentsArray(): Y.Array<ReviewComment> {
    return this.ydoc.getArray<ReviewComment>('project-comments');
  }

  public getTrackedChangesArray(): Y.Array<TrackedChange> {
    return this.ydoc.getArray<TrackedChange>('project-tracked-changes');
  }

  public getMetadataMap(): Y.Map<unknown> {
    return this.ydoc.getMap<unknown>('project-metadata');
  }

  // ============================================================================
  // Transport Initialization
  // ============================================================================

  private initSupabaseRealtime() {
    const supabase = getSupabaseClient(this.shareToken);
    if (!supabase) return;

    try {
      const channelName = `teeex:collab:${this.projectId}`;
      // Remove any stale channel with the same topic on the cached SupabaseClient
      // so `.on(...)` never throws "cannot add callbacks after subscribe()".
      const existingChannels = typeof supabase.getChannels === 'function' ? supabase.getChannels() : [];
      for (const ch of existingChannels) {
        if (ch.topic === `realtime:${channelName}` || ch.topic === channelName) {
          void supabase.removeChannel(ch);
        }
      }

      this.supabaseChannel = supabase.channel(channelName, {
        config: {
          broadcast: { self: false },
          presence: { key: this.selfUser.id },
        },
      });

      // Handle incoming broadcast messages
      this.supabaseChannel
        .on('broadcast', { event: 'yjs-wire' }, ({ payload }) => {
          this.handleWireMessage(payload as YjsWireMessage);
        })
        .on('presence', { event: 'sync' }, () => {
          this.syncPeersFromSupabasePresence();
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            this.isChannelSubscribed = true;

            // Track presence on the channel
            this.supabaseChannel?.track({
              user: this.selfUser,
              clientCursor: { line: 1, col: 1, fileId: 'main.tex' },
              onlineAt: Date.now(),
            });

            // Flush buffered messages queued before WebSocket channel completed subscription
            if (this.pendingWireMessages.length > 0) {
              const pending = [...this.pendingWireMessages];
              this.pendingWireMessages = [];
              for (const msg of pending) {
                try {
                  this.supabaseChannel?.send({
                    type: 'broadcast',
                    event: 'yjs-wire',
                    payload: msg,
                  });
                } catch { }
              }
            }

            // Handshake: Send sync-step-1 to discover peer states
            this.sendSyncStep1();
          } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
            this.isChannelSubscribed = false;
          }
        });
    } catch (err) {
      console.warn('[SupabaseYjsProvider] Failed to initialize Supabase Realtime channel:', err);
    }
  }

  // ============================================================================
  // Message Handling & Binary Chunking
  // ============================================================================

  private initServerlessP2P() {
    if (typeof WebSocket === 'undefined' || typeof RTCPeerConnection === 'undefined') return;
    const relayUrl =
      (typeof import.meta !== 'undefined' && import.meta.env?.VITE_P2P_SIGNALING_URL) ||
      'wss://relay.damus.io';
    const topic = `teeex-p2p-${this.projectId}`;

    try {
      const ws = new WebSocket(relayUrl);
      this.p2pSocket = ws;

      const sendSignal = (payload: Record<string, unknown>) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const msg = JSON.stringify({
          ...payload,
          room: topic,
          from: this.selfUser.id,
        });
        ws.send(JSON.stringify(['EVENT', { kind: 29292, tags: [['t', topic]], content: msg, created_at: Math.floor(Date.now() / 1000) }]));
      };

      const createPeer = (peerId: string, initiator: boolean) => {
        if (this.rtcPeers.has(peerId) || this.isDestroyed) return;
        const pc = new RTCPeerConnection({
          iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
        });
        const entry: { pc: RTCPeerConnection; dc: RTCDataChannel | null } = { pc, dc: null };
        this.rtcPeers.set(peerId, entry);

        const attachChannel = (dc: RTCDataChannel) => {
          entry.dc = dc;
          dc.onopen = () => {
            const sv = Y.encodeStateVector(this.ydoc);
            dc.send(JSON.stringify({ type: 'sync-step-1', senderId: this.selfUser.id, data: buffer.toBase64(sv) }));
          };
          dc.onmessage = (ev) => {
            try {
              this.handleWireMessage(JSON.parse(String(ev.data)) as YjsWireMessage);
            } catch { /* ignore malformed peer msg */ }
          };
        };

        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            sendSignal({ signalType: 'ice', to: peerId, candidate: ev.candidate });
          }
        };

        if (initiator) {
          attachChannel(pc.createDataChannel('teeex-yjs'));
          void pc.createOffer().then(async (offer) => {
            await pc.setLocalDescription(offer);
            sendSignal({ signalType: 'offer', to: peerId, sdp: offer });
          }).catch(() => {});
        } else {
          pc.ondatachannel = (ev) => attachChannel(ev.channel);
        }
      };

      ws.onopen = () => {
        ws.send(JSON.stringify(['REQ', `sub-${topic}`, { kinds: [29292], '#t': [topic], limit: 0 }]));
        sendSignal({ signalType: 'hello' });
      };

      ws.onmessage = async (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as unknown[];
          if (!Array.isArray(parsed) || parsed[0] !== 'EVENT') return;
          const eventObj = parsed[2] as { content?: string } | undefined;
          if (!eventObj?.content) return;
          const sig = JSON.parse(eventObj.content) as Record<string, any>;
          if (sig.room !== topic || !sig.from || sig.from === this.selfUser.id) return;
          if (sig.to && sig.to !== this.selfUser.id) return;

          if (sig.signalType === 'hello') {
            createPeer(sig.from, this.selfUser.id < sig.from);
          } else if (sig.signalType === 'offer' && sig.sdp) {
            createPeer(sig.from, false);
            const entry = this.rtcPeers.get(sig.from);
            if (entry) {
              await entry.pc.setRemoteDescription(sig.sdp);
              const answer = await entry.pc.createAnswer();
              await entry.pc.setLocalDescription(answer);
              sendSignal({ signalType: 'answer', to: sig.from, sdp: answer });
            }
          } else if (sig.signalType === 'answer' && sig.sdp) {
            const entry = this.rtcPeers.get(sig.from);
            if (entry && entry.pc.signalingState === 'have-local-offer') {
              await entry.pc.setRemoteDescription(sig.sdp);
            }
          } else if (sig.signalType === 'ice' && sig.candidate) {
            const entry = this.rtcPeers.get(sig.from);
            if (entry) {
              await entry.pc.addIceCandidate(sig.candidate).catch(() => {});
            }
          }
        } catch {
          // Ignore malformed relay frames
        }
      };
    } catch {
      // Non-fatal: BroadcastChannel & optional Supabase remain active
    }
  }

  private sendWireMessage(msg: YjsWireMessage) {
    if (this.isDestroyed) return;

    // 1. Post to local BroadcastChannel (for other tabs)
    try {
      this.localBroadcast?.postMessage(msg);
    } catch { }

    // 1b. Post to any open serverless WebRTC P2P data channels
    if (this.rtcPeers.size > 0) {
      const serialized = JSON.stringify(msg);
      for (const peer of this.rtcPeers.values()) {
        if (peer.dc?.readyState === 'open') {
          try {
            peer.dc.send(serialized);
          } catch { }
        }
      }
    }

    // 2. Post to Supabase Realtime Broadcast (for remote peers)
    if (this.supabaseChannel) {
      if (this.isChannelSubscribed) {
        try {
          this.supabaseChannel.send({
            type: 'broadcast',
            event: 'yjs-wire',
            payload: msg,
          });
        } catch { }
      } else {
        // Buffer until WebSocket handshake finishes to avoid REST fallback warning
        this.pendingWireMessages.push(msg);
        if (this.pendingWireMessages.length > 50) {
          this.pendingWireMessages.shift();
        }
      }
    }
  }

  private broadcastUpdate(update: Uint8Array) {
    if (update.byteLength <= CHUNK_SIZE) {
      this.sendWireMessage({
        type: 'update',
        senderId: this.selfUser.id,
        data: buffer.toBase64(update),
      });
    } else {
      // Chunk large update into slices
      const transferId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `xfer_${crypto.randomUUID()}`
          : `xfer_${Date.now().toString(36)}`;
      const totalChunks = Math.ceil(update.byteLength / CHUNK_SIZE);

      for (let i = 0; i < totalChunks; i++) {
        const start = i * CHUNK_SIZE;
        const end = Math.min(start + CHUNK_SIZE, update.byteLength);
        const slice = update.subarray(start, end);

        this.sendWireMessage({
          type: 'chunk',
          senderId: this.selfUser.id,
          transferId,
          chunkIndex: i,
          totalChunks,
          data: buffer.toBase64(slice),
        });
      }
    }
  }

  private sendSyncStep1() {
    const stateVector = Y.encodeStateVector(this.ydoc);
    this.sendWireMessage({
      type: 'sync-step-1',
      senderId: this.selfUser.id,
      data: buffer.toBase64(stateVector),
    });
  }

  private handleWireMessage(msg: YjsWireMessage) {
    if (!msg || msg.senderId === this.selfUser.id || this.isDestroyed) return;

    switch (msg.type) {
      case 'sync-step-1': {
        if (!msg.data) return;
        try {
          const peerVector = buffer.fromBase64(msg.data);
          const diffUpdate = Y.encodeStateAsUpdate(this.ydoc, peerVector);
          // Send back sync-step-2 with the missing updates
          if (diffUpdate.byteLength <= CHUNK_SIZE) {
            this.sendWireMessage({
              type: 'sync-step-2',
              senderId: this.selfUser.id,
              data: buffer.toBase64(diffUpdate),
            });
          } else {
            this.broadcastUpdate(diffUpdate);
          }
        } catch (err) {
          console.warn('[SupabaseYjsProvider] Error handling sync-step-1:', err);
        }
        break;
      }

      case 'sync-step-2':
      case 'update': {
        if (!msg.data) return;
        try {
          this.hasReceivedRemoteSync = true;
          if (this.initSeedTimer) {
            clearTimeout(this.initSeedTimer);
            this.initSeedTimer = null;
          }
          const update = buffer.fromBase64(msg.data);
          Y.applyUpdate(this.ydoc, update, this);
        } catch (err) {
          console.warn(`[SupabaseYjsProvider] Error applying ${msg.type}:`, err);
        }
        break;
      }

      case 'chunk': {
        if (!msg.transferId || msg.chunkIndex === undefined || !msg.totalChunks || !msg.data) return;
        let transfer = this.pendingChunkTransfers.get(msg.transferId);
        if (!transfer) {
          transfer = { total: msg.totalChunks, chunks: new Map() };
          this.pendingChunkTransfers.set(msg.transferId, transfer);
        }

        transfer.chunks.set(msg.chunkIndex, buffer.fromBase64(msg.data));

        if (transfer.chunks.size === transfer.total) {
          // Reassemble all slices
          let totalLength = 0;
          for (let i = 0; i < transfer.total; i++) {
            totalLength += transfer.chunks.get(i)?.byteLength || 0;
          }

          const completeUpdate = new Uint8Array(totalLength);
          let offset = 0;
          for (let i = 0; i < transfer.total; i++) {
            const chunk = transfer.chunks.get(i);
            if (chunk) {
              completeUpdate.set(chunk, offset);
              offset += chunk.byteLength;
            }
          }

          this.pendingChunkTransfers.delete(msg.transferId);
          try {
            Y.applyUpdate(this.ydoc, completeUpdate, this);
          } catch (err) {
            console.warn('[SupabaseYjsProvider] Error applying reassembled chunk update:', err);
          }
        }
        break;
      }

      case 'awareness': {
        if (!msg.data) return;
        try {
          const awarenessUpdate = buffer.fromBase64(msg.data);
          applyAwarenessUpdate(this.awareness, awarenessUpdate, this);
        } catch (err) {
          console.warn('[SupabaseYjsProvider] Error applying awareness update:', err);
        }
        break;
      }
    }
  }

  // ============================================================================
  // Awareness & Cursor Throttling
  // ============================================================================

  public setLocalCursor(fileId: string, line: number, col: number, anchor?: number, head?: number) {
    if (this.isDestroyed) return;

    this.awareness.setLocalStateField('clientCursor', {
      fileId,
      line,
      col,
      anchor,
      head,
      updatedAt: Date.now(),
    });
  }

  private throttleBroadcastAwareness() {
    const now = Date.now();
    const elapsed = now - this.lastAwarenessBroadcastTime;

    if (elapsed >= 60) {
      this.lastAwarenessBroadcastTime = now;
      this.doBroadcastAwareness();
    } else if (!this.pendingAwarenessTimer) {
      this.pendingAwarenessTimer = setTimeout(() => {
        this.pendingAwarenessTimer = null;
        this.lastAwarenessBroadcastTime = Date.now();
        this.doBroadcastAwareness();
      }, 60 - elapsed);
    }
  }

  private doBroadcastAwareness() {
    if (this.isDestroyed) return;
    try {
      const awarenessUpdate = encodeAwarenessUpdate(this.awareness, [this.ydoc.clientID]);
      this.sendWireMessage({
        type: 'awareness',
        senderId: this.selfUser.id,
        data: buffer.toBase64(awarenessUpdate),
      });
    } catch { }
  }

  // ============================================================================
  // Peer State & Presence Extraction
  // ============================================================================

  public onPeersChange(callback: (peers: Collaborator[]) => void): () => void {
    this.peerListeners.add(callback);
    callback(this.getConnectedPeers());
    return () => this.peerListeners.delete(callback);
  }

  private notifyPeerListeners() {
    const peers = this.getConnectedPeers();
    for (const listener of this.peerListeners) {
      listener(peers);
    }
  }

  public getConnectedPeers(): Collaborator[] {
    const states = this.awareness.getStates();
    const peers: Collaborator[] = [];
    const localId = this.ydoc.clientID;

    for (const [clientId, state] of states.entries()) {
      if (clientId === localId) continue;

      const user = state.user as { id?: string; name?: string; color?: string; avatar?: string } | undefined;
      const clientCursor = (state.clientCursor || (state.cursor && typeof state.cursor.line === 'number' ? state.cursor : undefined)) as PeerCursorInfo | undefined;

      if (user && user.name) {
        peers.push({
          id: user.id || `client_${clientId}`,
          name: user.name,
          color: user.color || '#38bdf8',
          avatar: user.avatar || user.name.substring(0, 2).toUpperCase(),
          cursorLine: (clientCursor && typeof clientCursor.line === 'number') ? clientCursor.line : 1,
          cursorCol: (clientCursor && typeof clientCursor.col === 'number') ? clientCursor.col : 1,
          activeFile: (clientCursor && typeof clientCursor.fileId === 'string') ? clientCursor.fileId : 'main.tex',
          status: 'active',
          isSelf: false,
        });
      }
    }

    return peers;
  }

  private syncPeersFromSupabasePresence() {
    if (!this.supabaseChannel) return;
    try {
      void this.supabaseChannel.presenceState();
      // Combine with local awareness states
      this.notifyPeerListeners();
    } catch { }
  }

  // ============================================================================
  // Debounced Persistence
  // ============================================================================

  private scheduleDocSave() {
    if (this.pendingDocSaveTimer) clearTimeout(this.pendingDocSaveTimer);
    this.pendingDocSaveTimer = setTimeout(() => {
      this.pendingDocSaveTimer = null;
      this.persistActiveFiles();
    }, 2000);
  }

  public persistActiveFiles() {
    if (this.isDestroyed || !this.onDocSaveCallback) return;

    // Build updated ProjectFile array from Y.Text contents
    const fileKeys = Array.from(this.ydoc.share.keys()).filter((k) => k.startsWith('file:'));
    const files: ProjectFile[] = [];

    for (const key of fileKeys) {
      const fileId = key.replace('file:', '');
      const ytext = this.ydoc.getText(key);
      const isBib = fileId.endsWith('.bib');
      files.push({
        id: fileId,
        name: fileId,
        content: ytext.toString(),
        type: isBib ? 'bib' : 'tex',
      });
    }

    if (files.length > 0) {
      this.onDocSaveCallback(files);
      this.saveSnapshotToCloud().catch(() => { });
    }
  }

  private scheduleIdleCompaction() {
    if (this.idleCompactionTimer) clearTimeout(this.idleCompactionTimer);
    this.idleCompactionTimer = setTimeout(() => {
      this.idleCompactionTimer = null;
      void this.compactSnapshotIfLeader();
    }, 30000);
  }

  private async compactSnapshotIfLeader() {
    if (this.isDestroyed) return;
    // Elect lowest clientID among active Awareness peers as single compactor
    const clientIds = Array.from(this.awareness.getStates().keys());
    const leaderId = clientIds.length > 0 ? Math.min(...clientIds) : this.ydoc.clientID;
    if (leaderId !== this.ydoc.clientID) return;

    const supabase = getSupabaseClient(this.shareToken);
    if (!supabase) return;
    const uid = await getAuthUid();
    if (!uid) return;

    try {
      const compactedSnapshot = buffer.toBase64(Y.encodeStateAsUpdate(this.ydoc));
      const stateVector = buffer.toBase64(Y.encodeStateVector(this.ydoc));
      const { data, error } = await supabase.rpc('compact_project_crdt_state', {
        p_project_id: this.projectId,
        p_compacted_snapshot: compactedSnapshot,
        p_state_vector: stateVector,
        p_expected_version: this.cloudStateVersion,
      });
      if (!error && typeof data === 'number') {
        this.cloudStateVersion = data;
        this.lastSavedStateVector = stateVector;
      }
    } catch {
      // Non-fatal: falls back cleanly if 0005 RPC is not yet applied
    }
  }

  public async saveSnapshotToCloud() {
    const supabase = getSupabaseClient(this.shareToken);
    if (!supabase) return;

    const uid = await getAuthUid();
    // Allow saving if authenticated OR if holding an edit capability token
    if (!uid && (!this.shareToken || !this.shareToken.startsWith('ed_'))) return;

    try {
      const stateVector = buffer.toBase64(Y.encodeStateVector(this.ydoc));
      if (stateVector === this.lastSavedStateVector) return;

      const snapshot = buffer.toBase64(Y.encodeStateAsUpdate(this.ydoc));

      if (!uid && this.shareToken) {
        const { data: nextVersion, error: rpcError } = await supabase.rpc('upsert_shared_crdt_state', {
          p_project_id: this.projectId,
          p_token: this.shareToken,
          p_snapshot: snapshot,
          p_state_vector: stateVector,
        });
        if (!rpcError) {
          this.lastSavedStateVector = stateVector;
          if (typeof nextVersion === 'number') {
            this.cloudStateVersion = nextVersion;
          }
          return;
        }
        if (rpcError.code !== 'PGRST202') return;
      }

      const { error } = await supabase.from('project_crdt_states').upsert(
        {
          project_id: this.projectId,
          snapshot,
          state_vector: stateVector,
          updated_at: new Date().toISOString(),
          updated_by: uid ?? null,
        },
        { onConflict: 'project_id' }
      );
      if (!error) {
        this.lastSavedStateVector = stateVector;
      }
    } catch (err) {
      console.warn('[SupabaseYjsProvider] Cloud snapshot save notice:', err);
    }
  }

  public async loadSnapshotFromCloud(): Promise<boolean> {
    if (!this.projectId) return false;
    const supabase = getSupabaseClient(this.shareToken);
    if (!supabase) return false;

    try {
      const uid = await getAuthUid();
      if (!uid && !this.shareToken) return false;

      let data: { snapshot?: string; state_vector?: string; state_version?: number } | null = null;
      let error: { code?: string; message?: string } | null = null;

      if (!uid && this.shareToken) {
        const rpcRes = await supabase.rpc('get_shared_crdt_state', {
          p_project_id: this.projectId,
          p_token: this.shareToken,
        });
        data = Array.isArray(rpcRes.data) ? (rpcRes.data[0] ?? null) : rpcRes.data;
        error = rpcRes.error;
      }

      if (uid || (!uid && this.shareToken && error?.code === 'PGRST202')) {
        const tableRes = await supabase
          .from('project_crdt_states')
          .select('snapshot, state_vector, state_version')
          .eq('project_id', this.projectId)
          .maybeSingle();
        data = tableRes.data;
        error = tableRes.error;
      }

      if (!error && data && data.snapshot) {
        const update = buffer.fromBase64(data.snapshot);
        Y.applyUpdate(this.ydoc, update, this);
        if (typeof data.state_vector === 'string') {
          this.lastSavedStateVector = data.state_vector;
        }
        if (typeof data.state_version === 'number') {
          this.cloudStateVersion = data.state_version;
        }
        return true;
      }
    } catch (err) {
      console.warn('[SupabaseYjsProvider] Cloud snapshot load notice:', err);
    }
    return false;
  }

  // ============================================================================
  // Teardown & Lifecycle
  // ============================================================================

  public destroy() {
    this.isDestroyed = true;
    this.isChannelSubscribed = false;
    this.pendingWireMessages = [];

    if (this.pendingAwarenessTimer) {
      clearTimeout(this.pendingAwarenessTimer);
      this.pendingAwarenessTimer = null;
    }
    if (this.pendingDocSaveTimer) {
      clearTimeout(this.pendingDocSaveTimer);
      this.pendingDocSaveTimer = null;
    }
    if (this.idleCompactionTimer) {
      clearTimeout(this.idleCompactionTimer);
      this.idleCompactionTimer = null;
    }
    if (this.initSeedTimer) {
      clearTimeout(this.initSeedTimer);
      this.initSeedTimer = null;
    }

    try {
      this.p2pSocket?.close();
      this.p2pSocket = null;
    } catch { }

    for (const peer of this.rtcPeers.values()) {
      try { peer.dc?.close(); } catch { }
      try { peer.pc.close(); } catch { }
    }
    this.rtcPeers.clear();

    try {
      this.awareness.destroy();
    } catch { }

    try {
      this.localBroadcast?.close();
    } catch { }

    try {
      if (this.supabaseChannel) {
        const channel = this.supabaseChannel;
        this.supabaseChannel = null;
        channel.unsubscribe();
        getSupabaseClient(this.shareToken)?.removeChannel(channel);
      }
    } catch { }

    this.peerListeners.clear();
    this.undoManagers.clear();
    this.pendingChunkTransfers.clear();
    this.ydoc.destroy();
  }
}
