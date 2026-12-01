/// <reference lib="webworker" />
import { parseBibtex, type BibEntry } from '../services/bibtexParser';
import { computeLineDiff, computeProjectFileDiffs, type DiffResult, type FileDiffSummary } from '../services/diffService';
import { parseSyncTex, type SyncTexIndex } from '../services/synctex';
import { parseTexLog, type TexLogParseResult } from '../services/texLog';
import type { ProjectFile } from '../types/latex';

export type AnalysisWorkerRequest =
  | { id: number; type: 'parseSyncTex'; bytes: Uint8Array }
  | { id: number; type: 'parseBibtex'; contents: string[] }
  | { id: number; type: 'parseTexLog'; log: string; root?: string }
  | { id: number; type: 'computeLineDiff'; oldContent: string; newContent: string }
  | { id: number; type: 'computeProjectFileDiffs'; oldFiles: ProjectFile[]; newFiles: ProjectFile[] };

export type AnalysisWorkerResponse =
  | { id: number; ok: true; type: 'parseSyncTex'; result: SyncTexIndex }
  | { id: number; ok: true; type: 'parseBibtex'; result: BibEntry[] }
  | { id: number; ok: true; type: 'parseTexLog'; result: TexLogParseResult }
  | { id: number; ok: true; type: 'computeLineDiff'; result: DiffResult }
  | { id: number; ok: true; type: 'computeProjectFileDiffs'; result: FileDiffSummary[] }
  | { id: number; ok: false; error: string };

self.onmessage = async (event: MessageEvent<AnalysisWorkerRequest>) => {
  const req = event.data;
  if (!req) return;

  try {
    switch (req.type) {
      case 'parseSyncTex': {
        const result = await parseSyncTex(req.bytes);
        self.postMessage({ id: req.id, ok: true, type: 'parseSyncTex', result } satisfies AnalysisWorkerResponse);
        break;
      }
      case 'parseBibtex': {
        const entriesMap = new Map<string, BibEntry>();
        for (const content of req.contents) {
          for (const entry of parseBibtex(content)) {
            if (entry.key && !entriesMap.has(entry.key)) {
              entriesMap.set(entry.key, entry);
            }
          }
        }
        self.postMessage({
          id: req.id,
          ok: true,
          type: 'parseBibtex',
          result: Array.from(entriesMap.values()),
        } satisfies AnalysisWorkerResponse);
        break;
      }
      case 'parseTexLog': {
        const result = parseTexLog(req.log, req.root ? { root: req.root } : undefined);
        self.postMessage({ id: req.id, ok: true, type: 'parseTexLog', result } satisfies AnalysisWorkerResponse);
        break;
      }
      case 'computeLineDiff': {
        const result = computeLineDiff(req.oldContent, req.newContent);
        self.postMessage({ id: req.id, ok: true, type: 'computeLineDiff', result } satisfies AnalysisWorkerResponse);
        break;
      }
      case 'computeProjectFileDiffs': {
        const result = computeProjectFileDiffs(req.oldFiles, req.newFiles);
        self.postMessage({ id: req.id, ok: true, type: 'computeProjectFileDiffs', result } satisfies AnalysisWorkerResponse);
        break;
      }
    }
  } catch (err) {
    self.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies AnalysisWorkerResponse);
  }
};
