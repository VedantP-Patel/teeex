/**
 * Client wrapper for `analysis.worker.ts` — offloads SyncTeX indexing, BibTeX parsing,
 * TeX log classification, and Myers diffs off the main UI thread, with synchronous
 * fallback in non-Worker environments (Vitest / SSR / happy-dom).
 */

import { parseBibtex, type BibEntry } from './bibtexParser';
import { computeLineDiff, computeProjectFileDiffs, type DiffResult, type FileDiffSummary } from './diffService';
import { parseSyncTex, type SyncTexIndex } from './synctex';
import { parseTexLog, type TexLogParseResult } from './texLog';
import type { ProjectFile } from '../types/latex';
import type { AnalysisWorkerRequest, AnalysisWorkerResponse } from '../workers/analysis.worker';

interface PendingTask {
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

class AnalysisWorkerClient {
  private worker: Worker | null = null;
  private workerFailed = false;
  private nextId = 1;
  private pending = new Map<number, PendingTask>();

  private getWorker(): Worker | null {
    if (this.workerFailed || typeof Worker === 'undefined') return null;
    if (this.worker) return this.worker;

    try {
      const worker = new Worker(
        new URL('../workers/analysis.worker.ts', import.meta.url),
        { type: 'module' },
      );
      worker.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
        const msg = event.data;
        if (!msg) return;
        const task = this.pending.get(msg.id);
        if (!task) return;
        this.pending.delete(msg.id);
        if (msg.ok) {
          task.resolve(msg.result);
        } else {
          task.reject(new Error(msg.error));
        }
      };
      worker.onerror = (err) => {
        this.workerFailed = true;
        this.worker?.terminate();
        this.worker = null;
        for (const task of this.pending.values()) {
          task.reject(err);
        }
        this.pending.clear();
      };
      this.worker = worker;
      return worker;
    } catch {
      this.workerFailed = true;
      return null;
    }
  }

  private callWorker<T>(
    payload: Omit<AnalysisWorkerRequest, 'id'>,
    fallback: () => Promise<T> | T,
  ): Promise<T> {
    const worker = this.getWorker();
    if (!worker) {
      return Promise.resolve().then(fallback);
    }

    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      worker.postMessage({ ...payload, id } as AnalysisWorkerRequest);
    }).catch(() => Promise.resolve().then(fallback));
  }

  parseSyncTexAsync(bytes: Uint8Array): Promise<SyncTexIndex> {
    return this.callWorker<SyncTexIndex>(
      { type: 'parseSyncTex', bytes } as Omit<AnalysisWorkerRequest, 'id'>,
      () => parseSyncTex(bytes),
    );
  }

  parseBibtexAsync(contents: string[]): Promise<BibEntry[]> {
    return this.callWorker<BibEntry[]>(
      { type: 'parseBibtex', contents } as Omit<AnalysisWorkerRequest, 'id'>,
      () => {
        const map = new Map<string, BibEntry>();
        for (const content of contents) {
          for (const entry of parseBibtex(content)) {
            if (entry.key && !map.has(entry.key)) {
              map.set(entry.key, entry);
            }
          }
        }
        return Array.from(map.values());
      },
    );
  }

  parseTexLogAsync(log: string, root?: string): Promise<TexLogParseResult> {
    return this.callWorker<TexLogParseResult>(
      { type: 'parseTexLog', log, root } as Omit<AnalysisWorkerRequest, 'id'>,
      () => parseTexLog(log, root ? { root } : undefined),
    );
  }

  computeLineDiffAsync(oldContent: string, newContent: string): Promise<DiffResult> {
    return this.callWorker<DiffResult>(
      { type: 'computeLineDiff', oldContent, newContent } as Omit<AnalysisWorkerRequest, 'id'>,
      () => computeLineDiff(oldContent, newContent),
    );
  }

  computeProjectFileDiffsAsync(oldFiles: ProjectFile[], newFiles: ProjectFile[]): Promise<FileDiffSummary[]> {
    return this.callWorker<FileDiffSummary[]>(
      { type: 'computeProjectFileDiffs', oldFiles, newFiles } as Omit<AnalysisWorkerRequest, 'id'>,
      () => computeProjectFileDiffs(oldFiles, newFiles),
    );
  }

  terminate(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }
}

export const analysisWorker = new AnalysisWorkerClient();
