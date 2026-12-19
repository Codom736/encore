// importer.js — copies songs the user picks into Encore's storage.
// Songs already in the library (same file name and size) are skipped, which is what
// makes "Sync" fast: pick the whole foobar folder again and only new songs get copied.

import { readTags } from './tags.js';
import * as db from './db.js';

const AUDIO_EXT = /\.(mp3|flac|m4a|m4b|mp4|aac|wav)$/i;
const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;
const MIME = { mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav' };

export const sourceKey = (name, size) => `${name.toLowerCase()}|${size}`;

const newId = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const dirOf = (f) => (f.webkitRelativePath || '').split('/').slice(0, -1).join('/');

export function isAudioFile(f) { return AUDIO_EXT.test(f.name); }

export async function importFiles(fileList, knownKeys, onProgress, shouldStop) {
  const files = [...fileList];
  const audio = files.filter(isAudioFile);
  const covers = coverImagesByFolder(files.filter((f) => IMAGE_EXT.test(f.name)));
  const result = { total: audio.length, added: [], skipped: 0, failed: [], outOfSpace: false, stopped: false };

  for (let i = 0; i < audio.length; i++) {
    if (shouldStop()) { result.stopped = true; break; }
    const file = audio[i];
    onProgress({ done: i, total: audio.length, name: file.name, added: result.added.length });
    const key = sourceKey(file.name, file.size);
    if (knownKeys.has(key)) { result.skipped++; continue; }
    try {
      const track = await importOne(file, key, covers.get(dirOf(file)));
      knownKeys.add(key);
      result.added.push(track);
    } catch (err) {
      if (err && (err.name === 'QuotaExceededError' || /quota|space/i.test(err.message || ''))) {
        result.outOfSpace = true;
        break;
      }
      console.error('Import failed for', file.name, err);
      result.failed.push({ name: file.name, reason: (err && err.message) || String(err) });
    }
  }
  onProgress({ done: audio.length, total: audio.length, name: '', added: result.added.length });
  return result;
}

async function importOne(file, key, folderCover) {
  const tags = await readTags(file);

  let picture = tags.picture ? new Blob([tags.picture.data.slice()], { type: tags.picture.mime }) : null;
  if (!picture && folderCover) picture = folderCover;
  const artId = picture ? await saveArt(picture) : null;

  // Copy the bytes so the song no longer depends on the file picker's temporary copy.
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const mime = MIME[ext] || file.type || 'audio/mpeg';
  const blob = new Blob([await file.arrayBuffer()], { type: mime });

  const fromName = guessFromFileName(file.name);
  const track = {
    id: newId(),
    srcKey: key,
    fileName: file.name,
    size: file.size,
    mime,
    title: tags.title || fromName.title,
    artist: tags.artist || fromName.artist,
    albumArtist: tags.albumArtist,
    album: tags.album,
    genre: tags.genre,
    year: tags.year,
    trackNo: tags.trackNo,
    discNo: tags.discNo,
    duration: tags.duration,
    artId,
    addedAt: Date.now(),
  };
  await db.putTrack(track, blob, tags.lyrics ? { text: tags.lyrics, source: 'embedded' } : null);
  return track;
}

// "Blaqk Audio - Bliss.mp3" → artist "Blaqk Audio", title "Bliss". "03 Bliss.mp3" → title "Bliss".
function guessFromFileName(name) {
  const base = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  const m = base.match(/^(.+?)\s+-\s+(.+)$/);
  if (m && !/^\d+$/.test(m[1])) return { artist: m[1].trim(), title: m[2].replace(/^\d{1,3}[.\s-]+/, '').trim() };
  return { artist: '', title: base.replace(/^\d{1,3}[.\s-]+\s*/, '') || base };
}

// For songs without embedded art: use cover.jpg / folder.jpg / front.jpg from the same folder,
// or the only image in that folder.
function coverImagesByFolder(images) {
  const byDir = new Map();
  for (const img of images) {
    const d = dirOf(img);
    if (!byDir.has(d)) byDir.set(d, []);
    byDir.get(d).push(img);
  }
  const result = new Map();
  for (const [dir, list] of byDir) {
    const preferred = list.find((f) => /^(cover|folder|front|album)\b/i.test(f.name));
    if (preferred || list.length === 1) result.set(dir, preferred || list[0]);
  }
  return result;
}

// ---------- album art ----------

const artInFlight = new Map();

// Stores each distinct picture once (an album's 12 songs share one copy) plus a small
// thumbnail for fast scrolling. Returns the art id, or null if the picture can't be decoded.
export async function saveArt(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const id = 'a' + hash(bytes).toString(36) + bytes.length.toString(36);
  if (artInFlight.has(id)) return artInFlight.get(id);
  const job = (async () => {
    if (await db.has('art', id)) return id;
    const thumb = await makeThumbnail(blob, 300);
    if (!thumb) return null;
    await db.put('art', { full: blob, thumb }, id);
    return id;
  })();
  artInFlight.set(id, job);
  try { return await job; } finally { artInFlight.delete(id); }
}

// A picture you chose from Photos/Files: cropped square and shrunk (phone photos are huge).
export async function saveImageFile(file) {
  const square = await makeThumbnail(file, 1000);
  return square ? saveArt(square) : null;
}

function hash(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

async function makeThumbnail(blob, size) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!side) return null;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    canvas.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
