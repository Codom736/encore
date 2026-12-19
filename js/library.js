// library.js — turns the flat list of songs into Artists, Albums and Musicals.
//
// The rules that clean up the Artists page:
//   • "Queen/David Bowie", "Queen feat. David Bowie", "Queen (ft. Michael Jackson)" all count as Queen.
//   • If a song has an Album Artist tag, that decides where it's filed.
//   • "&" and "," are never split, so "Simon & Garfunkel" and "Earth, Wind & Fire" stay whole.
//   • Short all-caps names around a slash like "AC/DC" are left alone.
//   • Albums that look like a musical or soundtrack become one entry named after the show
//     ("Hamilton") instead of one entry per singer.

export const norm = (s) => (s || '')
  .normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[‘’`]/g, "'").replace(/\s+/g, ' ').trim();

export const isVarious = (s) => /^(various( artists)?|va|v\.a\.|multiple artists|verschiedene interpreten)$/i.test((s || '').trim());

const SPLIT = /\s*(?:\/|;|\|)\s*|\s+(?:feat\.?|ft\.?|featuring)\s+|\s*[([]\s*(?:feat\.?|ft\.?|featuring)\s[\s\S]*$/i;

export function primaryArtist(raw) {
  if (!raw) return '';
  const kept = [];
  // Keep short all-caps slash names like "AC/DC" whole. Mixed case ("OK Go/Ben Harper") still splits.
  const s = raw.trim().replace(/(^|\s)([A-Z0-9]{1,3})\/([A-Z0-9]{1,3})(?=$|[\s/;])/g, (m, lead) => { kept.push(m.slice(lead.length)); return `${lead}\u0001${kept.length - 1}\u0001`; });
  const first = s.split(SPLIT)[0].replace(/\u0001(\d+)\u0001/g, (_, i) => kept[+i]).trim();
  return first || raw.trim();
}

const SHOW_TEXT = /(original (broadway|london|west end|off[- ]broadway|cast|motion picture|movie|film|television|tv|studio|concept|australian|national)|cast recording|cast album|\bmusical\b|\bsoundtrack\b|\bost\b|\bbroadway\b)/i;
const SHOW_GENRE = /(soundtrack|musical|show ?tunes|broadway|theat(er|re)|cast recording|stage|film score|movie)/i;
// Cast albums are "Musical" even when tagged with a Soundtrack genre; everything else is "Soundtrack".
const STAGE = /(\bcast\b|broadway|west end|\bmusical\b|show ?tunes|\bstage\b|theat(er|re))/i;

// "Hamilton (Original Broadway Cast Recording)" → "Hamilton"
export function showName(album) {
  let s = album || '';
  s = s.replace(/\s*[([][^)\]]*(cast|soundtrack|recording|motion picture|musical|score|edition|deluxe|version|remaster|music from|songs from)[^)\]]*[)\]]/gi, '');
  s = s.replace(/\s*[-:–—]\s*(the )?(original|music from|songs from|soundtrack|ost|deluxe)\b.*$/i, '');
  s = s.replace(/\s+(original )?(motion picture )?(soundtrack|ost|the musical|cast recording)$/i, '');
  return s.trim() || (album || '').trim();
}

// Sort ignoring a leading "The", with numbers and symbols at the end under "#".
export function sortKey(name) {
  return norm(name).replace(/^the /, '').replace(/^[^a-z0-9]+/, '');
}
export function sortLetter(name) {
  const c = sortKey(name).charAt(0).toUpperCase();
  return c >= 'A' && c <= 'Z' ? c : '#';
}
const compareNames = (a, b) => {
  const la = sortLetter(a), lb = sortLetter(b);
  if (la !== lb) return la === '#' ? 1 : lb === '#' ? -1 : la < lb ? -1 : 1;
  return sortKey(a).localeCompare(sortKey(b));
};

function mostCommon(values) {
  const counts = new Map();
  let best = '', bestN = 0;
  for (const v of values) {
    if (!v) continue;
    const n = (counts.get(v) || 0) + 1;
    counts.set(v, n);
    if (n > bestN) { best = v; bestN = n; }
  }
  return best;
}

// Album keys for songs with no album tag start with this. Real titles are lowercased in keys,
// so the capitals can't clash with one. (Through 1.7 this was a null character, which HTML
// replaces when it's put in a data-key, so tapping "Unknown Album" found nothing.)
const NO_ALBUM = 'NO-ALBUM:';

// Moves choices saved under the old null-character keys to the new ones. True if any changed.
export function fixOldAlbumKeys(map) {
  let changed = false;
  for (const k of Object.keys(map || {})) {
    if (!k.startsWith('al:\u0000')) continue;
    const now = k.replace('\u0000', NO_ALBUM);
    if (!(now in map)) map[now] = map[k];
    delete map[k];
    changed = true;
  }
  return changed;
}

// overrides.albums[albumKey] = 'book' | 'music' — the user's "Move to Audiobooks / Music" choices.
export function buildLibrary(trackList, overrides = {}) {
  const tracks = new Map();
  for (const t of trackList) {
    t.primary = primaryArtist(t.artist) || primaryArtist(t.albumArtist) || 'Unknown Artist';
    t.owner = t.albumArtist && !isVarious(t.albumArtist) ? primaryArtist(t.albumArtist) : '';
    tracks.set(t.id, t);
  }

  // 1. Group songs into albums by album title, then split same-titled albums by owner
  //    (so Queen's "Greatest Hits" and ABBA's "Greatest Hits" stay apart).
  const byTitle = new Map();
  for (const t of trackList) {
    const k = norm(t.album) || NO_ALBUM + norm(t.primary);
    if (!byTitle.has(k)) byTitle.set(k, []);
    byTitle.get(k).push(t);
  }

  const albums = new Map();
  for (const [titleKey, list] of byTitle) {
    const hasTitle = !titleKey.startsWith(NO_ALBUM);
    const autoShow = hasTitle && list.some((t) => SHOW_TEXT.test(t.album) || SHOW_TEXT.test(t.albumArtist || '') || SHOW_GENRE.test(t.genre || ''));
    const showChoice = (overrides.shows || {})[titleKey]; // your "Mark as musical" choice wins
    const isShow = hasTitle && (showChoice !== undefined ? !!showChoice : autoShow);
    let groups;
    if (isShow) groups = [list];
    else {
      const sub = new Map();
      for (const t of list) {
        const o = norm(t.owner || (isVarious(t.albumArtist) ? 'various artists' : t.primary));
        if (!sub.has(o)) sub.set(o, []);
        sub.get(o).push(t);
      }
      groups = [...sub.entries()].map(([o, g]) => Object.assign(g, { ownerKey: o }));
    }

    for (const g of groups) {
      g.sort((a, b) => (a.discNo || 1) - (b.discNo || 1) || (a.trackNo || 999) - (b.trackNo || 999) || norm(a.title).localeCompare(norm(b.title)));
      const key = 'al:' + titleKey + '|' + (isShow ? 'show' : g.ownerKey);
      const override = (overrides.albums || {})[key];
      const isBook = override ? override === 'book' : looksLikeBook(g);
      const artistName = mostCommon(g.map((t) => t.owner))
        || (g.some((t) => isVarious(t.albumArtist)) || (isShow && !isBook) ? 'Various Artists' : mostCommon(g.map((t) => t.primary)));
      const album = {
        key,
        titleKey, autoShow,
        untitled: !hasTitle, // its songs have no album tag
        isBook,
        autoBook: looksLikeBook(g),
        title: hasTitle ? g[0].album : isBook ? g[0].title : 'Unknown Album',
        addedAt: Math.max(...g.map((t) => t.addedAt || 0)),
        artistName,
        year: mostCommon(g.map((t) => t.year)),
        genre: mostCommon(g.map((t) => t.genre)),
        artId: (g.find((t) => t.artId) || {}).artId || null,
        trackIds: g.map((t) => t.id),
        duration: g.reduce((s, t) => s + (t.duration || 0), 0),
        discs: new Set(g.map((t) => t.discNo || 1)).size,
        show: isShow && !isBook ? showName(g[0].album) : null,
        showKind: isShow && !isBook ? (g.some((t) => STAGE.test(`${t.album} ${t.albumArtist || ''} ${t.genre || ''}`)) ? 'Musical' : 'Soundtrack') : null,
      };
      albums.set(key, album);
      for (const t of g) {
        t.albumKey = key;
        t.isBook = isBook;
        t.art = t.artId || album.artId; // songs without their own art borrow the album's
      }
    }
  }

  // 2. Artists page entries: real artists plus one entry per show. Audiobooks stay out.
  const artists = new Map();
  const music = trackList.filter((t) => !t.isBook);
  for (const t of music) {
    const al = albums.get(t.albumKey);
    let key, name, kind = null;
    if (al.show) { key = 'show:' + norm(al.show); name = al.show; kind = al.showKind; }
    else { name = t.owner || t.primary; key = 'ar:' + norm(name); }
    key = mergedKey(key, overrides.artistMerge); // "Merge with another artist" choices
    t.artistKey = key;
    if (!artists.has(key)) artists.set(key, { key, names: [], trackIds: [], albumKeys: new Set(), kind });
    const a = artists.get(key);
    a.names.push(name);
    a.trackIds.push(t.id);
    a.albumKeys.add(t.albumKey);
  }
  for (const a of artists.values()) {
    a.autoName = mostCommon(a.names);
    a.name = (overrides.artistNames || {})[a.key] || a.autoName; // "Rename artist" choice
    delete a.names;
    a.albumKeys = [...a.albumKeys].sort((x, y) => {
      const A = albums.get(x), B = albums.get(y);
      return (A.year || '9999').localeCompare(B.year || '9999') || compareNames(A.title, B.title);
    });
    const albumOrder = new Map(a.albumKeys.map((k, i) => [k, i]));
    a.trackIds.sort((x, y) => {
      const A = tracks.get(x), B = tracks.get(y);
      return albumOrder.get(A.albumKey) - albumOrder.get(B.albumKey)
        || albums.get(A.albumKey).trackIds.indexOf(x) - albums.get(B.albumKey).trackIds.indexOf(y);
    });
    const withArt = a.albumKeys.map((k) => albums.get(k)).filter((al) => al.artId).sort((x, y) => y.trackIds.length - x.trackIds.length)[0];
    a.artId = withArt ? withArt.artId : null;
    a.duration = a.trackIds.reduce((s, id) => s + (tracks.get(id).duration || 0), 0);
  }

  const allAlbums = [...albums.values()];
  const artistList = [...artists.values()].sort((a, b) => compareNames(a.name, b.name));
  const albumList = allAlbums.filter((a) => !a.isBook).sort((a, b) => compareNames(a.title, b.title));
  const bookList = allAlbums.filter((a) => a.isBook).sort((a, b) => compareNames(a.title, b.title));
  const songList = [...music].sort((a, b) => compareNames(a.title, b.title)).map((t) => t.id);
  const showList = artistList.filter((a) => a.kind);
  const recentAlbums = allAlbums.filter((a) => !a.isBook).sort((a, b) => b.addedAt - a.addedAt).slice(0, 12);

  return {
    tracks, albums, artists, artistList, albumList, songList, showList, bookList, recentAlbums,
    totalDuration: music.reduce((s, t) => s + (t.duration || 0), 0),
    bookDuration: bookList.reduce((s, b) => s + b.duration, 0),
    totalBytes: trackList.reduce((s, t) => s + (t.size || 0), 0),
  };
}

// Follows "merge A into B" choices (and B into C…) to the artist everything ends up under.
export function mergedKey(key, merges) {
  if (!merges) return key;
  const seen = new Set([key]);
  while (merges[key] && !seen.has(merges[key])) { key = merges[key]; seen.add(key); }
  return key;
}

// Audiobook clues: a Speech/Audiobook genre, .m4b files, an album that is mostly 20-minute-plus
// tracks and runs 90+ minutes, or one that runs 3+ hours with tracks averaging 10+ minutes.
// (Long enough to rule out prog-rock epics and cast albums.)
const BOOK_GENRE = /(audio ?books?|h[oö]rbuch|speech|spoken ?word|narrat|literature|philosophy)/i;
function looksLikeBook(tracks) {
  if (tracks.some((t) => BOOK_GENRE.test(t.genre || '') || /\.m4b$/i.test(t.fileName || ''))) return true;
  const total = tracks.reduce((s, t) => s + (t.duration || 0), 0);
  const long = tracks.filter((t) => (t.duration || 0) >= 1200).length;
  if (total >= 5400 && long >= tracks.length / 2) return true;
  return total >= 10800 && total / tracks.length >= 600;
}

// Search matches the full original artist text, so "Bowie" still finds "Queen/David Bowie".
export function search(lib, query) {
  const q = norm(query);
  if (!q) return { artists: [], albums: [], songs: [], books: [] };
  const words = q.split(' ');
  const hit = (text) => { const n = norm(text); return words.every((w) => n.includes(w)); };
  const artists = lib.artistList.filter((a) => hit(a.name)).slice(0, 20);
  const albums = lib.albumList.filter((a) => hit(`${a.title} ${a.artistName}`)).slice(0, 30);
  const books = lib.bookList.filter((b) => hit(`${b.title} ${b.artistName}`)).slice(0, 20);
  const songs = [];
  for (const id of lib.songList) {
    const t = lib.tracks.get(id);
    if (hit(`${t.title} ${t.artist} ${t.album}`)) songs.push(id);
    if (songs.length >= 100) break;
  }
  return { artists, albums, songs, books };
}
