#!/usr/bin/env node
/**
 * Teeex — Static Asset Chunker for Cloudflare Pages ($0 / Zero-Worker-Quota Mode).
 *
 * Splits any engine binary (>24 MiB) in `dist/core/busytex/` into <=24 MiB static
 * chunks under `dist/core/busytex/chunks/` with a SHA-256 manifest, then removes
 * the oversized unchunked source from `dist/core/busytex/`.
 *
 * This lets Cloudflare Pages serve the entire TeX Live WASM engine as unlimited-
 * bandwidth static files without R2 or Cloudflare Workers Functions.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST_BUSYTEX = join(ROOT, 'dist', 'core', 'busytex');
export const DEFAULT_CHUNK_SIZE = 24 * 1024 * 1024; // 24 MiB (< 25 MiB CF Pages limit)

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export async function chunkAssetBuffer(name, buf, outDir, chunkSize = DEFAULT_CHUNK_SIZE) {
  const chunks = [];
  const totalParts = Math.ceil(buf.byteLength / chunkSize);

  for (let i = 0; i < totalParts; i++) {
    const start = i * chunkSize;
    const end = Math.min(start + chunkSize, buf.byteLength);
    const slice = buf.subarray(start, end);
    const partName = `${name}.part-${String(i).padStart(2, '0')}`;
    await writeFile(join(outDir, partName), slice);
    chunks.push({
      file: partName,
      bytes: slice.byteLength,
      sha256: sha256Hex(slice),
    });
  }

  return {
    bytes: buf.byteLength,
    sha256: sha256Hex(buf),
    chunks,
  };
}

export async function chunkDistEngineAssets({
  distBusytexDir = DIST_BUSYTEX,
  chunkSize = DEFAULT_CHUNK_SIZE,
} = {}) {
  if (!existsSync(distBusytexDir)) {
    return { chunkedAssets: [], manifestPath: null };
  }

  const chunksDir = join(distBusytexDir, 'chunks');
  const entries = await readdir(distBusytexDir, { withFileTypes: true });
  const assets = {};
  const chunkedAssets = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fullPath = join(distBusytexDir, entry.name);
    const info = await stat(fullPath);
    if (info.size <= chunkSize) continue;

    await mkdir(chunksDir, { recursive: true });
    const buf = await readFile(fullPath);
    assets[entry.name] = await chunkAssetBuffer(entry.name, buf, chunksDir, chunkSize);
    chunkedAssets.push({ name: entry.name, bytes: info.size, parts: assets[entry.name].chunks.length });
    await rm(fullPath, { force: true });
  }

  if (chunkedAssets.length === 0) {
    return { chunkedAssets: [], manifestPath: null };
  }

  const manifestPath = join(chunksDir, 'manifest.json');
  const manifest = {
    version: '1.4.0',
    chunkSize,
    generatedAt: new Date().toISOString(),
    assets,
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { chunkedAssets, manifestPath };
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  chunkDistEngineAssets()
    .then(({ chunkedAssets }) => {
      if (chunkedAssets.length === 0) {
        console.log('  [chunk] No engine assets > 24 MiB found in dist/core/busytex.');
        return;
      }
      for (const item of chunkedAssets) {
        const mib = (item.bytes / 1024 / 1024).toFixed(1);
        console.log(`  [chunk] ${item.name} (${mib} MiB) -> ${item.parts} static chunks`);
      }
    })
    .catch((err) => {
      console.error('Failed to chunk engine assets:', err);
      process.exit(1);
    });
}
