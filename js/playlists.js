// playlists.js — your playlists, saved on the phone with everything else.
// Each playlist: { id, name, trackIds: [...], createdAt, updatedAt }

import * as db from './db.js';

let lists = [];

export async function loadPlaylists() {
  lists = (await db.get('kv', 'playlists')) || [];
  return lists;
}
export const allPlaylists = () => lists;
export const getPlaylist = (id) => lists.find((p) => p.id === id) || null;

async function save() { await db.put('kv', lists, 'playlists'); }
const touch = (p) => { p.updatedAt = Date.now(); };

export async function createPlaylist(name) {
  const p = {
    id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: name.trim() || 'New Playlist', trackIds: [], createdAt: Date.now(), updatedAt: Date.now(),
  };
  lists.push(p);
  await save();
  return p;
}

// Adds songs to the end, skipping any already in the playlist.
export async function addToPlaylist(id, trackIds) {
  const p = getPlaylist(id);
  if (!p) return { added: 0, skipped: trackIds.length };
  const have = new Set(p.trackIds);
  let added = 0;
  for (const t of trackIds) {
    if (have.has(t)) continue;
    have.add(t);
    p.trackIds.push(t);
    added++;
  }
  touch(p);
  await save();
  return { added, skipped: trackIds.length - added };
}

export async function removeFromPlaylist(id, index) {
  const p = getPlaylist(id);
  if (!p) return;
  p.trackIds.splice(index, 1);
  touch(p);
  await save();
}

export async function movePlaylistTrack(id, from, to) {
  const p = getPlaylist(id);
  if (!p || from === to) return;
  const [x] = p.trackIds.splice(from, 1);
  p.trackIds.splice(to, 0, x);
  touch(p);
  await save();
}

export async function renamePlaylist(id, name) {
  const p = getPlaylist(id);
  if (!p || !name.trim()) return;
  p.name = name.trim();
  touch(p);
  await save();
}

export async function deletePlaylist(id) {
  lists = lists.filter((p) => p.id !== id);
  await save();
}

// After songs are deleted from Encore, drop them from every playlist.
export async function dropMissingTracks(validIds) {
  let changed = false;
  for (const p of lists) {
    const kept = p.trackIds.filter((t) => validIds.has(t));
    if (kept.length !== p.trackIds.length) { p.trackIds = kept; changed = true; }
  }
  if (changed) await save();
}
