// The record: one snapshot per Singapore day, kept on disk as JSON.

import fs from 'node:fs/promises';
import path from 'node:path';
import { MODEL_VERSION } from '../shared/model.js';
import { DATA_DIR } from './static-data.js';

const FILE = path.join(DATA_DIR, 'snapshots.json');
let memo = null;
let writing = Promise.resolve();

export async function readSnapshots() {
  if (memo) return memo;
  try {
    memo = JSON.parse(await fs.readFile(FILE, 'utf8'));
  } catch {
    memo = [];
  }
  return memo;
}

async function persist() {
  await fs.mkdir(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(memo, null, 1));
  await fs.rename(tmp, FILE);
}

/** Compact per-area record: { "BEDOK": 84.6, … } (null where an area had no reading). */
export function areaScores(areas) {
  if (!areas) return undefined;
  return Object.fromEntries(areas.map((a) => [a.name, a.index?.overall ?? null]));
}

export function toSnapshot(date, index, source, readAt, areas) {
  return {
    date,
    model: MODEL_VERSION,
    overall: index.overall,
    coverage: index.coverage,
    source,
    readAt,
    pillars: index.pillars.map((p) => ({ id: p.id, score: p.score })),
    ...(areas ? { areas: areaScores(areas) } : {}),
  };
}

/** Merge fields into a held snapshot (used to back-fill area scores). */
export async function patchSnapshot(date, patch) {
  const list = await readSnapshots();
  const snap = list.find((s) => s.date === date);
  if (!snap) return false;
  Object.assign(snap, patch);
  writing = writing.then(persist, persist);
  await writing;
  return true;
}

/** Add a snapshot only if that day is not already held. Returns true if stored. */
export async function addSnapshot(snap) {
  const list = await readSnapshots();
  if (list.some((s) => s.date === snap.date)) return false;
  list.push(snap);
  list.sort((a, b) => a.date.localeCompare(b.date));
  writing = writing.then(persist, persist);
  await writing;
  return true;
}

export async function getSnapshot(date) {
  return (await readSnapshots()).find((s) => s.date === date) || null;
}
