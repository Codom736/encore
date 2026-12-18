// stats.js — turns your play history into charts and Wrapped.
//
// Two kinds of saved history (see player.js):
//   • plays: one record per song you actually listened to (30 s or half the song)
//   • kv "listen:YYYY-MM-DD" / "listen-book:YYYY-MM-DD": milliseconds listened that day
// Old plays are matched to songs in the library when possible; if a song has since been
// deleted, its saved title/artist still count.

import * as db from './db.js';
import { primaryArtist, norm } from './library.js';
import { getBookSpots, dayKey } from './player.js';

const DAY = 86400000;
export const PERIODS = [
  { id: 'week', label: 'Week', long: 'Last 7 days' },
  { id: 'month', label: 'Month', long: 'Last 30 days' },
  { id: 'year', label: 'Year', long: `This year` },
  { id: 'all', label: 'All time', long: 'All time' },
];

export async function loadHistory() {
  const plays = await db.getAll('plays');
  const music = new Map(), books = new Map();
  for (const [k, v] of await db.entries('kv')) {
    if (typeof k !== 'string') continue;
    if (k.startsWith('listen:')) music.set(k.slice(7), v);
    else if (k.startsWith('listen-book:')) books.set(k.slice(12), v);
  }
  plays.sort((a, b) => a.ts - b.ts);
  return { plays, music, books };
}

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

export function periodRange(period, now = new Date()) {
  const today = startOfDay(now);
  if (period === 'week') return { from: today.getTime() - 6 * DAY, to: now.getTime() + 1 };
  if (period === 'month') return { from: today.getTime() - 29 * DAY, to: now.getTime() + 1 };
  if (period === 'year') return { from: new Date(now.getFullYear(), 0, 1).getTime(), to: now.getTime() + 1 };
  if (typeof period === 'number') return { from: new Date(period, 0, 1).getTime(), to: new Date(period + 1, 0, 1).getTime() }; // a calendar year
  return { from: 0, to: now.getTime() + 1 };
}

// Figures out which song, artist and album a saved play belongs to today.
function resolver(lib) {
  const bySrc = new Map();
  for (const t of lib.tracks.values()) bySrc.set(t.srcKey, t);
  return (p) => {
    const t = lib.tracks.get(p.trackId) || (p.src && bySrc.get(p.src)) || null;
    if (t) {
      const ar = lib.artists.get(t.artistKey);
      return {
        book: !!t.isBook, track: t,
        songKey: t.id, title: t.title, songSub: t.artist, art: t.art,
        artistKey: t.artistKey || 'x:' + norm(t.primary), artistName: ar ? ar.name : t.primary, artistArt: ar ? ar.artId : t.art, artistKind: ar ? ar.kind : null,
        albumKey: t.albumKey, albumTitle: (lib.albums.get(t.albumKey) || {}).title || t.album, albumArt: (lib.albums.get(t.albumKey) || {}).artId || t.art,
      };
    }
    const name = primaryArtist(p.artist) || 'Unknown Artist';
    return {
      book: !!p.book, track: null,
      songKey: 's:' + norm(p.title + '|' + p.artist), title: p.title, songSub: p.artist, art: null,
      artistKey: p.artistKey || 'x:' + norm(name), artistName: name, artistArt: null, artistKind: null,
      albumKey: 'x:' + norm(p.album + '|' + name), albumTitle: p.album || 'Unknown Album', albumArt: null,
    };
  };
}

function rank(items, keyOf, make) {
  const m = new Map();
  for (const it of items) {
    const k = keyOf(it);
    if (!k) continue;
    if (!m.has(k)) m.set(k, { ...make(it), plays: 0, last: 0 });
    const e = m.get(k);
    e.plays++;
    e.last = Math.max(e.last, it.ts);
  }
  return [...m.values()].sort((a, b) => b.plays - a.plays || b.last - a.last);
}

const sumDays = (map, from, to) => {
  let ms = 0;
  for (const [day, v] of map) { const t = new Date(day + 'T00:00:00').getTime(); if (t >= startOfDay(new Date(from)).getTime() && t < to) ms += v; }
  return ms;
};

// Streaks: days in a row with at least a minute of music.
function streaks(map, from = 0, to = Infinity, now = new Date()) {
  const days = [...map.entries()].filter(([, v]) => v >= 60000).map(([d]) => new Date(d + 'T00:00:00').getTime()).filter((t) => t >= from && t < to).sort((a, b) => a - b);
  let longest = 0, run = 0, prev = null;
  for (const t of days) {
    run = prev !== null && Math.round((t - prev) / DAY) === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = t;
  }
  const set = new Set(days);
  let cur = 0;
  let d = startOfDay(now).getTime();
  if (!set.has(d)) d -= DAY; // today not started yet doesn't break the streak
  while (set.has(d)) { cur++; d -= DAY; }
  return { current: cur, longest };
}

const TIMES = [
  { name: 'Morning', from: 5, to: 12, title: 'an early bird' },
  { name: 'Afternoon', from: 12, to: 17, title: 'an afternoon listener' },
  { name: 'Evening', from: 17, to: 22, title: 'an evening listener' },
  { name: 'Late night', from: 22, to: 29, title: 'a night owl' },
];
const timeOf = (h) => TIMES.find((t) => (h >= t.from && h < t.to) || (h + 24 >= t.from && h + 24 < t.to));

// Bars for the listening chart: days for a week or month, months for a year, months or years for all time.
function listeningBars(map, period, range, now = new Date()) {
  const bars = [];
  const minutes = (ms) => Math.round(ms / 60000);
  if (period === 'week' || period === 'month') {
    for (let t = range.from; t <= startOfDay(now).getTime(); t += DAY) {
      const d = new Date(t);
      bars.push({ label: d.toLocaleDateString(undefined, { weekday: period === 'week' ? 'short' : undefined, month: period === 'month' ? 'short' : undefined, day: period === 'month' ? 'numeric' : undefined }), short: period === 'week' ? d.toLocaleDateString(undefined, { weekday: 'narrow' }) : String(d.getDate()), value: minutes(map.get(dayKey(d)) || 0) });
    }
    return bars;
  }
  const byMonth = new Map();
  for (const [day, v] of map) byMonth.set(day.slice(0, 7), (byMonth.get(day.slice(0, 7)) || 0) + v);
  let y, m;
  const endY = typeof period === 'number' ? period : now.getFullYear();
  const endM = typeof period === 'number' && period < now.getFullYear() ? 11 : now.getMonth();
  if (period === 'all') {
    const first = [...map.keys()].sort()[0];
    if (!first) return [];
    [y, m] = first.split('-').map(Number); m--;
    const months = (endY - y) * 12 + (endM - m) + 1;
    if (months > 36) { // many years: one bar per year
      for (let yy = y; yy <= endY; yy++) {
        let v = 0;
        for (const [k, ms] of byMonth) if (k.startsWith(yy + '-')) v += ms;
        bars.push({ label: String(yy), short: "'" + String(yy).slice(2), value: minutes(v) });
      }
      return bars;
    }
  } else { y = endY; m = 0; }
  while (y < endY || (y === endY && m <= endM)) {
    const d = new Date(y, m, 1);
    const k = `${y}-${String(m + 1).padStart(2, '0')}`;
    bars.push({ label: d.toLocaleDateString(undefined, { month: 'long', year: period === 'all' ? 'numeric' : undefined }), short: d.toLocaleDateString(undefined, { month: 'narrow' }), value: minutes(byMonth.get(k) || 0) });
    m++; if (m > 11) { m = 0; y++; }
  }
  return bars;
}

export function computeStats(hist, lib, period, now = new Date()) {
  const range = periodRange(period, now);
  const resolve = resolver(lib);
  const inRange = hist.plays.filter((p) => p.ts >= range.from && p.ts < range.to).map((p) => ({ ts: p.ts, ...resolve(p) }));
  const music = inRange.filter((p) => !p.book);

  const topArtists = rank(music, (p) => p.artistKey, (p) => ({ key: p.artistKey, title: p.artistName, sub: p.artistKind || '', art: p.artistArt, round: !p.artistKind, link: lib.artists.has(p.artistKey) ? { view: 'artist', key: p.artistKey } : null }));
  const topSongs = rank(music, (p) => p.songKey, (p) => ({ key: p.songKey, title: p.title, sub: p.songSub, art: p.art, trackId: p.track ? p.track.id : null }));
  const topAlbums = rank(music, (p) => p.albumKey, (p) => ({ key: p.albumKey, title: p.albumTitle, sub: p.artistKind || p.artistName, art: p.albumArt, link: lib.albums.has(p.albumKey) ? { view: 'album', key: p.albumKey } : null }));

  const hours = new Array(24).fill(0);
  for (const p of music) hours[new Date(p.ts).getHours()]++;
  const timeCounts = TIMES.map((t) => ({ ...t, plays: hours.reduce((s, n, h) => s + (timeOf(h) === t ? n : 0), 0) }));
  const favorite = music.length ? timeCounts.slice().sort((a, b) => b.plays - a.plays)[0] : null;

  const listenMs = sumDays(hist.music, range.from, range.to);
  const bookMs = sumDays(hist.books, range.from, range.to);
  const st = streaks(hist.music, typeof period === 'number' ? range.from : 0, typeof period === 'number' ? range.to : Infinity, now);

  // Audiobooks
  const spots = getBookSpots();
  const finished = Object.entries(spots).filter(([, s]) => s.finished && s.at >= range.from && s.at < range.to).length;
  const current = Object.entries(spots).filter(([k, s]) => !s.finished && lib.albums.has(k)).sort((a, b) => b[1].at - a[1].at)[0];

  return {
    period, range, listenMs, bookMs,
    plays: music.length,
    artists: topArtists.length, songs: topSongs.length,
    topArtists, topSongs, topAlbums,
    bars: listeningBars(hist.music, period, range, now),
    hours, favorite, streak: st,
    books: { ms: bookMs, finished, current: current ? lib.albums.get(current[0]) : null },
  };
}

// About the library itself (doesn't depend on listening).
export function libraryStats(lib) {
  const music = lib.songList.map((id) => lib.tracks.get(id));
  const biggest = lib.artistList.slice().sort((a, b) => b.trackIds.length - a.trackIds.length).slice(0, 5)
    .map((a) => ({ key: a.key, title: a.name, sub: a.kind || '', art: a.artId, round: !a.kind, value: a.trackIds.length, link: { view: 'artist', key: a.key } }));
  const decades = new Map();
  for (const t of music) { const y = parseInt(t.year, 10); if (y > 1900 && y < 2100) { const d = Math.floor(y / 10) * 10; decades.set(d, (decades.get(d) || 0) + 1); } }
  const genres = new Map();
  for (const t of music) { const g = (t.genre || '').trim(); if (g) { const k = g.toLowerCase(); const e = genres.get(k) || { name: g, value: 0 }; e.value++; genres.set(k, e); } }
  return {
    songs: lib.songList.length, albums: lib.albumList.length,
    artists: lib.artistList.filter((a) => !a.kind).length, shows: lib.showList.length,
    books: lib.bookList.length, duration: lib.totalDuration, bytes: lib.totalBytes,
    biggest,
    decades: [...decades.entries()].sort((a, b) => a[0] - b[0]).map(([d, v]) => ({ label: `${d}s`, value: v })),
    genres: [...genres.values()].sort((a, b) => b.value - a.value).slice(0, 8).map((g) => ({ label: g.name, value: g.value })),
    taggedYears: [...decades.values()].reduce((s, v) => s + v, 0),
  };
}

// ---------- Wrapped ----------

export function wrappedYears(hist, now = new Date()) {
  const years = new Set([now.getFullYear()]);
  for (const p of hist.plays) years.add(new Date(p.ts).getFullYear());
  return [...years].sort((a, b) => b - a);
}

export function computeWrapped(hist, lib, year, now = new Date()) {
  const s = computeStats(hist, lib, year, now);
  const range = s.range;
  // Artists you'd never played before this year.
  const resolve = resolver(lib);
  const before = new Set(hist.plays.filter((p) => p.ts < range.from && !resolve(p).book).map((p) => resolve(p).artistKey));
  const newArtists = s.topArtists.filter((a) => !before.has(a.key)).length;
  // Busiest day.
  let busiest = null;
  for (const [day, ms] of hist.music) {
    const t = new Date(day + 'T00:00:00').getTime();
    if (t >= range.from && t < range.to && (!busiest || ms > busiest.ms)) busiest = { day, ms };
  }
  const topShow = s.topArtists.find((a) => a.sub === 'Musical' || a.sub === 'Soundtrack') || null;
  return {
    year, soFar: year === now.getFullYear(),
    minutes: Math.round(s.listenMs / 60000),
    plays: s.plays, artists: s.artists, songs: s.songs, newArtists,
    topArtists: s.topArtists.slice(0, 5), topSongs: s.topSongs.slice(0, 5), topAlbum: s.topAlbums[0] || null,
    favorite: s.favorite, busiest, longestStreak: s.streak.longest,
    topShow, bookHours: Math.round(s.bookMs / 360000) / 10, booksFinished: s.books.finished,
  };
}
