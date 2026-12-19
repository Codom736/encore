// artwork.js — finding album covers online for albums whose files came without one.
// Looks in Apple's iTunes catalog first (great covers, big catalog), then in MusicBrainz's
// Cover Art Archive (good for rarer albums). Only the album title and artist name are sent.

import { norm, isVarious } from './library.js';
import { saveArt } from './importer.js';

// "Abbey Road (Remastered 2009) [Deluxe]" -> "Abbey Road"
const EXTRAS = /\s*[([][^)\]]*\b(deluxe|remaster(ed)?|edition|expanded|anniversary|bonus|version|explicit|clean|mono|stereo|disc|cd|special|collector'?s|reissue|\d{4} mix)\b[^)\]]*[)\]]/gi;
export const cleanTitle = (s) => (s || '').replace(EXTRAS, '').trim() || (s || '').trim();

// for comparing names: no "The", no punctuation, "&" = "and"
const simple = (s) => norm(s).replace(/^the /, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

function searchText(album) {
  const title = cleanTitle(album.title);
  const various = !!album.show || isVarious(album.artistName);
  return { title, artist: various ? '' : album.artistName, various };
}

async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) { const e = new Error('HTTP ' + res.status); e.status = res.status; throw e; }
  return res.json();
}

export async function searchITunes(album, limit = 12, term) {
  const q = searchText(album);
  const words = term || [q.artist, q.title].filter(Boolean).join(' ');
  const data = await getJson(`https://itunes.apple.com/search?term=${encodeURIComponent(words)}&media=music&entity=album&limit=${limit}`);
  return (data.results || []).filter((r) => r.artworkUrl100).map((r) => ({
    source: 'iTunes',
    title: r.collectionName || '',
    artist: r.artistName || '',
    year: (r.releaseDate || '').slice(0, 4),
    preview: r.artworkUrl100.replace(/\/\d+x\d+bb\./, '/300x300bb.'),
    full: r.artworkUrl100.replace(/\/\d+x\d+bb\./, '/1000x1000bb.'),
  }));
}

// MusicBrainz often answers "busy" (503); give it one more try before giving up.
export async function searchMusicBrainz(album, limit = 8, term) {
  try { return await searchMusicBrainzOnce(album, limit, term); } catch (e) {
    if (e.status !== 503) throw e;
    await new Promise((r) => setTimeout(r, 2500));
    return searchMusicBrainzOnce(album, limit, term);
  }
}

async function searchMusicBrainzOnce(album, limit, term) {
  const q = searchText(album);
  const strip = (s) => s.replace(/["\\]/g, ' ');
  const query = term ? strip(term)
    : `releasegroup:"${strip(q.title)}"` + (q.artist ? ` AND artist:"${strip(q.artist)}"` : '');
  const data = await getJson(`https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(query)}&fmt=json&limit=${limit}`);
  return (data['release-groups'] || []).map((g) => ({
    source: 'MusicBrainz',
    title: g.title || '',
    artist: ((g['artist-credit'] || [])[0] || {}).name || '',
    year: (g['first-release-date'] || '').slice(0, 4),
    preview: `https://coverartarchive.org/release-group/${g.id}/front-250`,
    full: `https://coverartarchive.org/release-group/${g.id}/front-1200`,
    alts: [`https://coverartarchive.org/release-group/${g.id}/front-500`, `https://coverartarchive.org/release-group/${g.id}/front`],
  }));
}

// Choices to show for one album: iTunes, topped up from MusicBrainz when iTunes has few.
export async function searchCovers(album, term) {
  let found = [];
  let failures = 0;
  try { found = await searchITunes(album, 12, term); } catch { failures++; }
  if (found.length < 4) {
    try { found = found.concat(await searchMusicBrainz(album, 8, term)); } catch { failures++; }
  }
  if (!found.length && failures === 2) throw new Error('offline');
  return found;
}

// How well a search result matches the album (-1 = not a match).
export function matchScore(c, album) {
  const q = searchText(album);
  const want = simple(q.title), got = simple(cleanTitle(c.title));
  if (!want || !got) return -1;
  let s;
  if (got === want) s = 4;
  else if (got.startsWith(want) || want.startsWith(got)) s = 2;
  else return -1;
  if (q.various) return s + 1;
  const a = simple(q.artist), b = simple(c.artist);
  if (a === b) return s + 3;
  if (b.includes(a) || a.includes(b)) return s + 2;
  return -1;
}

export function bestMatch(list, album) {
  let best = null, bestScore = -1;
  for (const c of list) {
    const s = matchScore(c, album);
    if (s > bestScore) { best = c; bestScore = s; }
  }
  return best;
}

// Downloads a cover and stores it like embedded art. Returns the art id, or null if
// there's no picture at that address (MusicBrainz entries without a cover).
export async function downloadCover(url) {
  const res = await fetch(url);
  if (res.status === 404) return null;
  if (!res.ok) { const e = new Error('HTTP ' + res.status); e.status = res.status; throw e; }
  const blob = await res.blob();
  if (!/^image\//.test(blob.type)) return null;
  return saveArt(blob);
}

// Downloads a search result's cover, trying smaller sizes if the big one isn't there.
// Returns { id, url } or null.
export async function downloadChoice(c) {
  for (const url of [c.full, ...(c.alts || [])]) {
    const id = await downloadCover(url);
    if (id) return { id, url };
  }
  return null;
}
