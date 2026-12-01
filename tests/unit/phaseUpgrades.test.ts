import { describe, expect, it, vi, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';

import { chunkDistEngineAssets } from '../../scripts/chunk-engine-assets.mjs';
import { parseBibtex } from '../../src/services/bibtexParser';
import { computeLineDiff } from '../../src/services/diffService';
import { diagnoseLatex } from '../../src/services/latexParser';
import { resolveRemoteTexliveEndpoint, texEngine } from '../../src/services/latexCompiler';
import { checkEngineCacheStatus } from '../../src/services/serviceWorker';
import { STARTER_TEMPLATES } from '../../src/services/templates';
import { SupabaseYjsProvider } from '../../src/services/yjsProvider';
import {
  pushCheckpointToCloud,
  fetchProjectCheckpointsFromCloud,
} from '../../src/services/checkpointsService';
import * as supabaseClientModule from '../../src/services/supabaseClient';
import type { ProjectFile } from '../../src/types/latex';

describe('Phase 1-4 Upgrade Verification', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  it('chunks oversized engine binaries <= chunkSize with SHA-256 manifest and exact byte reassembly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'teeex-chunk-'));
    try {
      const payload = Buffer.alloc(1_300_000);
      for (let i = 0; i < payload.length; i++) {
        payload[i] = (i * 31) & 0xff;
      }
      const expectedSha = createHash('sha256').update(payload).digest('hex');
      writeFileSync(join(dir, 'busytex.wasm'), payload);
      writeFileSync(join(dir, 'small.js'), 'console.log(1);');

      const { chunkedAssets, manifestPath } = await chunkDistEngineAssets({
        distBusytexDir: dir,
        chunkSize: 512 * 1024,
      });

      expect(chunkedAssets).toHaveLength(1);
      expect(chunkedAssets[0].parts).toBe(3);
      expect(existsSync(join(dir, 'busytex.wasm'))).toBe(false);
      expect(existsSync(join(dir, 'small.js'))).toBe(true);
      expect(manifestPath).not.toBeNull();

      const manifest = JSON.parse(readFileSync(manifestPath!, 'utf8'));
      const entry = manifest.assets['busytex.wasm'];
      expect(entry.bytes).toBe(payload.length);
      expect(entry.sha256).toBe(expectedSha);

      const parts = entry.chunks.map((c: { file: string; bytes: number }) => {
        const partBuf = readFileSync(join(dir, 'chunks', c.file));
        expect(partBuf.length).toBeLessThanOrEqual(512 * 1024);
        return partBuf;
      });
      const reassembled = Buffer.concat(parts);
      expect(createHash('sha256').update(reassembled).digest('hex')).toBe(expectedSha);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses BibTeX entries with nested braces, multi-line fields, and @string macros', () => {
    const bib = `
      @comment{ignore me}
      @string{ieee = "IEEE Transactions on {Software}"}
      @article{knuth2026,
        author = {Donald E. {Knuth} and Jane {Doe}},
        title = {A Deep Study of {LaTeX} in {2026}:
          Multi-line {Braced} Titles},
        journal = ieee # " Engineering",
        year = 2026
      }
    `;
    const entries = parseBibtex(bib);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      key: 'knuth2026',
      type: 'article',
      author: 'Donald E. {Knuth} and Jane {Doe}',
      title: 'A Deep Study of {LaTeX} in {2026}: Multi-line {Braced} Titles',
      journal: 'IEEE Transactions on {Software} Engineering',
      year: '2026',
    });
  });

  it('computes unlimited Myers diffs past 2,000 lines without silent truncation', () => {
    const oldLines = Array.from({ length: 3500 }, (_, i) => `Line ${i + 1}: steady content`);
    const newLines = [...oldLines];
    newLines[10] = 'Line 11: changed early';
    newLines[3200] = 'Line 3201: changed past 2000 limit';

    const diff = computeLineDiff(oldLines.join('\n'), newLines.join('\n'));
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(2);
    expect(diff.unchanged).toBe(3498);
    expect(diff.lines.some((l) => l.type === 'added' && l.text.includes('changed past 2000 limit'))).toBe(true);
  });

  it('recognizes transcluded preamble packages and ignores multi-line display math in diagnoseLatex', () => {
    const files: ProjectFile[] = [
      { id: 'preamble.tex', name: 'preamble.tex', type: 'tex', content: '\\usepackage[\n  final\n]{graphicx}\n' },
      {
        id: 'main.tex',
        name: 'main.tex',
        type: 'tex',
        isEntry: true,
        content: [
          '\\documentclass{article}',
          '\\input{preamble}',
          '\\begin{document}',
          '$$',
          '  a^2 + b^2 = c^2',
          '$$',
          'Price is \\$10 and line ends \\\\$x=1$',
          '\\includegraphics{fig.png}',
          '\\end{document}',
        ].join('\n'),
      },
    ];

    const diagnostics = diagnoseLatex(files[1].content, files);
    expect(diagnostics.some((d) => d.id.startsWith('missing-graphicx'))).toBe(false);
    expect(diagnostics.some((d) => d.rule === 'syntax/unclosed-math')).toBe(false);
  });

  it('idempotently seeds Yjs documents without duplicating text across concurrent peers', () => {
    const files: ProjectFile[] = [
      { id: 'main.tex', name: 'main.tex', type: 'tex', content: '\\section{Intro}' },
    ];
    const providerA = new SupabaseYjsProvider(
      'proj-sync-test',
      { id: 'owner-1', name: 'Owner', color: '#38bdf8', role: 'owner' },
      files,
    );
    const providerB = new SupabaseYjsProvider(
      'proj-sync-test',
      { id: 'collab-1', name: 'Collab', color: '#10b981', role: 'editor' },
    );

    try {
      const update = Y.encodeStateAsUpdate(providerA.getDoc());
      Y.applyUpdate(providerB.getDoc(), update, providerB);
      providerB.initFiles(files);

      expect(providerB.getText('main.tex').toString()).toBe('\\section{Intro}');
    } finally {
      providerA.destroy();
      providerB.destroy();
    }
  });

  it('exposes branch/restore aux cache invalidation on texEngine', () => {
    expect(() => texEngine.invalidateProjectAux('proj-test')).not.toThrow();
    expect(() => texEngine.invalidateProjectAux()).not.toThrow();
  });

  it('verifies clean Supabase reset script, retired legacy schema, and 0006 hardening SQL contracts', () => {
    const root = join(__dirname, '..', '..');
    expect(existsSync(join(root, 'supabase_schema.sql'))).toBe(false);

    const resetSql = readFileSync(join(root, 'supabase', 'scripts', 'full_clean_reset.sql'), 'utf8');
    expect(resetSql).toContain('drop table if exists public.projects cascade;');
    expect(resetSql).toContain('delete from auth.users;');

    const migrations = [
      '0000_baseline_tables.sql',
      '0001_rls_ownership.sql',
      '0002_yjs_collaboration.sql',
      '0003_dashboard_operator_privileges.sql',
      '0004_share_token_capabilities.sql',
      '0005_branches_audit_and_crdt_gc.sql',
      '0006_legacy_cleanup_and_hardening.sql',
    ];
    for (const file of migrations) {
      const rawSql = readFileSync(join(root, 'supabase', 'migrations', file), 'utf8');
      const strippedSql = rawSql.replace(/--.*$/gm, '');
      expect(strippedSql).not.toMatch(/using\s*\(\s*true\s*\)/i);
      expect(strippedSql).not.toMatch(/with\s+check\s*\(\s*true\s*\)/i);
    }

    const sql0006 = readFileSync(
      join(root, 'supabase', 'migrations', '0006_legacy_cleanup_and_hardening.sql'),
      'utf8',
    );
    expect(sql0006).toContain('revoke all on public.project_crdt_states from anon;');
    expect(sql0006).toContain('revoke all on public.project_branches from anon;');
    expect(sql0006).toContain('revoke all on public.project_audit_logs from anon;');
    expect(sql0006).toContain('verify_share_edit_token');
    expect(sql0006).toContain('get_shared_project_by_token');
    expect(sql0006).toContain('set search_path = public, extensions, pg_temp');
  });

  it('syncs full checkpoint metadata and falls back on pre-0006 schemas', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    });
    const upsertCalls: Array<Record<string, unknown>> = [];
    const mockClient = {
      from: () => ({
        upsert: async (row: Record<string, unknown>) => {
          upsertCalls.push(row);
          if (upsertCalls.length === 1) {
            return { error: { code: 'PGRST204', message: "Could not find the 'branch' column" } };
          }
          return { error: null };
        },
        select: () => ({
          eq: () => ({
            order: async () => ({
              data: [
                {
                  id: 'commit-abc1234',
                  project_id: 'proj-cp',
                  name: 'Branch checkpoint',
                  timestamp: '12:00',
                  author: 'Alice',
                  files: [],
                  branch: 'feature/proof',
                  short_sha: 'abc1234',
                  description: 'Proof updates',
                  parent_id: 'commit-000',
                  is_auto_save: false,
                  created_at: '2026-12-01T00:00:00.000Z',
                },
              ],
              error: null,
            }),
          }),
        }),
      }),
    };

    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(
      mockClient as unknown as ReturnType<typeof supabaseClientModule.getSupabaseClient>,
    );
    vi.spyOn(supabaseClientModule, 'getAuthUid').mockResolvedValue('uid-owner');

    const pushRes = await pushCheckpointToCloud('proj-cp', {
      id: 'commit-abc1234',
      shortSha: 'abc1234',
      projectId: 'proj-cp',
      name: 'Branch checkpoint',
      description: 'Proof updates',
      timestamp: '12:00',
      author: 'Alice',
      files: [],
      branch: 'feature/proof',
      parentId: 'commit-000',
      isAutoSave: false,
    });
    expect(pushRes.success).toBe(true);
    expect(upsertCalls).toHaveLength(2);
    expect(upsertCalls[0].branch).toBe('feature/proof');
    expect(upsertCalls[1].branch).toBeUndefined();

    const fetchRes = await fetchProjectCheckpointsFromCloud('proj-cp');
    expect(fetchRes.success).toBe(true);
    expect(fetchRes.checkpoints[0].branch).toBe('feature/proof');
    expect(fetchRes.checkpoints[0].description).toBe('Proof updates');
  });

  it('ignores retired Railway endpoints, includes Nature template, and skips unauthenticated CRDT reads', async () => {
    expect(
      resolveRemoteTexliveEndpoint('https://teeex-production.up.railway.app', 'https://teeex.pages.dev'),
    ).toBe('https://teeex.pages.dev/api/texlive');
    expect(resolveRemoteTexliveEndpoint('off', 'https://teeex.pages.dev')).toBeUndefined();
    expect(STARTER_TEMPLATES.some((t) => t.id === 'nature-article')).toBe(true);

    const fromSpy = vi.fn();
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
      from: fromSpy,
      rpc: vi.fn(),
      channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
      getChannels: vi.fn(() => []),
      removeChannel: vi.fn(),
    } as unknown as ReturnType<typeof supabaseClientModule.getSupabaseClient>);
    vi.spyOn(supabaseClientModule, 'getAuthUid').mockResolvedValue(null);

    const provider = new SupabaseYjsProvider('proj-unauth', {
      id: 'u1',
      name: 'Guest',
      color: '#38bdf8',
    });
    try {
      const loaded = await provider.loadSnapshotFromCloud();
      expect(loaded).toBe(false);
      expect(fromSpy).not.toHaveBeenCalled();
    } finally {
      provider.destroy();
    }

    const mockCaches = {
      open: async () => ({
        match: async (url: string) => (url.includes('part-00') ? { ok: true } : undefined),
      }),
    };
    vi.stubGlobal('caches', mockCaches);
    vi.stubGlobal('window', { indexedDB: undefined, caches: mockCaches });
    vi.stubGlobal('navigator', {
      serviceWorker: { controller: {} },
      storage: { persisted: async () => true, estimate: async () => ({ usage: 120_000_000 }) },
    });
    const status = await checkEngineCacheStatus();
    expect(status.hasWasm).toBe(true);
    expect(status.hasData).toBe(true);
    expect(status.isEngineCached).toBe(true);
  });
});
