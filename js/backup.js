// backup.js — save and restore everything that isn't the music itself:
// playlists, listening history, audiobook spots, Audiobooks/Music moves and deleted songs.
//
// Songs are identified by their file (name + size, the same key Sync uses), not by Encore's
// internal ids, so a backup still matches after the music is imported again in a fresh install.

import * as db from './db.js';
import { sourceKey } from './importer.js';

const BOOKS_KEY = 'encore.books';
const srcOf = (t) => t.srcKey || sourceKey(t.fileName, t.size);

export async function makeBackup(lib) {
  const idToSrc = new Map([...lib.tracks.values()].map((t) => [t.id, srcOf(t)]));
  const kv = new Map(await db.entries('kv'));
  const plays = (await db.getAll('plays')).map((p) => ({ ...p, src: p.src || idToSrc.get(p.trackId) || null }));
  const playlists = (kv.get('playlists') || []).map((p) => ({ ...p, songs: p.trackIds.map((id) => idToSrc.get(id)).filter(Boolean) }));
  playlists.forEach((p) => delete p.trackIds);
  const counters = {};
  for (const [k, v] of kv) if (/^listen(-book)?:/.test(k)) counters[k] = v;
  let books = {};
  try { books = JSON.parse(localStorage.getItem(BOOKS_KEY) || '{}'); } catch { /* none */ }
  for (const spot of Object.values(books)) spot.src = idToSrc.get(spot.trackId) || spot.src || null;
  // Lyrics you downloaded or pasted (lyrics inside the song files come back with the files).
  const lyrics = (await db.entries('lyrics'))
    .filter(([id, rec]) => rec && rec.source !== 'embedded' && idToSrc.has(id))
    .map(([id, rec]) => ({ src: idToSrc.get(id), text: rec.text || '', synced: rec.synced || '', source: rec.source || 'pasted', instrumental: !!rec.instrumental }));
  return {
    lyrics,
    app: 'Encore', format: 1, savedAt: new Date().toISOString(),
    playlists, plays, counters, books,
    overrides: kv.get('overrides') || { albums: {} },
    deletedKeys: kv.get('deletedKeys') || [],
  };
}

// Merges a backup into this Encore. Safe to run more than once: nothing is doubled up.
export async function restoreBackup(data, lib) {
  if (!data || data.app !== 'Encore') throw new Error("This file isn't an Encore backup.");
  const srcToId = new Map([...lib.tracks.values()].map((t) => [srcOf(t), t.id]));
  const report = { playlists: 0, songsMatched: 0, songsMissing: 0, plays: 0, books: 0 };

  // Playlists: same name → add missing songs; otherwise create.
  const lists = (await db.get('kv', 'playlists')) || [];
  for (const p of data.playlists || []) {
    const ids = [];
    for (const s of p.songs || []) {
      const id = srcToId.get(s);
      if (id) { ids.push(id); report.songsMatched++; } else report.songsMissing++;
    }
    let target = lists.find((x) => x.name === p.name);
    if (!target) {
      target = { id: p.id || 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: p.name, trackIds: [], createdAt: p.createdAt || Date.now(), updatedAt: Date.now() };
      lists.push(target);
    }
    const have = new Set(target.trackIds);
    for (const id of ids) if (!have.has(id)) { have.add(id); target.trackIds.push(id); }
    report.playlists++;
  }
  await db.put('kv', lists, 'playlists');

  // Play history: skip plays already here (same song and time).
  const existing = new Set((await db.getAll('plays')).map((p) => `${p.src || p.trackId}|${p.ts}`));
  const idToSrc = new Map([...lib.tracks.values()].map((t) => [t.id, srcOf(t)]));
  for (const p of await db.getAll('plays')) existing.add(`${idToSrc.get(p.trackId)}|${p.ts}`);
  for (const p of data.plays || []) {
    if (existing.has(`${p.src || p.trackId}|${p.ts}`)) continue;
    const rec = { ...p, trackId: (p.src && srcToId.get(p.src)) || null };
    await db.put('plays', rec);
    existing.add(`${p.src || p.trackId}|${p.ts}`);
    report.plays++;
  }

  // Listening time per day: keep the larger total, so restoring twice doesn't double it.
  for (const [k, v] of Object.entries(data.counters || {})) {
    const cur = (await db.get('kv', k)) || 0;
    if (v > cur) await db.put('kv', v, k);
  }

  // Audiobook spots.
  let books = {};
  try { books = JSON.parse(localStorage.getItem(BOOKS_KEY) || '{}'); } catch { /* none */ }
  for (const [key, spot] of Object.entries(data.books || {})) {
    const id = spot.src ? srcToId.get(spot.src) : null;
    if (!id && !spot.finished) continue;
    if (!books[key] || (books[key].at || 0) < (spot.at || 0)) { books[key] = { ...spot, trackId: id || spot.trackId }; report.books++; }
  }
  localStorage.setItem(BOOKS_KEY, JSON.stringify(books));

  // Lyrics: fill in songs that don't have any yet (older backups called these pastedLyrics).
  report.lyrics = 0;
  for (const l of [...(data.lyrics || []), ...(data.pastedLyrics || [])]) {
    const id = srcToId.get(l.src);
    const cur = id ? await db.get('lyrics', id) : null;
    if (id && (!cur || cur.source === 'embedded' && l.source === 'pasted')) {
      await db.put('lyrics', { text: l.text, synced: l.synced, source: l.source || 'pasted', instrumental: !!l.instrumental, at: Date.now() }, id);
      report.lyrics++;
    }
  }

  // Library fixes (Audiobooks/Music moves, musical marks, artist merges and renames, song edits)
  // and the deleted-songs list. Choices already made here win over the backup's.
  const overrides = (await db.get('kv', 'overrides')) || {};
  const from = data.overrides || {};
  for (const k of ['albums', 'shows', 'artistMerge', 'mergeLabels', 'artistNames', 'tracks', 'art', 'artUrls']) overrides[k] = { ...(from[k] || {}), ...(overrides[k] || {}) };
  await db.put('kv', overrides, 'overrides');
  const deleted = new Set([...((await db.get('kv', 'deletedKeys')) || []), ...(data.deletedKeys || [])]);
  await db.put('kv', [...deleted], 'deletedKeys');

  return report;
}
