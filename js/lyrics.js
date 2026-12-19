// lyrics.js — finding, saving and reading lyrics.
//
// Saved per song in the "lyrics" store: { text, synced, source, instrumental, at }
//   text   — plain lyrics
//   synced — time-stamped lyrics in LRC format ("[01:23.45] a line"), when available
//   source — 'embedded' (from the MP3 itself), 'lrclib' (downloaded), or 'pasted'
// Songs looked up but not found are listed in kv "lyricsMissing" so bulk runs skip them.
//
// Downloads come from LRCLIB (lrclib.net), a free open lyrics library. Only a song's title,
// artist, album and length are sent.

import * as db from './db.js';
import { primaryArtist } from './library.js';

const API = 'https://lrclib.net/api';
const LRC_STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

export const hasTimestamps = (s) => /\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(s || '');

// Turns LRC text into [{ t: seconds, text }], sorted by time. Handles several stamps per
// line and an [offset:±ms] tag.
export function parseLrc(lrc) {
  const lines = [];
  let offset = 0;
  for (const raw of (lrc || '').split(/\r?\n/)) {
    const off = raw.match(/^\[offset:\s*([+-]?\d+)\]/i);
    if (off) { offset = parseInt(off[1], 10) / 1000; continue; }
    const stamps = [...raw.matchAll(LRC_STAMP)];
    if (!stamps.length) continue;
    const text = raw.replace(LRC_STAMP, '').replace(/<\d{1,2}:\d{2}(?:\.\d+)?>/g, '').trim();
    for (const m of stamps) {
      const frac = m[3] ? parseInt(m[3], 10) / (m[3].length === 3 ? 1000 : 100) : 0;
      lines.push({ t: Math.max(0, parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + frac - offset), text });
    }
  }
  return lines.sort((a, b) => a.t - b.t);
}

// What the lyrics screen shows for a saved record.
export function lyricsView(rec) {
  if (!rec) return null;
  if (rec.instrumental) return { kind: 'instrumental' };
  const syncedText = rec.synced || (hasTimestamps(rec.text) ? rec.text : '');
  if (syncedText) {
    const lines = parseLrc(syncedText);
    if (lines.length) return { kind: 'synced', lines };
  }
  const plain = (rec.text || '').trim();
  return plain ? { kind: 'plain', text: plain } : null;
}

export const getLyrics = (trackId) => db.get('lyrics', trackId);
export const lyricsIds = async () => new Set(await db.keys('lyrics'));

export async function saveLyrics(trackId, rec) {
  await db.put('lyrics', { ...rec, at: Date.now() }, trackId);
  await markMissing(trackId, false);
}
export async function removeLyrics(trackId) { await db.deleteKeys('lyrics', [trackId]); }

export async function missingMap() { return (await db.get('kv', 'lyricsMissing')) || {}; }
async function markMissing(trackId, missing) {
  const m = await missingMap();
  if (missing) m[trackId] = Date.now(); else if (!(trackId in m)) return; else delete m[trackId];
  await db.put('kv', m, 'lyricsMissing');
}
export async function clearMissing() { await db.put('kv', {}, 'lyricsMissing'); }

// Tidies a title for searching: drops "(feat. …)", "- Remastered 2011", "(Live)" and similar.
function cleanTitle(title) {
  return (title || '')
    .replace(/\s*[([](feat\.?|ft\.?|featuring|with)\s[^)\]]*[)\]]/gi, '')
    .replace(/\s*[-–]\s*(\d{4}\s+)?(remaster(ed)?|mono|stereo|single|radio edit|album version|live)\b.*$/i, '')
    .replace(/\s*[([](\d{4}\s+)?(remaster(ed)?|mono|stereo|single version|radio edit|album version)[^)\]]*[)\]]/gi, '')
    .trim() || (title || '').trim();
}

async function getJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Lyrics service error (${res.status})`);
  return res.json();
}

function pickBest(results, duration) {
  const list = Array.isArray(results) ? results : results && typeof results === 'object' ? [results] : [];
  const usable = list.filter((r) => r && (r.syncedLyrics || r.plainLyrics || r.instrumental));
  if (!usable.length) return null;
  const score = (r) => (r.syncedLyrics ? 2 : 0) + (duration && r.duration && Math.abs(r.duration - duration) <= 4 ? 3 : 0)
    - (duration && r.duration ? Math.min(3, Math.abs(r.duration - duration) / 20) : 0);
  return usable.sort((a, b) => score(b) - score(a))[0];
}

// Looks up lyrics online. Returns a record to save, or null if LRCLIB doesn't have the song.
// Throws if there's no internet or the service is down.
export async function findLyrics(t) {
  const artist = primaryArtist(t.artist) || primaryArtist(t.albumArtist) || '';
  const title = cleanTitle(t.title);
  const dur = Math.round(t.duration || 0);
  const q = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();
  let hit = null;
  if (artist && title && dur) hit = await getJson(`${API}/get?${q({ artist_name: artist, track_name: title, album_name: t.album, duration: dur })}`);
  if (!hit && artist && title && dur) hit = await getJson(`${API}/get?${q({ artist_name: artist, track_name: title, duration: dur })}`);
  if (!hit) hit = pickBest(await getJson(`${API}/search?${q({ track_name: title, artist_name: artist })}`), dur);
  if (!hit) hit = pickBest(await getJson(`${API}/search?${q({ q: `${artist} ${title}` })}`), dur);
  if (!hit || (!hit.syncedLyrics && !hit.plainLyrics && !hit.instrumental)) return null;
  return { text: hit.plainLyrics || '', synced: hit.syncedLyrics || '', instrumental: !!hit.instrumental && !hit.plainLyrics, source: 'lrclib', lrclibId: hit.id };
}

// Find and save, or remember that it wasn't found.
export async function fetchAndSave(t) {
  const rec = await findLyrics(t);
  if (rec) { await saveLyrics(t.id, rec); return rec; }
  await markMissing(t.id, true);
  return null;
}
