// Regenerates the fork's Security page sections from the single source in
// packages/docs/fork/security-sections.json. Each block sits between MDX
// comment markers; when a merge brings in an unmarked upstream file, the
// stored anchor line restores the block at the same place.
//
// Usage: node scripts/docs/sync-fork-sections.mjs [--check]

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const sourcePath = path.join(repoRoot, 'packages', 'docs', 'fork', 'security-sections.json');
const docsRoot = path.join(repoRoot, 'packages', 'docs', 'content', 'docs');
const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
const checkOnly = process.argv.includes('--check');
const slots = ['ocr', 'intranet', 'sourceControl', 'voice'];

const startMarker = (slot) => `{/* openchamber-fork:security:${slot}:start */}`;
const endMarker = (slot) => `{/* openchamber-fork:security:${slot}:end */}`;

function applyBlock(lines, slot, block) {
  const start = startMarker(slot);
  const end = endMarker(slot);
  const blockLines = block.content.split('\n');
  const existingStart = lines.indexOf(start);
  if (existingStart !== -1) {
    const existingEnd = lines.indexOf(end, existingStart + 1);
    if (existingEnd === -1) throw new Error(`missing ${end}`);
    lines.splice(existingStart + 1, existingEnd - existingStart - 1, ...blockLines);
    return;
  }
  const anchorIndex = lines.indexOf(block.anchor);
  if (anchorIndex === -1) {
    throw new Error(`anchor not found for ${slot}: ${block.anchor}`);
  }
  const insertAt = block.position === 'before' ? anchorIndex : anchorIndex + 1;
  lines.splice(insertAt, 0, start, ...blockLines, end);
}

let changed = 0;
for (const [locale, blocks] of Object.entries(source.locales)) {
  const filePath = path.join(docsRoot, locale === 'en' ? 'security.mdx' : `${locale}/security.mdx`);
  const original = readFileSync(filePath, 'utf8');
  const lines = original.split('\n');
  for (const slot of slots) {
    const block = blocks[slot];
    if (!block) throw new Error(`missing ${locale}.${slot} in source`);
    applyBlock(lines, slot, block);
  }
  const next = lines.join('\n');
  if (next === original) continue;
  changed += 1;
  if (checkOnly) {
    console.error(`Out of date: ${path.relative(repoRoot, filePath)}`);
  } else {
    writeFileSync(filePath, next);
  }
}

if (checkOnly && changed > 0) {
  console.error('Run `node scripts/docs/sync-fork-sections.mjs` to update the Security pages.');
  process.exit(1);
}
console.log(`${checkOnly ? 'Checked' : 'Synced'} ${Object.keys(source.locales).length} Security pages (${changed} changed).`);
