/**
 * Diff Service for Teeex
 * Computes high-performance line-by-line and intra-line word differences
 * using Myers' O((N+M)D) greedy diff algorithm (no line-count truncation).
 */

import type { ProjectFile } from '../types/latex';

export type DiffType = 'added' | 'removed' | 'unchanged';

export interface DiffToken {
  text: string;
  type: 'added' | 'removed' | 'unchanged';
}

export interface DiffLine {
  type: DiffType;
  oldLineNumber?: number;
  newLineNumber?: number;
  text: string;
  tokens?: DiffToken[];
}

export interface SplitDiffRow {
  left?: {
    lineNumber: number;
    text: string;
    type: 'removed' | 'unchanged';
    tokens?: DiffToken[];
  };
  right?: {
    lineNumber: number;
    text: string;
    type: 'added' | 'unchanged';
    tokens?: DiffToken[];
  };
}

export interface DiffResult {
  lines: DiffLine[];
  splitRows: SplitDiffRow[];
  additions: number;
  deletions: number;
  unchanged: number;
}

export interface FileDiffSummary {
  fileId: string;
  fileName: string;
  status: 'modified' | 'added' | 'deleted' | 'unchanged';
  additions: number;
  deletions: number;
  oldContent: string;
  newContent: string;
  diff: DiffResult;
}

type EditOp =
  | { type: 'equal'; oldIdx: number; newIdx: number }
  | { type: 'delete'; oldIdx: number }
  | { type: 'insert'; newIdx: number };

/**
 * Myers O((N+M)D) diff over any equality-comparable sequence.
 * Falls back cleanly to a linear delete+insert emit only if edit distance exceeds `maxD`
 * (guards worst-case memory on totally unrelated multi-megabyte inputs).
 */
function myersDiff<T>(a: readonly T[], b: readonly T[], maxD = 8192): EditOp[] {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) {
    return b.map((_, j) => ({ type: 'insert', newIdx: j }));
  }
  if (m === 0) {
    return a.map((_, i) => ({ type: 'delete', oldIdx: i }));
  }

  const max = Math.min(n + m, maxD);
  const offset = max;
  const v = new Int32Array(2 * max + 1);
  v.fill(-1);
  v[offset + 1] = 0;

  const trace: Int32Array[] = [];
  let foundD = -1;

  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const kOff = k + offset;
      let x: number;
      if (k === -d || (k !== d && v[kOff - 1] < v[kOff + 1])) {
        x = v[kOff + 1];
      } else {
        x = v[kOff - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[kOff] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break outer;
      }
    }
  }

  if (foundD === -1) {
    // Extremely large edit distance beyond maxD: emit whole replacement without truncating lines
    const ops: EditOp[] = [];
    for (let i = 0; i < n; i++) ops.push({ type: 'delete', oldIdx: i });
    for (let j = 0; j < m; j++) ops.push({ type: 'insert', newIdx: j });
    return ops;
  }

  const opsRev: EditOp[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d--) {
    const prevV = trace[d];
    const k = x - y;
    const kOff = k + offset;
    let prevK: number;
    if (k === -d || (k !== d && prevV[kOff - 1] < prevV[kOff + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prevV[prevK + offset];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x--;
      y--;
      opsRev.push({ type: 'equal', oldIdx: x, newIdx: y });
    }

    if (x > prevX) {
      x--;
      opsRev.push({ type: 'delete', oldIdx: x });
    } else if (y > prevY) {
      y--;
      opsRev.push({ type: 'insert', newIdx: y });
    }
  }

  while (x > 0 && y > 0) {
    x--;
    y--;
    opsRev.push({ type: 'equal', oldIdx: x, newIdx: y });
  }

  return opsRev.reverse();
}

/**
 * Tokenizes a string into words, LaTeX control sequences, punctuation, and whitespace.
 */
function tokenizeWords(str: string): string[] {
  if (!str) return [];
  const regex = /(\\[a-zA-Z@]+|\s+|[a-zA-Z0-9_]+|[^\s\w\\])/g;
  const tokens: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(str)) !== null) {
    tokens.push(m[0]);
  }
  return tokens.length > 0 ? tokens : [str];
}

/**
 * Computes word-level diff between two lines using Myers diff.
 */
export function computeWordDiff(
  oldLine: string,
  newLine: string,
): { oldTokens: DiffToken[]; newTokens: DiffToken[] } {
  const tokA = tokenizeWords(oldLine);
  const tokB = tokenizeWords(newLine);

  if (tokA.length > 400 || tokB.length > 400) {
    return {
      oldTokens: [{ text: oldLine, type: 'removed' }],
      newTokens: [{ text: newLine, type: 'added' }],
    };
  }

  const ops = myersDiff(tokA, tokB, 800);
  const oldTokens: DiffToken[] = [];
  const newTokens: DiffToken[] = [];

  for (const op of ops) {
    if (op.type === 'equal') {
      oldTokens.push({ text: tokA[op.oldIdx], type: 'unchanged' });
      newTokens.push({ text: tokB[op.newIdx], type: 'unchanged' });
    } else if (op.type === 'delete') {
      oldTokens.push({ text: tokA[op.oldIdx], type: 'removed' });
    } else {
      newTokens.push({ text: tokB[op.newIdx], type: 'added' });
    }
  }

  return { oldTokens, newTokens };
}

/**
 * Computes line-by-line diff using prefix/suffix trimming + Myers O((N+M)D) diff,
 * enhancing replaced lines with intra-line word highlights.
 */
export function computeLineDiff(oldContent: string, newContent: string): DiffResult {
  if (oldContent === newContent) {
    const linesA = oldContent === '' ? [] : oldContent.split('\n');
    const lines: DiffLine[] = linesA.map((text, i) => ({
      type: 'unchanged',
      oldLineNumber: i + 1,
      newLineNumber: i + 1,
      text,
      tokens: [{ text, type: 'unchanged' }],
    }));
    const splitRows: SplitDiffRow[] = linesA.map((text, i) => ({
      left: { lineNumber: i + 1, text, type: 'unchanged', tokens: [{ text, type: 'unchanged' }] },
      right: { lineNumber: i + 1, text, type: 'unchanged', tokens: [{ text, type: 'unchanged' }] },
    }));
    return {
      lines,
      splitRows,
      additions: 0,
      deletions: 0,
      unchanged: linesA.length,
    };
  }

  const linesA = oldContent === '' ? [] : oldContent.split('\n');
  const linesB = newContent === '' ? [] : newContent.split('\n');

  const m = linesA.length;
  const n = linesB.length;

  if (m === 0) {
    const lines: DiffLine[] = linesB.map((text, i) => ({
      type: 'added',
      newLineNumber: i + 1,
      text,
      tokens: [{ text, type: 'added' }],
    }));
    const splitRows: SplitDiffRow[] = linesB.map((text, i) => ({
      right: { lineNumber: i + 1, text, type: 'added', tokens: [{ text, type: 'added' }] },
    }));
    return { lines, splitRows, additions: n, deletions: 0, unchanged: 0 };
  }

  if (n === 0) {
    const lines: DiffLine[] = linesA.map((text, i) => ({
      type: 'removed',
      oldLineNumber: i + 1,
      text,
      tokens: [{ text, type: 'removed' }],
    }));
    const splitRows: SplitDiffRow[] = linesA.map((text, i) => ({
      left: { lineNumber: i + 1, text, type: 'removed', tokens: [{ text, type: 'removed' }] },
    }));
    return { lines, splitRows, additions: 0, deletions: m, unchanged: 0 };
  }

  // 1. Prefix trimming
  let prefix = 0;
  while (prefix < m && prefix < n && linesA[prefix] === linesB[prefix]) {
    prefix++;
  }

  // 2. Suffix trimming
  let suffix = 0;
  while (
    suffix < m - prefix &&
    suffix < n - prefix &&
    linesA[m - 1 - suffix] === linesB[n - 1 - suffix]
  ) {
    suffix++;
  }

  const prefixLines: DiffLine[] = [];
  const prefixSplitRows: SplitDiffRow[] = [];
  for (let i = 0; i < prefix; i++) {
    const text = linesA[i];
    prefixLines.push({
      type: 'unchanged',
      oldLineNumber: i + 1,
      newLineNumber: i + 1,
      text,
      tokens: [{ text, type: 'unchanged' }],
    });
    prefixSplitRows.push({
      left: { lineNumber: i + 1, text, type: 'unchanged', tokens: [{ text, type: 'unchanged' }] },
      right: { lineNumber: i + 1, text, type: 'unchanged', tokens: [{ text, type: 'unchanged' }] },
    });
  }

  const suffixLines: DiffLine[] = [];
  const suffixSplitRows: SplitDiffRow[] = [];
  for (let s = suffix - 1; s >= 0; s--) {
    const oldIdx = m - 1 - s;
    const newIdx = n - 1 - s;
    const text = linesA[oldIdx];
    suffixLines.push({
      type: 'unchanged',
      oldLineNumber: oldIdx + 1,
      newLineNumber: newIdx + 1,
      text,
      tokens: [{ text, type: 'unchanged' }],
    });
    suffixSplitRows.push({
      left: { lineNumber: oldIdx + 1, text, type: 'unchanged', tokens: [{ text, type: 'unchanged' }] },
      right: { lineNumber: newIdx + 1, text, type: 'unchanged', tokens: [{ text, type: 'unchanged' }] },
    });
  }

  // 3. Middle range Myers diff (unlimited line count)
  const midA = linesA.slice(prefix, m - suffix);
  const midB = linesB.slice(prefix, n - suffix);
  const midM = midA.length;
  const midN = midB.length;

  const middleLines: DiffLine[] = [];
  const middleSplitRows: SplitDiffRow[] = [];

  if (midM === 0 && midN > 0) {
    for (let j = 0; j < midN; j++) {
      const text = midB[j];
      const newLineNumber = prefix + j + 1;
      middleLines.push({
        type: 'added',
        newLineNumber,
        text,
        tokens: [{ text, type: 'added' }],
      });
      middleSplitRows.push({
        right: { lineNumber: newLineNumber, text, type: 'added', tokens: [{ text, type: 'added' }] },
      });
    }
  } else if (midN === 0 && midM > 0) {
    for (let i = 0; i < midM; i++) {
      const text = midA[i];
      const oldLineNumber = prefix + i + 1;
      middleLines.push({
        type: 'removed',
        oldLineNumber,
        text,
        tokens: [{ text, type: 'removed' }],
      });
      middleSplitRows.push({
        left: { lineNumber: oldLineNumber, text, type: 'removed', tokens: [{ text, type: 'removed' }] },
      });
    }
  } else if (midM > 0 && midN > 0) {
    const ops = myersDiff(midA, midB);
    for (const op of ops) {
      if (op.type === 'equal') {
        const text = midA[op.oldIdx];
        middleLines.push({
          type: 'unchanged',
          oldLineNumber: prefix + op.oldIdx + 1,
          newLineNumber: prefix + op.newIdx + 1,
          text,
          tokens: [{ text, type: 'unchanged' }],
        });
      } else if (op.type === 'delete') {
        middleLines.push({
          type: 'removed',
          oldLineNumber: prefix + op.oldIdx + 1,
          text: midA[op.oldIdx],
        });
      } else {
        middleLines.push({
          type: 'added',
          newLineNumber: prefix + op.newIdx + 1,
          text: midB[op.newIdx],
        });
      }
    }

    // Build paired split rows for middle with intra-line word diffs
    let k = 0;
    while (k < middleLines.length) {
      const cur = middleLines[k];
      if (cur.type === 'unchanged') {
        middleSplitRows.push({
          left: { lineNumber: cur.oldLineNumber!, text: cur.text, type: 'unchanged', tokens: cur.tokens },
          right: { lineNumber: cur.newLineNumber!, text: cur.text, type: 'unchanged', tokens: cur.tokens },
        });
        k++;
      } else if (cur.type === 'removed') {
        if (k + 1 < middleLines.length && middleLines[k + 1].type === 'added') {
          const next = middleLines[k + 1];
          const { oldTokens, newTokens } = computeWordDiff(cur.text, next.text);
          cur.tokens = oldTokens;
          next.tokens = newTokens;
          middleSplitRows.push({
            left: { lineNumber: cur.oldLineNumber!, text: cur.text, type: 'removed', tokens: oldTokens },
            right: { lineNumber: next.newLineNumber!, text: next.text, type: 'added', tokens: newTokens },
          });
          k += 2;
        } else {
          cur.tokens = [{ text: cur.text, type: 'removed' }];
          middleSplitRows.push({
            left: { lineNumber: cur.oldLineNumber!, text: cur.text, type: 'removed', tokens: cur.tokens },
          });
          k++;
        }
      } else {
        cur.tokens = [{ text: cur.text, type: 'added' }];
        middleSplitRows.push({
          right: { lineNumber: cur.newLineNumber!, text: cur.text, type: 'added', tokens: cur.tokens },
        });
        k++;
      }
    }
  }

  const allLines = [...prefixLines, ...middleLines, ...suffixLines];
  const allSplitRows = [...prefixSplitRows, ...middleSplitRows, ...suffixSplitRows];

  let additions = 0;
  let deletions = 0;
  let unchanged = 0;
  for (const l of allLines) {
    if (l.type === 'added') additions++;
    else if (l.type === 'removed') deletions++;
    else unchanged++;
  }

  return {
    lines: allLines,
    splitRows: allSplitRows,
    additions,
    deletions,
    unchanged,
  };
}

/**
 * Computes multi-file diff summary across two project file snapshots.
 */
export function computeProjectFileDiffs(
  oldFiles: ProjectFile[],
  newFiles: ProjectFile[],
): FileDiffSummary[] {
  const fileMap = new Map<string, { oldFile?: ProjectFile; newFile?: ProjectFile }>();

  for (const f of oldFiles) {
    fileMap.set(f.id, { oldFile: f });
  }

  for (const f of newFiles) {
    const existing = fileMap.get(f.id) || Array.from(fileMap.values()).find((v) => v.oldFile?.name === f.name);
    if (existing) {
      existing.newFile = f;
    } else {
      fileMap.set(f.id, { newFile: f });
    }
  }

  const summaries: FileDiffSummary[] = [];

  for (const [fileId, { oldFile, newFile }] of fileMap.entries()) {
    const fileName = newFile?.name || oldFile?.name || 'file';
    const oldContent = oldFile?.content || '';
    const newContent = newFile?.content || '';

    let status: 'modified' | 'added' | 'deleted' | 'unchanged' = 'unchanged';
    if (!oldFile && newFile) {
      status = 'added';
    } else if (oldFile && !newFile) {
      status = 'deleted';
    } else if (oldContent !== newContent) {
      status = 'modified';
    }

    const diff = computeLineDiff(oldContent, newContent);

    summaries.push({
      fileId,
      fileName,
      status,
      additions: diff.additions,
      deletions: diff.deletions,
      oldContent,
      newContent,
      diff,
    });
  }

  const order = { modified: 0, added: 1, deleted: 2, unchanged: 3 };
  summaries.sort((a, b) => order[a.status] - order[b.status] || a.fileName.localeCompare(b.fileName));

  return summaries;
}
