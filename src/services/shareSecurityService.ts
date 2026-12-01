/**
 * Teeex Studio — Cryptographically Secure Share Links & Capability Tokens
 * 
 * Protects projects against privilege escalation attacks where viewers alter query params
 * (e.g. changing role=viewer to role=editor) to gain unauthorized edit/owner privileges.
 * 
 * Uses a one-way SHA-256 capability hash ladder:
 * - Edit Token: ed_<random_32_hex>
 * - View Token: vw_<sha256(roomId + ':' + editToken).substring(0, 24)>
 * 
 * Given a View Token (vw_...), it is mathematically impossible to compute
 * the Edit Token (ed_...) due to SHA-256 one-way pre-image resistance.
 */

import { getSupabaseClient } from './supabaseClient';

export interface RoomShareTokens {
  editToken: string;
  viewToken: string;
  createdAt: number;
  expiresAt: number | null; // Milliseconds timestamp, null = Never
  isRevoked?: boolean;
}

export interface TokenCapabilityHashes {
  editTokenHash: string;
  viewTokenHash: string;
  shareTokensRevoked: boolean;
  shareTokensExpiresAt: string | null;
}

/**
 * Asynchronous cryptographic SHA-256 via Web Crypto API (SubtleCrypto).
 * Non-blocking, standards-compliant, and fully preserves UTF-8 non-ASCII characters.
 */
export async function sha256(str: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const enc = new TextEncoder();
    const data = enc.encode(str);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuffer))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return sha256Sync(str);
}

// Synchronous SHA-256 with full UTF-8 encoding support (no silent & 0xff non-ASCII truncation)
export function sha256Sync(str: string): string {
  function rightRotate(value: number, amount: number) {
    return (value >>> amount) | (value << (32 - amount));
  }

  const bytes = new TextEncoder().encode(str);
  const words: number[] = [];
  const bitLength = bytes.length * 8;

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const k = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  for (let i = 0; i < bytes.length; i++) {
    words[i >> 2] |= bytes[i] << (24 - (i % 4) * 8);
  }
  words[bytes.length >> 2] |= 0x80 << (24 - (bytes.length % 4) * 8);

  const totalBlocks = ((bytes.length + 8) >> 6) + 1;
  words[(totalBlocks << 4) - 1] = bitLength;

  for (let i = 0; i < words.length; i += 16) {
    const w: number[] = [];
    for (let j = 0; j < 16; j++) w[j] = words[i + j] || 0;
    for (let j = 16; j < 64; j++) {
      const s0 = rightRotate(w[j - 15], 7) ^ rightRotate(w[j - 15], 18) ^ (w[j - 15] >>> 3);
      const s1 = rightRotate(w[j - 2], 17) ^ rightRotate(w[j - 2], 19) ^ (w[j - 2] >>> 10);
      w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;

    for (let j = 0; j < 64; j++) {
      const s1 = rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + k[j] + w[j]) | 0;
      const s0 = rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }

  const hexParts = [h0, h1, h2, h3, h4, h5, h6, h7].map(num => {
    const hex = (num >>> 0).toString(16);
    return hex.padStart(8, '0');
  });

  return hexParts.join('');
}

function generateCryptographicKey(): string {
  const randomBytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(randomBytes);
  } else if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 32);
  }
  return Array.from(randomBytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Retrieves or generates unguessable cryptographic tokens for a room
 */
export function getRoomShareTokens(roomId: string): RoomShareTokens {
  const storageKey = `teeex_room_tokens_${roomId}`;
  const saved = localStorage.getItem(storageKey);
  if (saved) {
    try {
      const parsed = JSON.parse(saved) as RoomShareTokens;
      if (parsed.editToken?.startsWith('ed_') && parsed.viewToken?.startsWith('vw_')) {
        return parsed;
      }
    } catch {
      // Re-generate below
    }
  }

  const rawHex = generateCryptographicKey();
  const editToken = `ed_${rawHex}`;
  const viewToken = `vw_${sha256Sync(`${roomId}:${editToken}`).slice(0, 24)}`;

  const tokens: RoomShareTokens = {
    editToken,
    viewToken,
    createdAt: Date.now(),
    expiresAt: null,
    isRevoked: false,
  };

  try {
    localStorage.setItem(storageKey, JSON.stringify(tokens));
  } catch {
    // Ignore localStorage quota errors
  }
  return tokens;
}

/**
 * Rotates / regenerates cryptographic capability keys for a room.
 * Invalidates all previously shared links immediately.
 */
export function rotateRoomShareTokens(roomId: string, expiresInDays?: number | null): RoomShareTokens {
  const storageKey = `teeex_room_tokens_${roomId}`;
  const rawHex = generateCryptographicKey();
  const editToken = `ed_${rawHex}`;
  const viewToken = `vw_${sha256Sync(`${roomId}:${editToken}`).slice(0, 24)}`;

  const expiresAt = expiresInDays && expiresInDays > 0
    ? Date.now() + expiresInDays * 24 * 60 * 60 * 1000
    : null;

  const tokens: RoomShareTokens = {
    editToken,
    viewToken,
    createdAt: Date.now(),
    expiresAt,
    isRevoked: false,
  };

  try {
    localStorage.setItem(storageKey, JSON.stringify(tokens));
  } catch {}

  return tokens;
}

/**
 * Revokes all active share links for a room, reverting it to private access.
 */
export function revokeRoomShareTokens(roomId: string): void {
  const storageKey = `teeex_room_tokens_${roomId}`;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) {
      const parsed = JSON.parse(saved) as RoomShareTokens;
      parsed.isRevoked = true;
      localStorage.setItem(storageKey, JSON.stringify(parsed));
    }
  } catch {}
}

/**
 * Validates a share key against room security.
 * Prevents tampering: viewers cannot forge or guess the ed_ token from vw_.
 */
export function verifyShareKey(roomId: string, key: string | null): 'editor' | 'viewer' | null {
  if (!key) return null;

  const storageKey = `teeex_room_tokens_${roomId}`;
  let savedTokens: RoomShareTokens | null = null;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) {
      savedTokens = JSON.parse(saved) as RoomShareTokens;
    }
  } catch {
    // Ignore storage parse errors
  }

  // If room tokens have been revoked, reject all external keys
  if (savedTokens?.isRevoked) {
    return null;
  }

  // If token has an active expiration date and has passed it, reject
  if (savedTokens?.expiresAt && Date.now() > savedTokens.expiresAt) {
    return null;
  }

  // 1. Editor capability key provided (ed_...)
  if (key.startsWith('ed_')) {
    // Direct match with active stored token
    if (savedTokens?.editToken && key === savedTokens.editToken) {
      return 'editor';
    }

    // If device already knows the room's viewToken, verify that this edit token hashes to it
    if (savedTokens?.viewToken) {
      const derived = `vw_${sha256Sync(`${roomId}:${key}`).slice(0, 24)}`;
      if (derived === savedTokens.viewToken) {
        try {
          localStorage.setItem(storageKey, JSON.stringify({ ...savedTokens, editToken: key, viewToken: derived }));
        } catch {}
        return 'editor';
      }
      // Forgery detected! Key does not hash to the known room view token. Lock to viewer.
      return 'viewer';
    }

    // Unknown edit token on this device — do NOT grant editor client-side.
    // Default to 'viewer' pending asynchronous server RLS verification.
    return 'viewer';
  }

  // 2. View-only capability key provided (vw_...)
  if (key.startsWith('vw_')) {
    if (!savedTokens || !savedTokens.viewToken) {
      try {
        localStorage.setItem(storageKey, JSON.stringify({
          editToken: '',
          viewToken: key,
          createdAt: Date.now(),
          expiresAt: null,
          isRevoked: false,
        }));
      } catch {}
    }
    return 'viewer';
  }

  return 'viewer';
}

/**
 * Asynchronously verifies an external edit or view token with Supabase Postgres RLS.
 * Guarantees that untrusted client-provided ed_ keys cannot escalate privilege without
 * server-side confirmation against edit_token_hash.
 */
export async function verifyShareKeyWithServer(
  roomId: string,
  key: string | null
): Promise<'editor' | 'viewer' | null> {
  if (!key) return null;

  // First do synchronous check
  const localCheck = verifyShareKey(roomId, key);
  if (localCheck === 'editor') {
    return 'editor';
  }
  if (localCheck === null) {
    return null;
  }

  // If local check returned 'viewer' but the key claims to be an edit token ('ed_...'):
  if (key.startsWith('ed_')) {
    const supabase = getSupabaseClient(key);
    if (!supabase) {
      // Offline or unconfigured Supabase — default safely to viewer
      return 'viewer';
    }

    try {
      const storageKey = `teeex_room_tokens_${roomId}`;
      const { data: rpcData, error: rpcError } = await supabase.rpc('verify_share_edit_token', {
        p_project_id: roomId,
        p_token: key,
      });

      const rpcRow = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      if (!rpcError) {
        if (!rpcRow || !rpcRow.role) {
          return null;
        }
        if (rpcRow.expires_at && new Date(rpcRow.expires_at).getTime() < Date.now()) {
          return null;
        }
        if (rpcRow.role === 'editor') {
          const derived = `vw_${sha256Sync(`${roomId}:${key}`).slice(0, 24)}`;
          try {
            localStorage.setItem(storageKey, JSON.stringify({
              editToken: key,
              viewToken: derived,
              createdAt: Date.now(),
              expiresAt: rpcRow.expires_at ? new Date(rpcRow.expires_at).getTime() : null,
              isRevoked: false,
            }));
          } catch {}
          return 'editor';
        }
        return 'viewer';
      }

      // Compatibility fallback only if RPC is absent (e.g. pre-0006 or mocked unit test)
      if (rpcError.code !== 'PGRST202') {
        return 'viewer';
      }

      const editHash = sha256Sync(key);
      const { data, error } = await supabase
        .from('projects')
        .select('id, edit_token_hash, share_tokens_revoked, share_tokens_expires_at')
        .eq('id', roomId)
        .maybeSingle();

      if (error || !data) {
        return 'viewer';
      }

      if (data.share_tokens_revoked) {
        return null;
      }

      if (data.share_tokens_expires_at && new Date(data.share_tokens_expires_at).getTime() < Date.now()) {
        return null;
      }

      if (data.edit_token_hash === editHash) {
        const derived = `vw_${sha256Sync(`${roomId}:${key}`).slice(0, 24)}`;
        try {
          localStorage.setItem(storageKey, JSON.stringify({
            editToken: key,
            viewToken: derived,
            createdAt: Date.now(),
            expiresAt: data.share_tokens_expires_at ? new Date(data.share_tokens_expires_at).getTime() : null,
            isRevoked: false,
          }));
        } catch {}
        return 'editor';
      }
    } catch {
      return 'viewer';
    }
  }

  return 'viewer';
}

/**
  * Computes cryptographic digests (SHA-256) of active share tokens
  * for storage in Postgres projects table.
  */
export function computeTokenHashes(tokens: RoomShareTokens): TokenCapabilityHashes {
  return {
    editTokenHash: tokens.editToken ? sha256Sync(tokens.editToken) : '',
    viewTokenHash: tokens.viewToken ? sha256Sync(tokens.viewToken) : '',
    shareTokensRevoked: Boolean(tokens.isRevoked),
    shareTokensExpiresAt: tokens.expiresAt ? new Date(tokens.expiresAt).toISOString() : null,
  };
}

/**
  * Synchronizes cryptographic capability hashes to Supabase Postgres.
  * Allows anonymous visitors with share tokens to pass RLS verification.
  */
export async function syncRoomShareTokensToCloud(roomId: string, tokens: RoomShareTokens): Promise<boolean> {
  const supabase = getSupabaseClient();
  if (!supabase) return false;

  const hashes = computeTokenHashes(tokens);
  try {
    const { error } = await supabase
      .from('projects')
      .update({
        edit_token_hash: hashes.editTokenHash,
        view_token_hash: hashes.viewTokenHash,
        share_tokens_revoked: hashes.shareTokensRevoked,
        share_tokens_expires_at: hashes.shareTokensExpiresAt,
      })
      .eq('id', roomId);

    if (error) {
      console.warn('Could not sync share capability hashes to cloud:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Network error syncing share tokens to cloud:', err);
    return false;
  }
}


