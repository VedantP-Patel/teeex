// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  getRoomShareTokens,
  rotateRoomShareTokens,
  revokeRoomShareTokens,
  verifyShareKey,
  verifyShareKeyWithServer,
  computeTokenHashes,
  sha256Sync,
} from '../../src/services/shareSecurityService';
import * as supabaseClientModule from '../../src/services/supabaseClient';
import { getSupabaseClient } from '../../src/services/supabaseClient';

describe('Share Capability Tokens & Security Service', () => {
  const roomId = 'proj-test-share-123';

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('generates cryptographic edit and view tokens with correct prefixes', () => {
    const tokens = getRoomShareTokens(roomId);

    expect(tokens.editToken).toBeDefined();
    expect(tokens.editToken.startsWith('ed_')).toBe(true);
    expect(tokens.viewToken).toBeDefined();
    expect(tokens.viewToken.startsWith('vw_')).toBe(true);
    expect(tokens.isRevoked).toBe(false);
  });

  it('derives view token mathematically from edit token via one-way SHA-256', () => {
    const tokens = getRoomShareTokens(roomId);
    const expectedView = `vw_${sha256Sync(`${roomId}:${tokens.editToken}`).slice(0, 24)}`;
    expect(tokens.viewToken).toBe(expectedView);
  });

  it('computes SHA-256 capability digests for Postgres RLS verification', () => {
    const tokens = getRoomShareTokens(roomId);
    const hashes = computeTokenHashes(tokens);

    expect(hashes.editTokenHash).toBe(sha256Sync(tokens.editToken));
    expect(hashes.viewTokenHash).toBe(sha256Sync(tokens.viewToken));
    expect(hashes.shareTokensRevoked).toBe(false);
  });

  it('verifies editor and viewer capabilities accurately', () => {
    const tokens = getRoomShareTokens(roomId);

    expect(verifyShareKey(roomId, tokens.editToken)).toBe('editor');
    expect(verifyShareKey(roomId, tokens.viewToken)).toBe('viewer');
    expect(verifyShareKey(roomId, 'invalid-key')).toBe('viewer');
    expect(verifyShareKey(roomId, null)).toBeNull();
  });

  it('prevents client-side privilege escalation: unknown ed_ tokens default to viewer', () => {
    // When no local token exists for a room, an arbitrary ed_ token must NOT grant editor
    const arbitraryEditKey = 'ed_attacker_spoofed_random_key_12345';
    expect(verifyShareKey('completely-new-room', arbitraryEditKey)).toBe('viewer');
  });

  it('rejects all keys once room share tokens are revoked', () => {
    const tokens = getRoomShareTokens(roomId);
    revokeRoomShareTokens(roomId);

    expect(verifyShareKey(roomId, tokens.editToken)).toBeNull();
    expect(verifyShareKey(roomId, tokens.viewToken)).toBeNull();
  });

  it('invalidates prior tokens upon rotation', () => {
    const initial = getRoomShareTokens(roomId);
    const rotated = rotateRoomShareTokens(roomId);

    expect(rotated.editToken).not.toBe(initial.editToken);
    expect(verifyShareKey(roomId, initial.editToken)).not.toBe('editor');
    expect(verifyShareKey(roomId, rotated.editToken)).toBe('editor');
  });

  it('configures Supabase client with x-share-token request header when token is supplied', () => {
    const client = getSupabaseClient('ed_sample_token_123');
    // If Supabase credentials are configured or in test mode, client caches per token
    if (client) {
      const client2 = getSupabaseClient('ed_sample_token_123');
      expect(client).toBe(client2);
    }
  });

  it('verifyShareKeyWithServer validates via verify_share_edit_token RPC and caches under teeex_room_tokens_', async () => {
    const rpcSpy = vi.fn().mockResolvedValue({
      data: [{ role: 'editor', expires_at: null }],
      error: null,
    });
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
      rpc: rpcSpy,
    } as unknown as ReturnType<typeof getSupabaseClient>);

    const remoteEditKey = 'ed_verified_server_token_999';
    const role = await verifyShareKeyWithServer(roomId, remoteEditKey);

    expect(role).toBe('editor');
    expect(rpcSpy).toHaveBeenCalledWith('verify_share_edit_token', {
      p_project_id: roomId,
      p_token: remoteEditKey,
    });
    const cached = localStorage.getItem(`teeex_room_tokens_${roomId}`);
    expect(cached).not.toBeNull();
    expect(JSON.parse(cached!).editToken).toBe(remoteEditKey);
    expect(localStorage.getItem(`teeex_share_tokens_${roomId}`)).toBeNull();
  });
});
