// app.js — Encore's screens: tabs, library pages, mini player, Now Playing, art zoom, import.

import * as db from './db.js';
import { buildLibrary, search, sortLetter, mergedKey, fixOldAlbumKeys } from './library.js';
import { importFiles, sourceKey, saveImageFile } from './importer.js';
import * as aw from './artwork.js';
import { Player, getBookSpots, setBookSpot, saveBookSpots, loadMode, setLoadMode } from './player.js';
import { icons } from './icons.js';
import * as pl from './playlists.js';
import { makeBackup, restoreBackup } from './backup.js';
import { PERIODS, loadHistory, computeStats, libraryStats, wrappedYears, computeWrapped } from './stats.js';
import * as ly from './lyrics.js';

const APP_VERSION = '1.7.1';

// ---------- state ----------

let lib = buildLibrary([]);
let overrides = { albums: {} };
const player = new Player(document.getElementById('audio'), () => lib);
const TABS = [
  { id: 'library', label: 'Library', root: 'home' },
  { id: 'search', label: 'Search', root: 'search' },
];
// The Library home list, like the iPhone Music app.
const SECTIONS = [
  { view: 'artists', label: 'Artists', icon: 'artists' },
  { view: 'albums', label: 'Albums', icon: 'albums' },
  { view: 'songs', label: 'Songs', icon: 'songs' },
  { view: 'playlists', label: 'Playlists', icon: 'playlist' },
  { view: 'musicals', label: 'Musicals & Soundtracks', icon: 'musicals' },
  { view: 'books', label: 'Audiobooks', icon: 'book' },
  { view: 'stats', label: 'Stats', icon: 'chart' },
];
const stacks = Object.fromEntries(TABS.map((t) => [t.id, [{ view: t.root }]]));
let tab = 'library';
let searchText = '';
let cleanup = []; // functions to run when a page is replaced (scroll listeners etc.)

const $ = (sel, root = document) => root.querySelector(sel);
const content = $('#content');

// ---------- helpers ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
function fmtLong(sec) {
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  if (h >= 48) return `${Math.round(sec / 3600).toLocaleString()} hours`;
  if (h) return `${h} hour${h === 1 ? '' : 's'}, ${m} minute${m === 1 ? '' : 's'}`;
  return `${m} minute${m === 1 ? '' : 's'}`;
}
function fmtBytes(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(1) + ' GB';
  if (n >= 1e6) return Math.round(n / 1e6) + ' MB';
  return Math.round(n / 1e3) + ' KB';
}
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

// ---------- album art ----------
// Thumbnails are loaded from storage the first time they scroll into view, then cached.

const thumbUrls = new Map();   // artId -> object URL (ready)
const thumbJobs = new Map();   // artId -> Promise
function loadThumb(artId) {
  if (thumbUrls.has(artId)) return Promise.resolve(thumbUrls.get(artId));
  if (!thumbJobs.has(artId)) {
    thumbJobs.set(artId, db.get('art', artId).then((rec) => {
      const url = rec ? URL.createObjectURL(rec.thumb) : '';
      thumbUrls.set(artId, url);
      return url;
    }).catch(() => ''));
  }
  return thumbJobs.get(artId);
}

function artTag(artId, cls = '') {
  if (!artId) return `<div class="art ${cls} placeholder">${icons.note}</div>`;
  const ready = thumbUrls.get(artId);
  return ready
    ? `<img class="art ${cls}" src="${ready}" alt="">`
    : `<img class="art ${cls} loading" data-art="${artId}" alt="">`;
}

let artObserver;
function hydrateArt(root) {
  if (!artObserver) {
    artObserver = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const img = e.target;
        artObserver.unobserve(img);
        loadThumb(img.dataset.art).then((url) => { if (url) { img.src = url; img.classList.remove('loading'); } });
      }
    }, { root: content, rootMargin: '400px 0px' });
  }
  root.querySelectorAll('img[data-art].loading').forEach((img) => artObserver.observe(img));
}

// ---------- navigation ----------

const page = () => stacks[tab][stacks[tab].length - 1];

function push(p) {
  page().scroll = content.scrollTop;
  stacks[tab].push(p);
  render();
  content.scrollTop = 0;
}

function back() {
  if (stacks[tab].length > 1) {
    stacks[tab].pop();
    render();
    content.scrollTop = page().scroll || 0;
  }
}

function switchTab(id) {
  if (id === tab) {
    if (stacks[tab].length > 1) { stacks[tab].length = 1; render(); }
    content.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  page().scroll = content.scrollTop;
  tab = id;
  render();
  content.scrollTop = page().scroll || 0;
  if (id === 'search') setTimeout(() => { const i = $('#searchInput'); if (i && !searchText) i.focus(); }, 50);
}

function render() {
  cleanup.forEach((fn) => fn());
  cleanup = [];
  const p = page();
  const stack = stacks[tab];
  const prevTitle = stack.length > 1 ? titleOf(stack[stack.length - 2]) : '';

  $('#topbar').innerHTML = `
    ${stack.length > 1 ? `<button class="nav-back" data-act="back">${icons.back}<span>${esc(prevTitle)}</span></button>` : '<span></span>'}
    <div class="nav-title">${stack.length > 1 ? esc(titleOf(p)) : ''}</div>
    ${p.view === 'settings' ? '<span></span>' : `<button class="icon-btn" data-act="settings" aria-label="Library and import">${icons.gear}</button>`}`;

  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));

  const views = {
    home: viewHome, artists: viewArtists, albums: viewAlbums, songs: viewSongs, musicals: viewMusicals, books: viewBooks,
    search: viewSearch, artist: viewArtist, album: viewAlbum, book: viewBook, settings: viewSettings,
    playlists: viewPlaylists, playlist: viewPlaylist, stats: viewStats, statlist: viewStatList,
  };
  if (!lib.tracks.size && p.view !== 'settings') content.innerHTML = viewEmpty();
  else views[p.view](p);
  hydrateArt(content);
}

function titleOf(p) {
  if (p.view === 'artist') { const a = lib.artists.get(p.key); return a ? a.name : ''; }
  if (p.view === 'album' || p.view === 'book') { const a = lib.albums.get(p.key); return a ? a.title : ''; }
  if (p.view === 'playlist') { const x = pl.getPlaylist(p.key); return x ? x.name : ''; }
  if (p.view === 'statlist') return STATLIST_TITLES[p.type] || 'Top';
  if (p.view === 'settings') return 'Settings';
  if (p.view === 'home') return 'Library';
  if (p.view === 'search') return 'Search';
  return (SECTIONS.find((s) => s.view === p.view) || {}).label || '';
}

// ---------- list building blocks ----------

const largeTitle = (text, extra = '') => `<h1 class="large-title">${esc(text)}${extra}</h1>`;

// Song rows: tap to play, press and hold (or tap •••) for the menu. Audiobook chapters get no menu.
function songRow(t, i, { showArt = true, number = null, sub = null, menu = !t.isBook } = {}) {
  const playing = player.current && player.current.id === t.id;
  const lead = number !== null
    ? `<span class="track-no">${playing ? '<span class="eq"><i></i><i></i><i></i></span>' : number || ''}</span>`
    : showArt ? artTag(t.art, 'sm') : '';
  return `<div class="row song${playing ? ' now' : ''}" data-act="play" data-i="${i}"${menu ? ` data-menu="song" data-key="${t.id}"` : ''}>
    ${lead}
    <div class="row-text"><div class="row-title">${esc(t.title)}</div><div class="row-sub">${esc(sub ?? t.artist)}</div></div>
    ${number !== null ? `<span class="row-time">${fmtTime(t.duration)}</span>` : ''}
    ${menu ? `<button class="more" data-act="menu" aria-label="More options">${icons.more}</button>` : ''}
  </div>`;
}

function artistRow(a) {
  const sub = a.kind ? a.kind : plural(a.trackIds.length, 'song');
  return `<div class="row artist" data-act="artist" data-key="${esc(a.key)}" data-menu="artist">
    ${artTag(a.artId, 'sm round')}
    <div class="row-text"><div class="row-title">${esc(a.name)}</div><div class="row-sub">${a.kind ? `<span class="badge">${esc(sub)}</span>` : esc(sub)}</div></div>
    <span class="chev">${icons.back}</span>
  </div>`;
}

function albumCard(al, sub) {
  return `<div class="card" data-act="album" data-key="${esc(al.key)}"${al.isBook ? '' : ' data-menu="album"'}>
    ${artTag(al.artId, 'card-art')}
    <div class="card-title">${esc(al.title)}</div>
    <div class="card-sub">${esc(sub ?? (al.show ? al.showKind : al.isBook ? `Audiobook · ${al.artistName}` : al.artistName))}</div>
  </div>`;
}

const playButtons = () => `<div class="play-buttons">
  <button class="pill" data-act="play-all">${icons.play}<span>Play</span></button>
  <button class="pill" data-act="shuffle-all">${icons.shuffle}<span>Shuffle</span></button>
</div>`;

// A list that only draws the rows on screen, so 5,000+ songs scroll smoothly.
const ROW_H = 60;
const HEAD_H = 28;
// With `letters`, each letter gets a small heading, and the current letter stays
// pinned at the top while you scroll through it (the next one pushes it away).
function virtualList(holder, items, renderRow, letters) {
  const n = items.length;
  const rowY = new Float64Array(n);
  const heads = []; // { letter, y, index }
  let y = 0, prev = null;
  for (let i = 0; i < n; i++) {
    if (letters) {
      const L = letters(items[i]);
      if (L !== prev) { heads.push({ letter: L, y, index: i }); y += HEAD_H; prev = L; }
    }
    rowY[i] = y; y += ROW_H;
  }
  holder.style.height = y + 'px';

  // the pinned letter sits just above the list and sticks to the top of the screen
  let pin = null;
  if (heads.length) {
    pin = document.createElement('div');
    pin.className = 'letter-pin';
    pin.innerHTML = '<span></span>';
    holder.before(pin);
  }
  const rowAt = (pos) => { // last row whose top is at or above pos
    let lo = 0, hi = n - 1, ans = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (rowY[mid] <= pos) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans;
  };
  let pinLetter = null, pinShift = null;
  const updatePin = (top) => {
    let h = 0;
    while (h + 1 < heads.length && heads[h + 1].y <= top) h++;
    const next = heads[h + 1];
    const shift = next ? Math.min(0, next.y - top - HEAD_H) : 0;
    if (heads[h].letter !== pinLetter) { pinLetter = heads[h].letter; pin.firstChild.textContent = pinLetter; }
    if (shift !== pinShift) { pinShift = shift; pin.style.transform = shift ? `translateY(${shift}px)` : ''; }
  };

  let first = -1, last = -1;
  const draw = () => {
    const top = content.scrollTop - holder.offsetTop;
    if (pin) updatePin(Math.max(0, top));
    if (!n) return;
    const f = Math.max(0, rowAt(top) - 8);
    const l = Math.min(n, rowAt(top + content.clientHeight) + 9);
    if (f === first && l === last) return;
    first = f; last = l;
    let html = '';
    for (const hd of heads) {
      if (hd.index >= f && hd.index < l) html += `<div class="letter-head" style="transform:translateY(${hd.y}px)">${hd.letter}</div>`;
    }
    for (let i = f; i < l; i++) html += `<div class="vrow" style="transform:translateY(${rowY[i]}px)">${renderRow(items[i], i)}</div>`;
    holder.innerHTML = html;
    hydrateArt(holder);
  };
  const redraw = () => { first = last = -1; pinLetter = pinShift = null; draw(); };
  content.addEventListener('scroll', draw, { passive: true });
  window.addEventListener('resize', redraw);
  cleanup.push(() => { content.removeEventListener('scroll', draw); window.removeEventListener('resize', redraw); });
  draw();
  if (letters) alphabetScrubber(n, heads.map((hd) => [hd.letter, holder.offsetTop + hd.y]));
  return redraw;
}

// The Albums grid, split into letter sections. The headings are CSS-sticky,
// so the current letter stays pinned at the top until the next one pushes it off.
function letterSections(items, letterOf, renderItem) {
  let html = '', open = null;
  for (const it of items) {
    const L = letterOf(it);
    if (L !== open) {
      if (open !== null) html += '</div></section>';
      html += `<section class="letter-sec" data-letter="${L}"><div class="letter-pin static"><span>${L}</span></div><div class="grid">`;
      open = L;
    }
    html += renderItem(it);
  }
  if (open !== null) html += '</div></section>';
  return html;
}

// The A–Z strip on the right edge, like the iPhone Music app.
// `stops` is a list of [letter, scroll position of that letter's heading].
function alphabetScrubber(count, stops) {
  const firstIndex = new Map(stops);
  if (count < 30) return;
  const all = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'.split('');
  const bar = document.createElement('div');
  bar.className = 'scrubber';
  bar.innerHTML = all.map((L) => `<span class="${firstIndex.has(L) ? '' : 'dim'}">${L}</span>`).join('');
  document.body.appendChild(bar);
  cleanup.push(() => bar.remove());
  const jump = (clientY) => {
    const r = bar.getBoundingClientRect();
    const i = Math.max(0, Math.min(all.length - 1, Math.floor(((clientY - r.top) / r.height) * all.length)));
    // nearest letter at or after the touched one that has items
    for (let k = i; k < all.length; k++) {
      if (firstIndex.has(all[k])) { content.scrollTop = firstIndex.get(all[k]); return; }
    }
  };
  bar.addEventListener('pointerdown', (e) => { bar.setPointerCapture(e.pointerId); bar.classList.add('active'); jump(e.clientY); e.preventDefault(); });
  bar.addEventListener('pointermove', (e) => { if (bar.hasPointerCapture(e.pointerId)) jump(e.clientY); });
  const end = () => bar.classList.remove('active');
  bar.addEventListener('pointerup', end);
  bar.addEventListener('pointercancel', end);
}

// ---------- views ----------

function viewEmpty() {
  return `<div class="empty">
    <div class="empty-icon">${icons.note}</div>
    <h2>Welcome to Encore</h2>
    <p>Your music lives on your phone, so Encore works with no signal and in airplane mode.</p>
    <p>To start, import the songs from your foobar2000 folder. In the file picker, go to <b>On My iPhone → foobar2000</b> (or wherever your music is) and select everything.</p>
    <button class="big-btn" data-act="settings">${icons.plus}<span>Import music</span></button>
  </div>`;
}

function viewHome() {
  const counts = {
    artists: lib.artistList.filter((a) => !a.kind).length, albums: lib.albumList.length,
    songs: lib.songList.length, musicals: lib.showList.length, books: lib.bookList.length,
    playlists: pl.allPlaylists().length,
  };
  content.innerHTML = largeTitle('Library')
    + `<div class="menu">${SECTIONS.map((s) => `<div class="row menu-row" data-act="open" data-view="${s.view}">
        <span class="menu-icon">${icons[s.icon]}</span>
        <div class="row-text"><div class="row-title">${s.label}</div></div>
        <span class="menu-count">${counts[s.view] === undefined ? '' : counts[s.view].toLocaleString()}</span>
        <span class="chev">${icons.back}</span>
      </div>`).join('')}</div>`
    + (lib.recentAlbums.length ? `<h2 class="section">Recently Added</h2><div class="grid">${lib.recentAlbums.map((al) => albumCard(al)).join('')}</div>` : '');
}

// ---------- playlists ----------

const playlistTracks = (p) => p.trackIds.filter((id) => lib.tracks.has(id));
const playlistArt = (p) => { const id = playlistTracks(p).find((t) => lib.tracks.get(t).art); return id ? lib.tracks.get(id).art : null; };

function viewPlaylists() {
  const lists = pl.allPlaylists().slice().sort((a, b) => a.name.localeCompare(b.name));
  content.innerHTML = largeTitle('Playlists')
    + `<div class="row new-pl" data-act="new-playlist"><span class="art sm placeholder accent">${icons.plus}</span><div class="row-text"><div class="row-title accent-text">New Playlist…</div></div></div>`
    + lists.map((p) => {
      const n = playlistTracks(p).length;
      return `<div class="row" data-act="playlist" data-key="${p.id}" data-menu="playlist">
        ${artTag(playlistArt(p), 'sm')}
        <div class="row-text"><div class="row-title">${esc(p.name)}</div><div class="row-sub">${plural(n, 'song')}</div></div>
        <span class="chev">${icons.back}</span>
      </div>`;
    }).join('')
    + (lists.length ? '' : '<p class="hint pad">Make a playlist here, or press and hold any song, album or artist and choose <b>Add to a Playlist</b>.</p>');
}

function viewPlaylist(p) {
  const list = pl.getPlaylist(p.key);
  if (!list) { back(); return; }
  const ids = playlistTracks(list);
  p.list = ids;
  const dur = ids.reduce((s, id) => s + (lib.tracks.get(id).duration || 0), 0);
  const editing = !!p.editing;
  const rows = editing
    ? `<div class="qlist" id="plEdit">${ids.map((id, i) => queueRow(lib.tracks.get(id), i, 'pl')).join('')}</div>`
    : ids.map((id, i) => songRow(lib.tracks.get(id), i)).join('');
  content.innerHTML = `
    <div class="album-head">
      ${artTag(playlistArt(list), 'hero-sq')}
      <h1 class="album-title">${esc(list.name)}</h1>
      <div class="hint">${plural(ids.length, 'song')}${ids.length ? ` · ${fmtLong(dur)}` : ''}</div>
    </div>
    ${ids.length && !editing ? playButtons() : ''}
    <div class="pl-tools">
      <button class="link-btn" data-act="pl-edit">${editing ? 'Done' : 'Edit'}</button>
    </div>
    ${ids.length ? `<div class="tracks">${rows}</div>` : '<p class="hint pad center">This playlist is empty. Press and hold any song, album or artist and choose <b>Add to a Playlist</b>.</p>'}
    ${editing ? `<div class="move-box">
      <button class="link-btn" data-act="pl-rename">Rename Playlist</button>
      <button class="link-btn danger-text" data-act="pl-delete">Delete Playlist</button>
    </div>` : ''}`;
  if (editing) {
    const box = $('#plEdit');
    enableReorder(box, (from, to) => pl.movePlaylistTrack(list.id, list.trackIds.indexOf(ids[from]), list.trackIds.indexOf(ids[to])).then(render));
    enableSwipeRemove(box, (i) => pl.removeFromPlaylist(list.id, list.trackIds.indexOf(ids[i])).then(render));
  }
}

async function newPlaylist(thenAdd = null) {
  const name = prompt('Name your new playlist:', 'New Playlist');
  if (name === null) return null;
  const p = await pl.createPlaylist(name);
  if (thenAdd) {
    await pl.addToPlaylist(p.id, thenAdd);
    toast(`Added ${plural(thenAdd.length, 'song')} to "${p.name}".`);
  }
  if (page().view === 'playlists' || page().view === 'home') render();
  return p;
}

// The "Add to a Playlist" picker.
function pickPlaylist(ids) {
  const lists = pl.allPlaylists().slice().sort((a, b) => b.updatedAt - a.updatedAt);
  openSheet(`
    <div class="sheet-title">Add ${plural(ids.length, 'song')} to…</div>
    <div class="sheet-group">
      <button class="sheet-item" data-pick="new">${icons.plus}<span>New Playlist…</span></button>
      ${lists.map((p) => `<button class="sheet-item" data-pick="${p.id}">${icons.playlist}<span>${esc(p.name)}</span><small>${playlistTracks(p).length}</small></button>`).join('')}
    </div>
    <div class="sheet-group"><button class="sheet-item cancel" data-pick="cancel">Cancel</button></div>`, async (pick) => {
    if (pick === 'cancel') return;
    if (pick === 'new') { await newPlaylist(ids); return; }
    const { added, skipped } = await pl.addToPlaylist(pick, ids);
    const name = pl.getPlaylist(pick).name;
    toast(added ? `Added ${plural(added, 'song')} to "${name}".${skipped ? ` ${skipped} already there.` : ''}` : `Already in "${name}".`);
    if (page().view === 'playlist' || page().view === 'playlists') render();
  });
}

// ---------- stats ----------

const STATLIST_TITLES = { artists: 'Top Artists', songs: 'Top Songs', albums: 'Top Albums' };

function fmtListen(ms) {
  const min = Math.round(ms / 60000);
  if (min < 120) return `${min.toLocaleString()} min`;
  const h = ms / 3600000;
  return `${h >= 100 ? Math.round(h).toLocaleString() : h.toFixed(1)} hours`;
}

// One ranked row. Artists/albums open their page; songs play (and have the hold menu).
function rankRow(item, i, metric, listIndex = -1) {
  let attrs = '';
  if (item.link && item.link.view === 'artist') attrs = `data-act="artist" data-key="${esc(item.link.key)}" data-menu="artist"`;
  else if (item.link && item.link.view === 'album') attrs = `data-act="album" data-key="${esc(item.link.key)}" data-menu="album"`;
  else if (item.trackId && listIndex >= 0) attrs = `data-act="play" data-i="${listIndex}" data-menu="song" data-key="${item.trackId}"`;
  return `<div class="row rank-row" ${attrs}>
    <span class="rank">${i + 1}</span>
    ${artTag(item.art, item.round ? 'sm round' : 'sm')}
    <div class="row-text"><div class="row-title">${esc(item.title)}</div>${item.sub ? `<div class="row-sub">${esc(item.sub)}</div>` : ''}</div>
    <span class="row-time">${metric}</span>
  </div>`;
}
const playsText = (n) => plural(n, 'play');

// Column chart: one series, so one color and no legend. The tallest column is labeled;
// tap (or hover) any column for its exact value.
function columnChart(bars, unit, { every = 1 } = {}) {
  if (!bars.length) return '';
  const max = Math.max(...bars.map((b) => b.value));
  const top = Math.max(1, max);
  const maxIdx = max > 0 ? bars.findIndex((b) => b.value === max) : -1;
  const n = bars.length;
  return `<div class="chart" role="img" aria-label="${esc(bars.map((b) => `${b.label}: ${b.value} ${unit}`).join(', '))}">
    <div class="chart-plot" style="--cols:${n}">
      ${bars.map((b, i) => `<div class="col${i > n * 0.75 ? ' right' : i < n * 0.25 ? ' left' : ''}" style="--h:${(b.value / top) * 100}%" data-tip="${esc(b.label)} · ${b.value.toLocaleString()} ${unit}"><i style="height:var(--h)"></i>${i === maxIdx ? `<em>${b.value.toLocaleString()} ${unit}</em>` : ''}</div>`).join('')}
    </div>
    <div class="chart-x" style="--cols:${n}">${bars.map((b, i) => `<span>${i % every === 0 || i === n - 1 ? esc(b.short) : ''}</span>`).join('')}</div>
  </div>`;
}

// Horizontal bars with the number at the end (decades, genres).
function barList(items, unit) {
  if (!items.length) return '';
  const max = Math.max(1, ...items.map((x) => x.value));
  return `<div class="hbars">${items.map((x) => `<div class="hbar" data-tip="${esc(x.label)} · ${x.value.toLocaleString()} ${unit}">
      <span class="hbar-label">${esc(x.label)}</span>
      <span class="hbar-track"><i style="width:${Math.max(2, (x.value / max) * 100)}%"></i></span>
      <span class="hbar-value">${x.value.toLocaleString()}</span>
    </div>`).join('')}</div>`;
}

const statTile = (label, value, note = '') => `<div class="tile"><span>${esc(label)}</span><b>${value}</b>${note ? `<small>${esc(note)}</small>` : ''}</div>`;

function viewStats(p) {
  p.period ||= 'month';
  if (p.restore == null) content.innerHTML = largeTitle('Stats') + '<p class="hint pad">Adding up your listening…</p>';
  loadHistory().then((hist) => {
    if (page() !== p) return;
    renderStats(p, hist);
    hydrateArt(content);
    if (p.restore != null) { content.scrollTop = p.restore; p.restore = null; }
  });
}

function renderStats(p, hist) {
  const s = computeStats(hist, lib, p.period);
  const L = libraryStats(lib);
  const per = PERIODS.find((x) => x.id === p.period);
  const year = new Date().getFullYear();
  const songIds = s.topSongs.slice(0, 5).map((x) => x.trackId).filter(Boolean);
  p.list = songIds;
  const top = (type, items, metric) => {
    if (!items.length) return '';
    return `<div class="section-head"><h2 class="section">${STATLIST_TITLES[type]}</h2>${items.length > 5 ? `<button class="link-btn" data-act="see-all" data-type="${type}">See all</button>` : ''}</div>
      ${items.slice(0, 5).map((x, i) => rankRow(x, i, metric(x), type === 'songs' && x.trackId ? songIds.indexOf(x.trackId) : -1)).join('')}`;
  };
  const yearWrapped = computeWrapped(hist, lib, year);
  const pastYears = wrappedYears(hist).filter((y) => y !== year);
  const daily = p.period === 'week' || p.period === 'month';

  content.innerHTML = `
    ${largeTitle('Stats')}
    <div class="seg" role="tablist">${PERIODS.map((x) => `<button class="${x.id === p.period ? 'on' : ''}" data-act="stat-period" data-period="${x.id}" role="tab" aria-selected="${x.id === p.period}">${x.label}</button>`).join('')}</div>

    <button class="wrapped-card" data-act="wrapped" data-year="${year}">
      <span class="wc-kicker">Encore Wrapped</span>
      <span class="wc-title">Your ${year} so far</span>
      <span class="wc-sub">${yearWrapped.minutes.toLocaleString()} minutes · ${plural(yearWrapped.artists, 'artist')} · tap to play</span>
    </button>

    <div class="hero">
      <div class="hero-label">Listening time · ${esc(per.long)}</div>
      <div class="hero-value">${fmtListen(s.listenMs)}</div>
    </div>
    <div class="tiles">
      ${statTile('Plays', s.plays.toLocaleString())}
      ${statTile('Artists', s.artists.toLocaleString())}
      ${statTile('Songs', s.songs.toLocaleString())}
      ${statTile('Streak', `${s.streak.current} ${s.streak.current === 1 ? 'day' : 'days'}`, `Best: ${s.streak.longest}`)}
    </div>
    ${s.plays ? '' : '<p class="hint pad">No listening yet in this period. Play some music and check back. A song counts once you\'ve heard 30 seconds of it (or half, for short ones).</p>'}

    ${top('artists', s.topArtists, (x) => playsText(x.plays))}
    ${top('songs', s.topSongs, (x) => playsText(x.plays))}
    ${top('albums', s.topAlbums, (x) => playsText(x.plays))}

    <h2 class="section">Listening</h2>
    <p class="hint pad">Minutes of music per ${daily ? 'day' : s.bars.length && /^\d{4}$/.test(s.bars[0].label) ? 'year' : 'month'}. Tap a bar for the exact number.</p>
    ${columnChart(s.bars, 'min', { every: p.period === 'month' ? 5 : 1 })}

    ${s.favorite ? `<h2 class="section">Time of day</h2>
      <p class="hint pad">You listen most in the <b>${s.favorite.name.toLowerCase()}</b>. Plays by hour:</p>
      ${columnChart(s.hours.map((v, h) => ({ label: hourName(h), short: h % 6 === 0 ? hourName(h) : '', value: v })), 'plays')}` : ''}

    ${lib.bookList.length || s.books.ms ? `<h2 class="section">Audiobooks</h2>
      <div class="tiles">
        ${statTile('Listened', fmtListen(s.books.ms))}
        ${statTile('Finished', s.books.finished.toLocaleString(), s.books.finished === 1 ? 'book' : 'books')}
      </div>
      ${s.books.current ? `<div class="row" data-act="book" data-key="${esc(s.books.current.key)}">${artTag(s.books.current.artId, 'sm')}<div class="row-text"><div class="row-title">${esc(s.books.current.title)}</div><div class="row-sub">Currently listening · ${esc(s.books.current.artistName)}</div></div><span class="chev">${icons.back}</span></div>` : ''}` : ''}

    <h2 class="section">Your library</h2>
    <div class="tiles">
      ${statTile('Songs', L.songs.toLocaleString())}
      ${statTile('Albums', L.albums.toLocaleString())}
      ${statTile('Artists', L.artists.toLocaleString())}
      ${statTile('Music', fmtListen(L.duration * 1000))}
    </div>
    ${L.biggest.length ? `<h3 class="subhead">Biggest artists</h3>${L.biggest.map((x, i) => rankRow(x, i, plural(x.value, 'song'))).join('')}` : ''}
    ${L.decades.length ? `<h3 class="subhead">Decades</h3><p class="hint pad">Songs by release year${L.taggedYears < L.songs ? ` (${L.taggedYears.toLocaleString()} of ${L.songs.toLocaleString()} songs have a year)` : ''}.</p>${barList(L.decades, 'songs')}` : ''}
    ${L.genres.length ? `<h3 class="subhead">Top genres</h3>${barList(L.genres, 'songs')}` : ''}

    ${pastYears.length ? `<h2 class="section">Past Wrapped</h2>${pastYears.map((y) => `<div class="row" data-act="wrapped" data-year="${y}"><span class="menu-icon">${icons.chart}</span><div class="row-text"><div class="row-title">Your ${y} Wrapped</div></div><span class="chev">${icons.back}</span></div>`).join('')}` : ''}
    <p class="hint center pad">Stats count from the day you started using Encore.</p>`;
}

const hourName = (h) => (h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`);

function viewStatList(p) {
  content.innerHTML = '<p class="hint pad">Loading…</p>';
  loadHistory().then((hist) => {
    if (page() !== p) return;
    const s = computeStats(hist, lib, p.period);
    const items = { artists: s.topArtists, songs: s.topSongs, albums: s.topAlbums }[p.type] || [];
    const songIds = p.type === 'songs' ? items.map((x) => x.trackId).filter(Boolean) : [];
    p.list = songIds;
    const per = PERIODS.find((x) => x.id === p.period);
    content.innerHTML = largeTitle(STATLIST_TITLES[p.type]) + `<p class="hint pad">${esc(per.long)} · ${plural(items.length, p.type.slice(0, -1))}</p><div class="vlist" id="vl"></div>`;
    virtualList($('#vl'), items, (x, i) => rankRow(x, i, playsText(x.plays), x.trackId ? songIds.indexOf(x.trackId) : -1));
  });
}

// Tap or hover a chart bar to see its value.
const chartTip = document.createElement('div');
chartTip.className = 'chart-tip';
document.body.appendChild(chartTip);
function showChartTip(el) {
  const r = el.getBoundingClientRect();
  chartTip.textContent = el.dataset.tip;
  chartTip.classList.add('show');
  const w = chartTip.offsetWidth;
  chartTip.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
  chartTip.style.top = Math.max(8, r.top - chartTip.offsetHeight - 8) + 'px';
  el.closest('.chart, .hbars')?.querySelectorAll('.on').forEach((x) => x.classList.remove('on'));
  el.classList.add('on');
}
function hideChartTip() {
  chartTip.classList.remove('show');
  content.querySelectorAll('.col.on, .hbar.on').forEach((x) => x.classList.remove('on'));
}
content.addEventListener('pointerover', (e) => { const el = e.target.closest('[data-tip]'); if (el && e.pointerType === 'mouse') showChartTip(el); });
content.addEventListener('pointerout', (e) => { if (e.pointerType === 'mouse' && e.target.closest('[data-tip]')) hideChartTip(); });
content.addEventListener('click', (e) => { const el = e.target.closest('[data-tip]'); if (el) showChartTip(el); else hideChartTip(); });
content.addEventListener('scroll', hideChartTip, { passive: true });

// ---------- Wrapped: a swipe-through year in review ----------

const wrappedEl = document.createElement('section');
wrappedEl.id = 'wrapped';
wrappedEl.setAttribute('aria-label', 'Wrapped');
document.body.appendChild(wrappedEl);
let wrappedCards = [];
let wrappedAt = 0;

async function openWrapped(year) {
  const hist = await loadHistory();
  const w = computeWrapped(hist, lib, year);
  wrappedCards = wrappedDeck(w);
  wrappedAt = 0;
  wrappedEl.classList.add('open');
  showWrappedCard();
}
function closeWrapped() { wrappedEl.classList.remove('open'); wrappedEl.innerHTML = ''; }

function showWrappedCard() {
  const c = wrappedCards[wrappedAt];
  wrappedEl.innerHTML = `
    <div class="wr-card wr-${c.theme}">
      <div class="wr-progress">${wrappedCards.map((_, i) => `<i class="${i < wrappedAt ? 'done' : i === wrappedAt ? 'now' : ''}"></i>`).join('')}</div>
      <button class="wr-close" data-wr="close" aria-label="Close">${icons.close}</button>
      <div class="wr-body">${c.html}</div>
      <div class="wr-hint">${wrappedAt < wrappedCards.length - 1 ? 'Tap to continue' : 'Tap to close'}</div>
    </div>`;
  hydrateArtIn(wrappedEl);
}

wrappedEl.addEventListener('click', (e) => {
  if (e.target.closest('[data-wr="close"]')) { closeWrapped(); return; }
  const back = e.clientX < innerWidth * 0.3;
  if (back) { if (wrappedAt > 0) { wrappedAt--; showWrappedCard(); } return; }
  if (wrappedAt < wrappedCards.length - 1) { wrappedAt++; showWrappedCard(); } else closeWrapped();
});

function wrappedDeck(w) {
  const yr = w.soFar ? `${w.year} so far` : String(w.year);
  const cards = [];
  const add = (theme, html) => cards.push({ theme, html });
  const list = (items, metric) => `<ol class="wr-list">${items.map((x, i) => `<li><span class="wr-rank">${i + 1}</span>${artTag(x.art, x.round ? 'sm round' : 'sm')}<span class="wr-name"><b>${esc(x.title)}</b>${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</span><span class="wr-num">${metric(x)}</span></li>`).join('')}</ol>`;

  add('a', `<p class="wr-kicker">Encore Wrapped</p><h1 class="wr-big">Your ${esc(yr)}</h1><p class="wr-text">A look back at what you listened to.</p>`);
  if (!w.plays) {
    add('b', `<h2 class="wr-mid">Not much to show yet</h2><p class="wr-text">Play some music in Encore and your ${esc(String(w.year))} Wrapped will fill in as you go.</p>`);
    return cards;
  }
  const days = w.minutes / 1440;
  add('b', `<p class="wr-kicker">You listened for</p><h1 class="wr-huge">${w.minutes.toLocaleString()}</h1><p class="wr-text">minutes of music${days >= 1 ? `. That's ${days >= 10 ? Math.round(days) : days.toFixed(1)} whole days.` : '.'}</p>`);
  const ta = w.topArtists[0];
  if (ta) add('c', `<p class="wr-kicker">Your top ${ta.sub === 'Musical' || ta.sub === 'Soundtrack' ? 'show' : 'artist'}</p>${artTag(ta.art, ta.round ? 'wr-art round' : 'wr-art')}<h1 class="wr-mid">${esc(ta.title)}</h1><p class="wr-text">${playsText(ta.plays)}</p>`);
  if (w.topArtists.length > 1) add('d', `<p class="wr-kicker">Your top artists</p>${list(w.topArtists, (x) => x.plays.toLocaleString())}`);
  const ts = w.topSongs[0];
  if (ts) add('a', `<p class="wr-kicker">Your top song</p>${artTag(ts.art, 'wr-art')}<h1 class="wr-mid">${esc(ts.title)}</h1><p class="wr-text">${esc(ts.sub)} · ${playsText(ts.plays)}</p>`);
  if (w.topSongs.length > 1) add('b', `<p class="wr-kicker">Your top songs</p>${list(w.topSongs, (x) => x.plays.toLocaleString())}`);
  if (w.topAlbum) add('c', `<p class="wr-kicker">Your top album</p>${artTag(w.topAlbum.art, 'wr-art')}<h1 class="wr-mid">${esc(w.topAlbum.title)}</h1><p class="wr-text">${esc(w.topAlbum.sub)} · ${playsText(w.topAlbum.plays)}</p>`);
  add('d', `<p class="wr-kicker">You played</p><h1 class="wr-huge">${w.artists.toLocaleString()}</h1><p class="wr-text">different artists and ${plural(w.songs, 'different song')}${w.newArtists ? `. <b>${w.newArtists.toLocaleString()}</b> of those artists were new to you this year.` : '.'}</p>`);
  if (w.favorite) {
    const busy = w.busiest ? new Date(w.busiest.day + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) : '';
    add('a', `<p class="wr-kicker">You're ${esc(w.favorite.title)}</p><h1 class="wr-mid">${esc(w.favorite.name)}</h1><p class="wr-text">is when you listened most.${busy ? ` Your biggest day was <b>${esc(busy)}</b>, with ${Math.round(w.busiest.ms / 60000).toLocaleString()} minutes.` : ''}</p>`);
  }
  if (w.longestStreak > 1) add('b', `<p class="wr-kicker">Your longest streak</p><h1 class="wr-huge">${w.longestStreak}</h1><p class="wr-text">days in a row with music.</p>`);
  if (w.topShow && w.topShow !== ta) add('c', `<p class="wr-kicker">Your top ${w.topShow.sub === 'Soundtrack' ? 'soundtrack' : 'musical'}</p>${artTag(w.topShow.art, 'wr-art')}<h1 class="wr-mid">${esc(w.topShow.title)}</h1><p class="wr-text">${playsText(w.topShow.plays)}</p>`);
  if (w.bookHours || w.booksFinished) add('d', `<p class="wr-kicker">Audiobooks</p><h1 class="wr-huge">${w.bookHours}</h1><p class="wr-text">hours of listening${w.booksFinished ? ` and ${plural(w.booksFinished, 'book')} finished` : ''}.</p>`);
  add('a', `<p class="wr-kicker">Your ${esc(yr)}</p>
    <div class="wr-summary">
      <div><small>Minutes</small><b>${w.minutes.toLocaleString()}</b></div>
      <div><small>Top artist</small><b>${esc(ta ? ta.title : '—')}</b></div>
      <div><small>Top song</small><b>${esc(ts ? ts.title : '—')}</b></div>
      <div><small>Artists</small><b>${w.artists.toLocaleString()}</b></div>
    </div>
    <p class="wr-text">${w.soFar ? 'Check back as the year goes on.' : 'Thanks for listening.'}</p>`);
  return cards;
}

// ---------- audiobooks ----------

function bookProgress(b) {
  const spot = getBookSpots()[b.key];
  const none = { state: 'new', done: 0, idx: 0, time: 0 };
  if (!spot) return none;
  if (spot.finished) return { state: 'finished', done: b.duration, idx: 0, time: 0 };
  const idx = b.trackIds.indexOf(spot.trackId);
  if (idx < 0) return none;
  let done = spot.time;
  for (let i = 0; i < idx; i++) done += lib.tracks.get(b.trackIds[i]).duration || 0;
  return { state: 'progress', done, idx, time: spot.time };
}

function bookStatus(b, pr) {
  if (pr.state === 'new') return 'Not started';
  if (pr.state === 'finished') return 'Finished';
  const pct = b.duration ? Math.min(99, Math.floor((pr.done / b.duration) * 100)) : 0;
  return `${pct}% · ${fmtLong(Math.max(0, b.duration - pr.done))} left`;
}

const progressBar = (b, pr) => `<div class="mini-bar"><i style="width:${b.duration ? Math.min(100, (pr.done / b.duration) * 100) : 0}%"></i></div>`;

function viewBooks() {
  content.innerHTML = largeTitle('Audiobooks') + (lib.bookList.length
    ? lib.bookList.map((b) => {
      const pr = bookProgress(b);
      return `<div class="row book-row" data-act="book" data-key="${esc(b.key)}">
        ${artTag(b.artId, 'book-art')}
        <div class="row-text">
          <div class="row-title">${esc(b.title)}</div>
          <div class="row-sub">${esc(b.artistName)}</div>
          <div class="row-sub small">${esc(bookStatus(b, pr))}</div>
          ${pr.state === 'progress' ? progressBar(b, pr) : ''}
        </div>
        <span class="chev">${icons.back}</span>
      </div>`;
    }).join('')
    : `<p class="hint pad">No audiobooks yet. Encore recognizes books by an Audiobook or Speech genre tag, by .m4b files, or by albums made of very long tracks. For anything it misses, open the album and tap <b>Move to Audiobooks</b> at the bottom.</p>`);
}

function viewBook(p) {
  const b = lib.albums.get(p.key);
  if (!b) { back(); return; }
  if (!b.isBook) { p.view = 'album'; viewAlbum(p); return; }
  p.list = b.trackIds;
  const pr = bookProgress(b);
  const multi = b.trackIds.length > 1;
  const label = pr.state === 'progress'
    ? `Resume · ${multi ? `Part ${pr.idx + 1}, ` : ''}${fmtTime(pr.time)}`
    : pr.state === 'finished' ? 'Listen again' : 'Start listening';
  const rows = b.trackIds.map((id, i) => songRow(lib.tracks.get(id), i, { number: i + 1, sub: '' })).join('');
  content.innerHTML = `
    <div class="album-head">
      <div class="zoomable" data-act="zoom-art" data-art="${b.artId || ''}">${artTag(b.artId, 'hero-sq')}</div>
      <h1 class="album-title">${esc(b.title)}</h1>
      <div class="album-artist static">${esc(b.artistName)}</div>
      <div class="hint">Audiobook · ${fmtLong(b.duration)}</div>
    </div>
    <div class="book-progress">${progressBar(b, pr)}<div class="hint">${esc(bookStatus(b, pr))}</div></div>
    <div class="play-buttons single"><button class="pill" data-act="book-resume">${icons.play}<span>${esc(label)}</span></button></div>
    <h2 class="section">${multi ? 'Chapters' : 'Book'}</h2>
    <div class="tracks">${rows}</div>
    <div class="move-box">
      ${pr.state !== 'new' ? '<button class="link-btn" data-act="book-reset">Start over from the beginning</button>' : ''}
      <button class="link-btn" data-act="move-music" data-key="${esc(b.key)}">Not an audiobook? Move to Music</button>
    </div>`;
}

function resumeBook(key) {
  const b = lib.albums.get(key);
  if (!b) return;
  const pr = bookProgress(b);
  if (pr.state === 'finished') setBookSpot(key, null);
  if (pr.state === 'progress') player.playList(b.trackIds, pr.idx, { resumeAt: pr.time });
  else player.playList(b.trackIds, 0);
}

// "Move to Audiobooks" / "Move to Music": remembered per album.
async function setAlbumKind(key, kind) {
  const al = lib.albums.get(key);
  if (!al) return;
  overrides.albums ||= {};
  if ((kind === 'book') === al.autoBook) delete overrides.albums[key]; // back to the automatic choice
  else overrides.albums[key] = kind;
  await db.put('kv', overrides, 'overrides');
  await reloadLibrary();
  const stack = stacks[tab];
  stack[stack.length - 1] = { view: kind === 'book' ? 'book' : 'album', key };
  render();
  toast(kind === 'book' ? `Moved "${al.title}" to Audiobooks.` : `Moved "${al.title}" to Music.`);
}

// Moves every album by this artist to Audiobooks in one tap (for books split into many albums).
async function moveArtistToBooks(artistKey) {
  const a = lib.artists.get(artistKey);
  if (!a) return;
  if (!confirm(`Move everything by ${a.name} (${plural(a.albumKeys.length, 'album')}) to Audiobooks?`)) return;
  overrides.albums ||= {};
  for (const k of a.albumKeys) {
    const al = lib.albums.get(k);
    if (al && al.autoBook) delete overrides.albums[k]; else overrides.albums[k] = 'book';
  }
  await db.put('kv', overrides, 'overrides');
  await reloadLibrary();
  const stack = stacks[tab];
  stack[stack.length - 1] = { view: 'books' };
  render();
  toast(`Moved ${a.name} to Audiobooks.`);
}

function viewArtists(p) {
  content.innerHTML = largeTitle('Artists', `<span class="count">${lib.artistList.length.toLocaleString()}</span>`) + '<div class="vlist" id="vl"></div>';
  p.list = null;
  virtualList($('#vl'), lib.artistList, (a) => artistRow(a), (a) => sortLetter(a.name));
}

function viewAlbums() {
  content.innerHTML = largeTitle('Albums', `<span class="count">${lib.albumList.length.toLocaleString()}</span>`)
    + letterSections(lib.albumList, (al) => sortLetter(al.title), albumCard);
  if (lib.albumList.length >= 30) {
    alphabetScrubber(lib.albumList.length, [...content.querySelectorAll('.letter-sec')].map((s) => [s.dataset.letter, s.offsetTop]));
  }
}

function viewSongs(p) {
  p.list = lib.songList;
  content.innerHTML = largeTitle('Songs', `<span class="count">${lib.songList.length.toLocaleString()}</span>`) + playButtons() + '<div class="vlist" id="vl"></div>';
  virtualList($('#vl'), lib.songList, (id, i) => songRow(lib.tracks.get(id), i), (id) => sortLetter(lib.tracks.get(id).title));
}

function viewMusicals() {
  const shows = lib.showList;
  content.innerHTML = largeTitle('Musicals & Soundtracks') + (shows.length
    ? `<div class="grid">${shows.map((s) => `<div class="card" data-act="artist" data-key="${esc(s.key)}">
        ${artTag(s.artId, 'card-art')}
        <div class="card-title">${esc(s.name)}</div>
        <div class="card-sub">${esc(s.kind)} · ${plural(s.trackIds.length, 'song')}</div>
      </div>`).join('')}</div>`
    : `<p class="hint pad">No musicals or soundtracks found yet. Albums whose title, album artist or genre mentions things like "Original Broadway Cast", "Cast Recording", "Soundtrack" or "Musical" show up here.</p>`);
}

function viewSearch(p) {
  content.innerHTML = largeTitle('Search') + `<div class="search-box">${icons.search}<input id="searchInput" type="search" placeholder="Artists, songs, albums" autocomplete="off" autocorrect="off" spellcheck="false" value="${esc(searchText)}"></div><div id="results"></div>`;
  const input = $('#searchInput');
  const results = $('#results');
  const run = () => {
    searchText = input.value;
    const r = search(lib, searchText);
    p.list = r.songs;
    if (!searchText.trim()) { results.innerHTML = ''; return; }
    if (!r.artists.length && !r.albums.length && !r.songs.length && !r.books.length) { results.innerHTML = `<p class="hint pad">No results for "${esc(searchText)}".</p>`; return; }
    results.innerHTML = (r.artists.length ? `<h2 class="section">Artists</h2>${r.artists.map(artistRow).join('')}` : '')
      + (r.albums.length ? `<h2 class="section">Albums</h2><div class="hscroll">${r.albums.map((al) => albumCard(al)).join('')}</div>` : '')
      + (r.books.length ? `<h2 class="section">Audiobooks</h2><div class="hscroll">${r.books.map((b) => albumCard(b)).join('')}</div>` : '')
      + (r.songs.length ? `<h2 class="section">Songs</h2>${r.songs.map((id, i) => songRow(lib.tracks.get(id), i)).join('')}` : '');
    hydrateArt(results);
  };
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
  run();
}

function viewArtist(p) {
  const a = lib.artists.get(p.key);
  if (!a) { back(); return; }
  p.list = a.trackIds;
  const albums = a.albumKeys.map((k) => lib.albums.get(k));
  // For a show with a single album, go straight to the track list.
  const subtitle = a.kind ? `${a.kind} · ${plural(a.trackIds.length, 'song')}` : `${plural(albums.length, 'album')} · ${plural(a.trackIds.length, 'song')}`;
  content.innerHTML = `
    <div class="artist-head">
      ${artTag(a.artId, a.kind ? 'hero' : 'hero round')}
      <h1 class="large-title center">${esc(a.name)}</h1>
      <div class="hint center">${subtitle} · ${fmtLong(a.duration)}</div>
    </div>
    ${playButtons()}
    <h2 class="section">Albums</h2>
    <div class="grid">${albums.map((al) => {
      const mine = al.trackIds.filter((id) => lib.tracks.get(id).artistKey === a.key).length;
      return albumCard(al, [al.year, mine < al.trackIds.length ? plural(mine, 'song') : ''].filter(Boolean).join(' · ') || al.artistName);
    }).join('')}</div>
    <div class="move-box">
      <button class="link-btn" data-act="rename-artist" data-key="${esc(a.key)}">${a.kind ? 'Rename show' : 'Rename artist'}</button>
      ${a.kind ? '' : `<button class="link-btn" data-act="merge-artist" data-key="${esc(a.key)}">Same artist as another entry? Merge</button>
      <button class="link-btn" data-act="move-artist-books" data-key="${esc(a.key)}">Is this an author? Move all to Audiobooks</button>`}
    </div>`;
}

function viewAlbum(p) {
  const al = lib.albums.get(p.key);
  if (!al) { back(); return; }
  if (al.isBook) { p.view = 'book'; viewBook(p); return; }
  p.list = al.trackIds;
  let lastDisc = null;
  const rows = al.trackIds.map((id, i) => {
    const t = lib.tracks.get(id);
    let head = '';
    if (al.discs > 1 && (t.discNo || 1) !== lastDisc) { lastDisc = t.discNo || 1; head = `<div class="disc">Disc ${lastDisc}</div>`; }
    const showArtist = al.show || (t.primary !== al.artistName && t.artist !== al.artistName);
    return head + songRow(t, i, { number: t.trackNo || i + 1, sub: showArtist ? t.artist : '' });
  }).join('');
  const artistKey = lib.tracks.get(al.trackIds[0]).artistKey;
  content.innerHTML = `
    <div class="album-head">
      <div class="zoomable" ${al.artId ? `data-act="zoom-art" data-art="${al.artId}"` : `data-act="get-art" data-key="${esc(al.key)}"`}>${artTag(al.artId, 'hero-sq')}</div>
      <h1 class="album-title">${esc(al.title)}</h1>
      <button class="album-artist" data-act="artist" data-key="${esc(artistKey)}">${esc(al.show || al.artistName)}</button>
      <div class="hint">${[al.showKind, al.show ? '' : al.genre, al.year].filter(Boolean).map(esc).join(' · ')}</div>
    </div>
    ${playButtons()}
    <div class="tracks">${rows}</div>
    <p class="hint pad">${plural(al.trackIds.length, 'song')}, ${fmtLong(al.duration)}</p>
    <div class="move-box">
      <button class="link-btn" data-act="get-art" data-key="${esc(al.key)}">${al.artId ? 'Change album artwork' : 'No cover? Get album artwork'}</button>
      <button class="link-btn" data-act="edit-album" data-key="${esc(al.key)}">Edit album details</button>
      ${al.untitled ? '' : `<button class="link-btn" data-act="toggle-musical" data-key="${esc(al.key)}">${al.show ? 'Not a musical? Move back to its artists' : 'Is this a musical or soundtrack? Mark as musical'}</button>`}
      <button class="link-btn" data-act="move-book" data-key="${esc(al.key)}">Is this an audiobook? Move to Audiobooks</button>
    </div>`;
}

// ---------- settings / import ----------

async function viewSettings() {
  const supportsFolder = 'webkitdirectory' in document.createElement('input');
  content.innerHTML = `
    ${largeTitle('Settings')}
    <div class="panel">
      <h2>Add music</h2>
      <p class="hint">Pick songs from your foobar2000 folder (<b>On My iPhone → foobar2000</b>). Encore keeps its own copy, so it plays with no signal.</p>
      <label class="big-btn">${icons.plus}<span>Choose songs</span>
        <input type="file" id="pickFiles" multiple accept="audio/*,.mp3,.flac,.m4a,.m4b,.aac,.wav" hidden></label>
      ${supportsFolder ? `<label class="big-btn secondary">${icons.folder}<span>Choose a whole folder</span>
        <input type="file" id="pickFolder" webkitdirectory multiple hidden></label>` : ''}
      <h2>Sync new songs</h2>
      <p class="hint">Added new songs to your foobar folder? Choose the same songs or folder again. Encore recognizes what it already has and copies only the new ones.</p>
    </div>
    <div class="panel" id="libStats">
      <h2>Your library</h2>
      <div class="stat-grid">
        <div><b>${lib.songList.length.toLocaleString()}</b><span>songs</span></div>
        <div><b>${lib.albumList.length.toLocaleString()}</b><span>albums</span></div>
        <div><b>${lib.artistList.filter((a) => !a.kind).length.toLocaleString()}</b><span>artists</span></div>
        <div><b>${lib.showList.length.toLocaleString()}</b><span>musicals &amp; soundtracks</span></div>
        <div><b>${lib.bookList.length.toLocaleString()}</b><span>audiobooks</span></div>
      </div>
      <p class="hint">${fmtLong(lib.totalDuration)} of music${lib.bookList.length ? ` · ${fmtLong(lib.bookDuration)} of audiobooks` : ''} · ${fmtBytes(lib.totalBytes)}</p>
      <p class="hint" id="storageLine">Checking storage…</p>
    </div>
    ${fixesPanel()}
    <div class="panel">
      <h2>Lyrics</h2>
      <p class="hint" id="lyricsLine">${lyricsJob && lyricsJob.running ? `Checking ${lyricsJob.done.toLocaleString()} of ${lyricsJob.total.toLocaleString()}…` : `${lib.songList.filter((id) => haveLyrics.has(id)).length.toLocaleString()} of ${lib.songList.length.toLocaleString()} songs have lyrics saved.`}</p>
      <p class="hint">Downloads lyrics from LRCLIB, a free lyrics library, and saves them for offline. Only each song's title, artist, album and length are sent.</p>
      <button class="big-btn secondary" data-act="lyrics-all">${icons.lyrics}<span>${lyricsJob && lyricsJob.running ? 'Getting lyrics…' : 'Get all lyrics'}</span></button>
      <p class="hint" id="lyricsMissingLine"></p>
    </div>
    <div class="panel">
      <h2>Album artwork</h2>
      <p class="hint" id="artLine">${artJob && artJob.running ? `Checking ${artJob.done.toLocaleString()} of ${artJob.total.toLocaleString()}…` : (() => { const n = lib.albumList.filter((al) => !al.artId).length; return n ? `${plural(n, 'album')} ${n === 1 ? 'has' : 'have'} no artwork.` : 'Every album has artwork.'; })()}</p>
      <p class="hint">Finds covers in Apple's iTunes catalog and the MusicBrainz music database. Only each album's title and artist are sent. To pick a cover yourself, use <b>Get album artwork</b> on the album's page.</p>
      <button class="big-btn secondary" data-act="art-all">${icons.album}<span>${artJob && artJob.running ? 'Getting artwork…' : 'Get all missing artwork'}</span></button>
      <p class="hint" id="artMissingLine"></p>
    </div>
    <div class="panel">
      <h2>Backup</h2>
      <p class="hint">Saves your playlists, listening history, lyrics, audiobook spots and library fixes to a small file (not the music itself). Restore it in a fresh Encore after importing your music again.</p>
      <button class="big-btn secondary" data-act="backup-save">${icons.folder}<span>Save a backup</span></button>
      <label class="big-btn secondary">${icons.sync}<span>Restore a backup</span>
        <input type="file" id="pickBackup" accept="application/json,.json" hidden></label>
    </div>
    ${deletedKeys.length ? `<div class="panel">
      <h2>Deleted songs</h2>
      <p class="hint">${plural(deletedKeys.length, 'song')} you deleted from Encore ${deletedKeys.length === 1 ? 'is' : 'are'} skipped when you sync, so ${deletedKeys.length === 1 ? 'it doesn\'t' : 'they don\'t'} come back.</p>
      <button class="big-btn secondary" data-act="allow-deleted">Let them be imported again</button>
    </div>` : ''}
    <div class="panel">
      <h2>Start over</h2>
      <p class="hint">Removes every song from Encore (your foobar folder isn't touched). Your listening history is kept.</p>
      <button class="big-btn danger" data-act="wipe">${icons.trash}<span>Delete all music from Encore</span></button>
    </div>
    <div class="panel">
      <h2>Playback check</h2>
      <p class="hint">Start a song, then come here. These numbers update live; a screenshot helps Claude fix playback problems.</p>
      <pre class="diag" id="playDiag">…</pre>
      <div class="diag-buttons">
        <button class="pill" data-act="diag-jump">Jump ahead 30 s</button>
        <button class="pill" data-act="diag-mode">Switch loading mode</button>
      </div>
    </div>
    <div class="panel">
      <h2>Screen check</h2>
      <p class="hint">If Encore doesn't fit your screen right, send Claude these numbers (a screenshot of this box is perfect).</p>
      <pre class="diag">${esc(screenReport())}</pre>
    </div>
    <p class="hint center pad">Encore ${APP_VERSION} · works offline</p>`;

  const backupInput = document.getElementById('pickBackup');
  backupInput.addEventListener('change', () => {
    const file = backupInput.files[0];
    backupInput.value = '';
    if (file) restoreFromFile(file);
  });
  for (const id of ['pickFiles', 'pickFolder']) {
    const input = document.getElementById(id);
    if (input) input.addEventListener('change', () => {
      const files = [...input.files]; // copy now: clearing the input empties its live file list
      input.value = '';
      if (files.length) runImport(files);
    });
  }
  updateStorageLine();
  const diag = $('#playDiag');
  const tick = () => { if (diag.isConnected) diag.textContent = playbackReport(); };
  tick();
  const timer = setInterval(tick, 500);
  cleanup.push(() => clearInterval(timer));
  ly.missingMap().then((m) => {
    const n = lib.songList.filter((id) => id in m).length;
    const el = $('#lyricsMissingLine');
    if (el && n) el.innerHTML = `${plural(n, 'song')} weren't found last time. <button class="link-btn inline" data-act="lyrics-retry">Try those again</button>`;
  });
  db.get('kv', 'artMissing').then((m) => {
    const n = lib.albumList.filter((al) => !al.artId && m && al.key in m).length;
    const el = $('#artMissingLine');
    if (el && n) el.innerHTML = `${plural(n, 'album')} weren't found last time. <button class="link-btn inline" data-act="art-retry">Try those again</button>`;
  });
}

function safeAreas() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;left:0;top:0;width:0;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom);visibility:hidden';
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const r = { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0 };
  probe.remove();
  return r;
}

// iOS 18 bug (translucent status bar): the app's window is drawn from the top of the screen but is
// one status bar too short, so it ends above the home bar. Then the space normally kept clear for
// the home bar is wasted, so drop it.
function checkShortWindow() {
  const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const fullHeight = innerWidth < innerHeight ? screen.height : screen.width;
  const { top } = safeAreas();
  const short = standalone && top > 0 && Math.abs(fullHeight - innerHeight - top) <= 3;
  document.documentElement.classList.toggle('ios-short', short);
}

// ---------- backup & restore ----------

async function saveBackup() {
  const data = await makeBackup(lib);
  const day = new Date().toISOString().slice(0, 10);
  const file = new File([JSON.stringify(data)], `Encore backup ${day}.json`, { type: 'application/json' });
  // On iPhone this opens the Share sheet: choose "Save to Files".
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Encore backup' }); return; } catch (err) { if (err.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function restoreFromFile(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { alert("That file couldn't be read as an Encore backup."); return; }
  try {
    const r = await restoreBackup(data, lib);
    await reloadLibrary();
    refreshLyricsSet();
    const lines = [
      `Restored ${plural(r.playlists, 'playlist')}, ${plural(r.plays, 'play')} of listening history, lyrics for ${plural(r.lyrics || 0, 'song')} and ${plural(r.books, 'audiobook spot')}, plus your library fixes.`,
    ];
    if (r.songsMissing) lines.push(`${plural(r.songsMissing, 'playlist song')} weren't found. Import the rest of your music, then restore the same backup again to fill them in.`);
    alert(lines.join('\n\n'));
  } catch (err) {
    alert(err.message || String(err));
  }
}

// Live readings from the audio player, for fixing playback problems.
function playbackReport() {
  const a = player.audio;
  const t = player.current;
  const ranges = (r) => { const out = []; for (let i = 0; i < r.length; i++) out.push(`${r.start(i).toFixed(1)}–${r.end(i).toFixed(1)}`); return out.join(', ') || 'none'; };
  const s = player.lastSeek;
  const info = player.loadInfo || {};
  return [
    `song: ${t ? t.title : 'nothing loaded'}`,
    `mode: ${info.mode || loadMode()} · ${info.type || '?'} · ${info.size ? fmtBytes(info.size) : '?'}`,
    `state: ${a.paused ? 'paused' : 'playing'} · ready ${a.readyState} · network ${a.networkState}${a.error ? ` · error ${a.error.code}` : ''}`,
    `position: ${(a.currentTime || 0).toFixed(1)} of ${Number.isFinite(a.duration) ? a.duration.toFixed(1) : String(a.duration)}${player.pendingResume != null ? ` · will start at ${player.pendingResume.toFixed(1)}` : ''}${a.muted ? ' · muted' : ''}`,
    `seekable: ${ranges(a.seekable)} · buffered: ${ranges(a.buffered)}`,
    `time updates: ${player.timeUpdates}`,
    `last jump: ${s ? `${s.from.toFixed(1)} → ${s.target.toFixed(1)} = ${s.result === null ? (s.error ? 'error: ' + s.error : 'no result') : s.result.toFixed(1)}${s.waited ? ' (waited)' : ''}` : 'none yet'}`,
    `lyrics: ${lyricsLines ? `${lyricsLines.length} lines, on line ${lyricsActive + 1}` : 'not open or not synced'}`,
  ].join('\n');
}

// Measurements for fixing how the app fits the iPhone screen.
function screenReport() {
  const { top: st, bottom: sb } = safeAreas();
  const safeTop = st + 'px', safeBottom = sb + 'px';
  const app = document.getElementById('app').getBoundingClientRect();
  const tabs = document.getElementById('tabs').getBoundingClientRect();
  const ios = (navigator.userAgent.match(/OS (\d+)_(\d+)/) || []).slice(1).join('.') || 'not iOS';
  return [
    `iOS ${ios} · home screen app: ${navigator.standalone === true || matchMedia('(display-mode: standalone)').matches ? 'yes' : 'no'}`,
    `screen ${screen.width}×${screen.height} · window ${innerWidth}×${innerHeight}`,
    `visual ${Math.round(visualViewport ? visualViewport.height : 0)} · html ${document.documentElement.clientHeight}`,
    `safe top ${safeTop} · safe bottom ${safeBottom}`,
    `app ${Math.round(app.top)}→${Math.round(app.bottom)} · tabs end ${Math.round(tabs.bottom)}`,
    `status bar: ${document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]').content} · short window: ${document.documentElement.classList.contains('ios-short') ? 'yes' : 'no'}`,
  ].join('\n');
}

async function updateStorageLine() {
  const line = $('#storageLine');
  if (!line || !navigator.storage || !navigator.storage.estimate) { if (line) line.remove(); return; }
  const { usage = 0, quota = 0 } = await navigator.storage.estimate();
  const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
  line.textContent = `Encore is using ${fmtBytes(usage)}${quota ? ` of ${fmtBytes(quota)} it's allowed` : ''}.${persisted ? ' Storage is protected from automatic cleanup.' : ''}`;
}

let importing = false;
async function runImport(files) {
  if (importing) return;
  importing = true;
  let stop = false;
  const overlay = $('#importOverlay');
  overlay.innerHTML = `<div class="import-card">
      <h2>Importing music</h2>
      <div class="progress"><div class="bar" id="impBar"></div></div>
      <p id="impCount">Getting ready…</p>
      <p class="hint ellipsis" id="impName"></p>
      <p class="hint">Keep Encore open until this finishes. If it gets interrupted, choose the same songs again and it picks up where it left off.</p>
      <button class="big-btn secondary" id="impStop">Stop</button>
    </div>`;
  overlay.classList.add('open');
  $('#impStop').onclick = () => { stop = true; $('#impStop').textContent = 'Stopping…'; };

  let wakeLock = null;
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }

  // Skip songs already here, and songs you deleted from Encore (so Sync doesn't bring them back).
  const known = new Set([...[...lib.tracks.values()].map((t) => t.srcKey || sourceKey(t.fileName, t.size)), ...deletedKeys]);
  let lastPaint = 0;
  const result = await importFiles(files, known, ({ done, total, name, added }) => {
    const now = performance.now();
    if (now - lastPaint < 100 && done < total) return;
    lastPaint = now;
    $('#impBar').style.width = (total ? (done / total) * 100 : 100) + '%';
    $('#impCount').textContent = `${done.toLocaleString()} of ${total.toLocaleString()} checked · ${added.toLocaleString()} new`;
    $('#impName').textContent = name;
  }, () => stop);

  try { await wakeLock?.release(); } catch { /* ignore */ }
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

  await reloadLibrary();
  refreshLyricsSet(); // songs with lyrics inside the file
  const lines = [];
  if (!result.total) lines.push('No songs were found in what you picked. Encore can import MP3, FLAC, M4A, AAC and WAV files.');
  else {
    lines.push(`<b>${plural(result.added.length, 'new song')}</b> added.`);
    if (result.skipped) lines.push(`${plural(result.skipped, 'song')} already in your library ${result.skipped === 1 ? 'was' : 'were'} skipped.`);
  }
  if (result.stopped) lines.push('Import was stopped. Choose the same songs again any time to finish.');
  if (result.outOfSpace) lines.push('<b>Your iPhone ran out of space for Encore.</b> Free up some space, then choose the same songs again to continue.');
  if (result.failed.length) {
    lines.push(`${plural(result.failed.length, 'file')} couldn't be imported:`);
    lines.push(`<ul class="fail-list">${result.failed.slice(0, 20).map((f) => `<li>${esc(f.name)}</li>`).join('')}${result.failed.length > 20 ? `<li>…and ${result.failed.length - 20} more</li>` : ''}</ul>`);
  }
  overlay.innerHTML = `<div class="import-card"><h2>${result.stopped ? 'Import stopped' : 'Import finished'}</h2>${lines.map((l) => l.startsWith('<ul') ? l : `<p>${l}</p>`).join('')}<button class="big-btn" id="impDone">Done</button></div>`;
  $('#impDone').onclick = () => overlay.classList.remove('open');
  importing = false;
}

async function wipeLibrary() {
  if (!confirm('Delete all music from Encore? Your foobar2000 folder and its files are not affected, and your listening history is kept.')) return;
  await db.clearMusic();
  await db.put('kv', [], 'deletedKeys');
  for (const url of thumbUrls.values()) if (url) URL.revokeObjectURL(url);
  thumbUrls.clear();
  thumbJobs.clear();
  await reloadLibrary();
  player.forget(new Set());
}

async function reloadLibrary() {
  const all = await db.getAll('tracks');
  overrides = (await db.get('kv', 'overrides')) || { albums: {} };
  if (fixOldAlbumKeys(overrides.albums)) await db.put('kv', overrides, 'overrides');
  const spots = getBookSpots();
  if (fixOldAlbumKeys(spots)) saveBookSpots(spots);
  deletedKeys = (await db.get('kv', 'deletedKeys')) || [];
  await pl.loadPlaylists();
  // Your "Edit song details" changes, matched by file so they survive a re-import.
  const edits = overrides.tracks || {};
  // Covers you picked with "Get Album Artwork" (only if the picture is on this phone;
  // after restoring a backup, "Get all missing artwork" downloads them again).
  const chosenArt = overrides.art || {};
  const artKeys = Object.keys(chosenArt).length ? new Set(await db.keys('art')) : new Set();
  for (const t of all) {
    const k = t.srcKey || sourceKey(t.fileName, t.size);
    const a = chosenArt[k];
    if (a && artKeys.has(a)) { t.fileArtId = t.artId; t.artId = a; }
    const e = edits[k];
    if (!e) continue;
    t.orig = Object.fromEntries(EDIT_FIELDS.map((f) => [f, t[f]]));
    Object.assign(t, e);
  }
  lib = buildLibrary(all, overrides);
  for (const id of TABS.map((t) => t.id)) {
    stacks[id] = stacks[id].filter((p) => (p.view !== 'artist' || lib.artists.has(p.key)) && ((p.view !== 'album' && p.view !== 'book') || lib.albums.has(p.key)));
  }
  render();
  renderPlayer();
}

// ---------- mini player & Now Playing ----------

const mini = $('#mini');
const np = $('#np');
let npArtUrl = null;
let npArtFor = null;

function renderPlayer() {
  const t = player.current;
  mini.classList.toggle('hidden', !t);
  if (!t) { np.classList.remove('open'); return; }
  const miniArt = $('#miniArt');
  if (miniArt.dataset.for !== String(t.art)) {
    miniArt.dataset.for = String(t.art);
    miniArt.innerHTML = artTag(null, 'sm');
    if (t.art) loadThumb(t.art).then((url) => { if (url && miniArt.dataset.for === t.art) miniArt.innerHTML = `<img class="art sm" src="${url}" alt="">`; });
  }
  $('#miniTitle').textContent = t.title;
  $('#miniSub').textContent = t.artist;
  $('#npTitle').textContent = t.title;
  $('#npArtist').textContent = t.artist;
  $('#npArtist').dataset.key = t.artistKey;
  $('#npAlbum').textContent = t.isBook ? (lib.albums.get(t.albumKey) || {}).title || '' : [t.album, t.year].filter(Boolean).join(' · ');
  $('#npAlbum').dataset.key = t.albumKey;
  np.classList.toggle('book', !!t.isBook); // books: 15-second skip buttons instead of shuffle/repeat
  renderPlayState();
  renderModes();
  if (npArtFor !== t.art) loadNowPlayingArt(t.art);
  // Highlight the playing song in any visible list.
  content.querySelectorAll('.row.song').forEach((row) => {
    const list = page().list;
    const isNow = row.dataset.key ? row.dataset.key === t.id : list && list[+row.dataset.i] === t.id;
    row.classList.toggle('now', !!isNow);
  });
}

async function loadNowPlayingArt(artId) {
  npArtFor = artId;
  const box = $('#npArt');
  const bg = $('#npBg');
  if (!artId) {
    box.innerHTML = `<div class="art np-art placeholder">${icons.note}</div>`;
    bg.style.backgroundImage = '';
    if (npArtUrl) { URL.revokeObjectURL(npArtUrl); npArtUrl = null; }
    return;
  }
  const rec = await db.get('art', artId);
  if (npArtFor !== artId || !rec) return;
  if (npArtUrl) URL.revokeObjectURL(npArtUrl);
  npArtUrl = URL.createObjectURL(rec.full);
  box.innerHTML = `<img class="art np-art" src="${npArtUrl}" alt="Album art. Tap to zoom.">`;
  bg.style.backgroundImage = `url("${npArtUrl}")`;
}

function renderPlayState() {
  const playing = player.playing;
  $('#miniPlay').innerHTML = playing ? icons.pause : icons.play;
  $('#npPlay').innerHTML = playing ? icons.pause : icons.play;
  $('#npPlay').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  np.classList.toggle('paused', !playing);
  document.body.classList.toggle('paused', !playing);
}

function renderModes() {
  $('#npShuffle').classList.toggle('on', player.shuffle);
  const r = $('#npRepeat');
  r.innerHTML = player.repeat === 'one' ? icons.repeatOne : icons.repeat;
  r.classList.toggle('on', player.repeat !== 'off');
}

let scrubbing = false;
function renderTime() {
  const a = player.audio;
  const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : (player.current?.duration || 0);
  const pos = player.position; // includes a spot waiting to resume
  const pct = dur ? (pos / dur) * 100 : 0;
  $('#miniProgress').style.width = pct + '%';
  if (scrubbing) return;
  const seek = $('#npSeek');
  seek.max = dur || 1;
  seek.value = pos;
  seek.style.setProperty('--pct', pct + '%');
  $('#npPos').textContent = fmtTime(pos);
  $('#npRemain').textContent = '-' + fmtTime(Math.max(0, dur - pos));
}

function openNowPlaying() {
  if (!player.current) return;
  renderTime();
  np.classList.add('open');
  np.style.transform = '';
}
function closeNowPlaying() {
  np.classList.remove('open');
  np.style.transform = '';
}

// Swipe Now Playing down to close it.
function bindSheetDrag() {
  let startY = null, dy = 0;
  np.addEventListener('pointerdown', (e) => {
    if (e.target.closest('input, button, .np-art-box')) return;
    startY = e.clientY; dy = 0;
    np.classList.add('dragging');
  });
  np.addEventListener('pointermove', (e) => {
    if (startY === null) return;
    dy = Math.max(0, e.clientY - startY);
    np.style.transform = `translateY(${dy}px)`;
  });
  const end = () => {
    if (startY === null) return;
    np.classList.remove('dragging');
    startY = null;
    if (dy > 120) closeNowPlaying(); else np.style.transform = '';
  };
  np.addEventListener('pointerup', end);
  np.addEventListener('pointercancel', end);
}

// ---------- album art zoom (pinch, drag, double-tap) ----------

const zoom = $('#zoom');
const zoomImg = $('#zoomImg');
let zoomUrl = null;

async function openZoom(artId) {
  if (!artId) return;
  const rec = await db.get('art', artId);
  if (!rec) return;
  if (zoomUrl) URL.revokeObjectURL(zoomUrl);
  zoomUrl = URL.createObjectURL(rec.full);
  zoomImg.src = zoomUrl;
  zoomState = { scale: 1, x: 0, y: 0 };
  applyZoom();
  zoom.classList.add('open');
}
function closeZoom() {
  zoom.classList.remove('open');
  zoom.style.background = '';
}

let zoomState = { scale: 1, x: 0, y: 0 };
function applyZoom(animate = false) {
  zoomImg.style.transition = animate ? 'transform .25s ease' : 'none';
  zoomImg.style.transform = `translate(${zoomState.x}px, ${zoomState.y}px) scale(${zoomState.scale})`;
}

function bindZoomGestures() {
  const pts = new Map();
  let start = null;
  let moved = false;
  let lastTap = 0;
  let tapTimer = null;

  const center = () => { const r = zoom.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const snapshot = () => {
    const p = [...pts.values()];
    const mid = p.length > 1 ? { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 } : { ...p[0] };
    const dist = p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0;
    return { ...zoomState, mid, dist };
  };
  const clampPan = () => {
    const r = zoomImg.getBoundingClientRect();
    const box = zoom.getBoundingClientRect();
    const baseW = r.width / zoomState.scale, baseH = r.height / zoomState.scale;
    const maxX = Math.max(0, (baseW * zoomState.scale - box.width) / 2);
    const maxY = Math.max(0, (baseH * zoomState.scale - box.height) / 2);
    zoomState.x = Math.max(-maxX, Math.min(maxX, zoomState.x));
    zoomState.y = Math.max(-maxY, Math.min(maxY, zoomState.y));
  };

  zoom.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    zoom.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    start = snapshot();
    moved = false;
  });

  zoom.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const now = snapshot();
    if (Math.hypot(now.mid.x - start.mid.x, now.mid.y - start.mid.y) > 6 || (start.dist && Math.abs(now.dist - start.dist) > 6)) moved = true;
    const c = center();
    if (pts.size >= 2 && start.dist) {
      const scale = Math.max(0.6, Math.min(8, start.scale * (now.dist / start.dist)));
      // keep the point between the fingers under the fingers
      const qx = (start.mid.x - c.x - start.x) / start.scale;
      const qy = (start.mid.y - c.y - start.y) / start.scale;
      zoomState = { scale, x: now.mid.x - c.x - scale * qx, y: now.mid.y - c.y - scale * qy };
      applyZoom();
    } else if (pts.size === 1) {
      const dx = now.mid.x - start.mid.x, dy = now.mid.y - start.mid.y;
      if (start.scale > 1.01) { zoomState.x = start.x + dx; zoomState.y = start.y + dy; applyZoom(); }
      else { // not zoomed: drag down to dismiss
        zoomState.y = Math.max(0, dy);
        zoomState.x = 0;
        applyZoom();
        zoom.style.background = `rgba(0,0,0,${Math.max(0.3, 1 - dy / 400)})`;
      }
    }
  });

  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size > 0) { start = snapshot(); return; }
    const wasZoomed = start.scale > 1.01;
    if (zoomState.scale < 1.01) {
      if (!wasZoomed && zoomState.y > 120) { closeZoom(); return; }
      zoomState = { scale: 1, x: 0, y: 0 };
      zoom.style.background = '';
      applyZoom(true);
    } else { clampPan(); applyZoom(true); }

    if (!moved) {
      const t = Date.now();
      if (t - lastTap < 300) { // double tap: zoom in on that spot, or back out
        clearTimeout(tapTimer);
        lastTap = 0;
        if (zoomState.scale > 1.01) zoomState = { scale: 1, x: 0, y: 0 };
        else {
          const c = center();
          const s = 2.5;
          zoomState = { scale: s, x: -(e.clientX - c.x) * (s - 1), y: -(e.clientY - c.y) * (s - 1) };
          clampPan();
        }
        applyZoom(true);
      } else {
        lastTap = t;
        // single tap on the dark area (not the picture) closes
        const onImage = e.target === zoomImg;
        tapTimer = setTimeout(() => { if (!onImage && zoomState.scale <= 1.01) closeZoom(); }, 300);
      }
    }
  };
  zoom.addEventListener('pointerup', up);
  zoom.addEventListener('pointercancel', up);
}

// ---------- bottom sheet (menus and pickers) ----------

const sheet = $('#sheet');
const sheetBackdrop = $('#sheetBackdrop');
let sheetHandler = null;

function openSheet(html, onPick) {
  sheet.innerHTML = html;
  sheetHandler = onPick;
  sheet.classList.add('open');
  sheetBackdrop.classList.add('open');
  hydrateArt(sheet);
}
function closeSheet() {
  sheet.classList.remove('open');
  sheetBackdrop.classList.remove('open');
  sheetHandler = null;
}
sheet.addEventListener('click', (e) => {
  const b = e.target.closest('[data-pick]');
  if (!b) return;
  const fn = sheetHandler;
  closeSheet();
  if (fn) fn(b.dataset.pick);
});
sheetBackdrop.addEventListener('click', closeSheet);

// ---------- the press-and-hold / ••• menu ----------

function openMenu(type, key, extra = {}) {
  let head, ids, items = [];
  const label = titleOf(page());
  const add = (id, icon, text, fn, cls = '') => items.push({ id, icon, text, fn, cls });
  if (type === 'song') {
    const t = lib.tracks.get(key);
    if (!t) return;
    ids = [t.id];
    head = { art: t.art, title: t.title, sub: t.artist };
    add('next', 'playNext', 'Play Next', () => { player.playNext(ids, label); toast('Playing next.'); });
    add('last', 'playLast', 'Play Last', () => { player.playLast(ids, label); toast('Added to the end of Up Next.'); });
    add('pl', 'addList', 'Add to a Playlist…', () => pickPlaylist(ids));
    if (extra.playlist) add('plrm', 'minus', 'Remove from This Playlist', async () => { await pl.removeFromPlaylist(extra.playlist, extra.plIndex); render(); });
    const al = lib.albums.get(t.albumKey);
    if (al) add('album', 'album', 'Go to Album', () => goTo({ view: 'album', key: al.key }));
    const ar = lib.artists.get(t.artistKey);
    if (ar) add('artist', ar.kind ? 'musicals' : 'artists', ar.kind ? 'Go to Show' : 'Go to Artist', () => openArtist(ar.key));
    add('edit', 'edit', 'Edit Song Details', () => editSong(t.id));
    add('del', 'trash', 'Delete from Encore', () => deleteFromEncore(ids, `"${t.title}"`), 'danger');
  } else if (type === 'album') {
    const al = lib.albums.get(key);
    if (!al) return;
    ids = al.trackIds;
    head = { art: al.artId, title: al.title, sub: al.show ? al.showKind : al.artistName };
    add('next', 'playNext', 'Play Next', () => { player.playNext(ids, al.title); toast(`${al.title} will play next.`); });
    add('last', 'playLast', 'Play Last', () => { player.playLast(ids, al.title); toast(`${al.title} added to Up Next.`); });
    add('pl', 'addList', 'Add to a Playlist…', () => pickPlaylist(ids));
    const ar = lib.artists.get(lib.tracks.get(al.trackIds[0]).artistKey);
    if (ar && !(ar.kind && ar.albumKeys.length === 1)) add('artist', ar.kind ? 'musicals' : 'artists', ar.kind ? 'Go to Show' : 'Go to Artist', () => openArtist(ar.key));
    add('art', 'album', al.artId ? 'Change Album Artwork' : 'Get Album Artwork', () => pickArtwork(al.key));
    add('editalbum', 'edit', 'Edit Album Details', () => editAlbum(al.key));
    if (!al.untitled) add('musical', 'musicals', al.show ? 'Not a Musical' : 'Mark as Musical', () => toggleMusical(al.key));
    add('del', 'trash', 'Delete Album from Encore', () => deleteFromEncore(ids, `the album "${al.title}"`), 'danger');
  } else if (type === 'artist') {
    const a = lib.artists.get(key);
    if (!a) return;
    ids = a.trackIds;
    head = { art: a.artId, title: a.name, sub: a.kind || plural(ids.length, 'song'), round: !a.kind };
    add('next', 'playNext', 'Play Next', () => { player.playNext(ids, a.name); toast(`${a.name} will play next.`); });
    add('last', 'playLast', 'Play Last', () => { player.playLast(ids, a.name); toast(`${a.name} added to Up Next.`); });
    add('pl', 'addList', 'Add to a Playlist…', () => pickPlaylist(ids));
    add('rename', 'edit', a.kind ? 'Rename Show' : 'Rename Artist', () => renameArtist(a.key));
    if (!a.kind) add('merge', 'artists', 'Merge with Another Artist…', () => mergeArtist(a.key));
  } else if (type === 'playlist') {
    const p = pl.getPlaylist(key);
    if (!p) return;
    ids = playlistTracks(p);
    head = { art: playlistArt(p), title: p.name, sub: plural(ids.length, 'song') };
    if (ids.length) {
      add('next', 'playNext', 'Play Next', () => { player.playNext(ids, p.name); toast(`${p.name} will play next.`); });
      add('last', 'playLast', 'Play Last', () => { player.playLast(ids, p.name); toast(`${p.name} added to Up Next.`); });
    }
    add('rename', 'edit', 'Rename Playlist', () => renamePlaylist(p.id));
    add('del', 'trash', 'Delete Playlist', () => removePlaylist(p.id), 'danger');
  } else return;

  openSheet(`
    <div class="sheet-head">${artTag(head.art, head.round ? 'sm round' : 'sm')}<div class="row-text"><div class="row-title">${esc(head.title)}</div><div class="row-sub">${esc(head.sub)}</div></div></div>
    <div class="sheet-group">${items.map((it) => `<button class="sheet-item ${it.cls}" data-pick="${it.id}">${icons[it.icon]}<span>${it.text}</span></button>`).join('')}</div>
    <div class="sheet-group"><button class="sheet-item cancel" data-pick="cancel">Cancel</button></div>`,
  (pick) => { const it = items.find((x) => x.id === pick); if (it) it.fn(); });
}

function openMenuFor(el) {
  const type = el.dataset.menu;
  const extra = {};
  if (type === 'song' && page().view === 'playlist' && el.closest('#content')) {
    const list = pl.getPlaylist(page().key);
    const i = +el.dataset.i;
    if (list) { extra.playlist = list.id; extra.plIndex = list.trackIds.indexOf(page().list[i]); }
  }
  openMenu(type, el.dataset.key, extra);
}

// Open an artist page — or, for a show with one album, that album.
function openArtist(key) {
  const a = lib.artists.get(key);
  if (!a) return;
  closeNowPlaying();
  goTo(a.kind && a.albumKeys.length === 1 ? { view: 'album', key: a.albumKeys[0] } : { view: 'artist', key: a.key });
}

async function renamePlaylist(id) {
  const p = pl.getPlaylist(id);
  const name = prompt('Rename playlist:', p ? p.name : '');
  if (name === null || !name.trim()) return;
  await pl.renamePlaylist(id, name);
  render();
}

async function removePlaylist(id) {
  const p = pl.getPlaylist(id);
  if (!p || !confirm(`Delete the playlist "${p.name}"? The songs stay in your library.`)) return;
  await pl.deletePlaylist(id);
  if (page().view === 'playlist' && page().key === id) back(); else render();
  toast(`Deleted "${p.name}".`);
}

// Press and hold anything with data-menu to open its menu (like the iPhone Music app).
let hold = null;
let swallowClick = false;
document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('[data-menu]');
  if (!el || e.target.closest('.more, .handle')) return;
  const start = { x: e.clientX, y: e.clientY };
  el.classList.add('pressing');
  hold = {
    el, start,
    timer: setTimeout(() => {
      el.classList.remove('pressing');
      hold = null;
      swallowClick = true; // the finger lifting shouldn't also "tap" the row
      setTimeout(() => { swallowClick = false; }, 700);
      if (navigator.vibrate) navigator.vibrate(10);
      openMenuFor(el);
    }, 450),
  };
});
const cancelHold = () => { if (hold) { clearTimeout(hold.timer); hold.el.classList.remove('pressing'); hold = null; } };
document.addEventListener('pointermove', (e) => { if (hold && Math.hypot(e.clientX - hold.start.x, e.clientY - hold.start.y) > 10) cancelHold(); });
document.addEventListener('pointerup', cancelHold);
document.addEventListener('pointercancel', cancelHold);
content.addEventListener('scroll', cancelHold, { passive: true });
document.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-menu]')) e.preventDefault(); });
document.addEventListener('click', (e) => {
  if (swallowClick) { swallowClick = false; e.stopPropagation(); e.preventDefault(); }
}, true);

// ---------- drag to reorder, swipe to remove ----------

// Rows with a .handle can be dragged up and down; onMove(from, to) is called on release.
function enableReorder(listEl, onMove) {
  listEl.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('.handle');
    if (!handle) return;
    e.preventDefault();
    const row = handle.closest('.qrow');
    const rows = [...listEl.querySelectorAll('.qrow')];
    const from = rows.indexOf(row);
    const h = row.offsetHeight;
    const startY = e.clientY;
    let to = from;
    try { handle.setPointerCapture(e.pointerId); } catch { /* keep going without capture */ }
    row.classList.add('dragging');
    const move = (ev) => {
      const dy = ev.clientY - startY;
      row.style.transform = `translateY(${dy}px)`;
      to = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / h)));
      rows.forEach((r, i) => {
        if (r === row) return;
        let shift = 0;
        if (from < to && i > from && i <= to) shift = -h;
        if (from > to && i < from && i >= to) shift = h;
        r.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      rows.forEach((r) => { r.style.transform = ''; });
      row.classList.remove('dragging');
      if (to !== from) onMove(from, to);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
}

// Swipe a row left to remove it; onRemove(index) is called.
function enableSwipeRemove(listEl, onRemove) {
  let s = null;
  listEl.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.handle, button')) return;
    const row = e.target.closest('.qrow');
    if (!row) return;
    s = { row, x: e.clientX, y: e.clientY, dx: 0, mode: null, id: e.pointerId };
  });
  listEl.addEventListener('pointermove', (e) => {
    if (!s || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (!s.mode) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
        s.mode = 'swipe';
        try { s.row.setPointerCapture(e.pointerId); } catch { /* keep going without capture */ }
        s.row.classList.add('swiping');
      }
      else if (Math.abs(dy) > 10) { s = null; return; }
    }
    if (s.mode === 'swipe') { s.dx = Math.min(0, dx); s.row.querySelector('.qrow-inner').style.transform = `translateX(${s.dx}px)`; }
  });
  const end = () => {
    if (!s) return;
    const { row, dx, mode } = s;
    s = null;
    if (mode !== 'swipe') return;
    swallowClick = true;
    setTimeout(() => { swallowClick = false; }, 300);
    const inner = row.querySelector('.qrow-inner');
    row.classList.remove('swiping');
    if (dx < -90) {
      inner.style.transform = 'translateX(-110%)';
      const i = [...listEl.querySelectorAll('.qrow')].indexOf(row);
      setTimeout(() => onRemove(i), 180);
    } else inner.style.transform = '';
  };
  listEl.addEventListener('pointerup', end);
  listEl.addEventListener('pointercancel', end);
}

// A row in Up Next or an editable playlist: tap to play, drag the ≡ handle, swipe left to remove.
function queueRow(t, i, section) {
  return `<div class="qrow" data-act="q-jump" data-sec="${section}" data-i="${i}">
    <div class="qrow-bg">Remove</div>
    <div class="qrow-inner">
      ${artTag(t.art, 'sm')}
      <div class="row-text"><div class="row-title">${esc(t.title)}</div><div class="row-sub">${esc(t.artist)}</div></div>
      <span class="handle" aria-label="Drag to reorder">${icons.handle}</span>
    </div>
  </div>`;
}

// ---------- Up Next ----------

const upnext = $('#upnext');
const UPNEXT_MAX = 150; // long shuffles show the first 150; the rest still play

function openUpNext() { upnext.classList.add('open'); renderUpNext(); }
function closeUpNext() { upnext.classList.remove('open'); }

function renderUpNext() {
  if (!upnext.classList.contains('open')) return;
  const t = player.current;
  const next = player.upNext;
  const cont = player.continuing;
  const shown = cont.slice(0, UPNEXT_MAX);
  const scroll = $('#unBody') ? $('#unBody').scrollTop : 0;
  upnext.innerHTML = `
    <div class="un-top">
      <button class="icon-btn" data-un="close" aria-label="Close Up Next">${icons.down}</button>
      <h2>Up Next</h2>
      <span class="un-spacer"></span>
    </div>
    <div class="un-body" id="unBody">
      ${t ? `<div class="un-now">${artTag(t.art, 'sm')}<div class="row-text"><div class="row-title">${esc(t.title)}</div><div class="row-sub">${esc(t.artist)}</div></div><span class="eq"><i></i><i></i><i></i></span></div>` : ''}
      <div class="un-section"><h3>Playing Next</h3>${next.length ? '<button class="link-btn" data-un="clear">Clear</button>' : ''}</div>
      ${next.length
        ? `<div class="qlist" id="unNext">${next.map((id, i) => queueRow(lib.tracks.get(id), i, 'next')).join('')}</div>`
        : '<p class="hint pad">Press and hold any song, album or artist and choose <b>Play Next</b> or <b>Play Last</b>.</p>'}
      <div class="un-section"><h3>Continue Playing${player.context ? ` from <span class="accent-text">${esc(player.context)}</span>` : ''}</h3></div>
      ${cont.length
        ? `<div class="qlist" id="unCont">${shown.map((id, i) => queueRow(lib.tracks.get(id), i, 'cont')).join('')}</div>
           ${cont.length > UPNEXT_MAX ? `<p class="hint pad">…and ${(cont.length - UPNEXT_MAX).toLocaleString()} more</p>` : ''}`
        : `<p class="hint pad">${player.repeat === 'all' ? 'Repeat is on, so it starts over from the top.' : 'Nothing after this.'}</p>`}
    </div>`;
  hydrateArtIn(upnext);
  $('#unBody').scrollTop = scroll;
  const nextEl = $('#unNext');
  if (nextEl) {
    enableReorder(nextEl, (a, b) => player.moveUpNext(a, b));
    enableSwipeRemove(nextEl, (i) => player.removeUpNext(i));
  }
  const contEl = $('#unCont');
  if (contEl) {
    enableReorder(contEl, (a, b) => player.moveContinuing(a, b));
    enableSwipeRemove(contEl, (i) => player.removeContinuing(i));
  }
}

upnext.addEventListener('click', (e) => {
  const b = e.target.closest('[data-un]');
  if (b) {
    if (b.dataset.un === 'close') closeUpNext();
    if (b.dataset.un === 'clear') player.clearUpNext();
    return;
  }
  const row = e.target.closest('.qrow');
  if (!row) return;
  if (row.dataset.sec === 'next') player.jumpUpNext(+row.dataset.i);
  else player.jumpContinuing(+row.dataset.i);
});

// Thumbnails inside overlays (not the scrolling page) load right away.
function hydrateArtIn(root) {
  root.querySelectorAll('img[data-art].loading').forEach((img) => {
    loadThumb(img.dataset.art).then((url) => { if (url) { img.src = url; img.classList.remove('loading'); } });
  });
}

// ---------- lyrics ----------

const lyricsEl = $('#lyricsView');
let haveLyrics = new Set();
let lyricsFor = null;      // track id shown
let lyricsLines = null;    // synced lines [{ t, text }]
let lyricsActive = -1;
let lyricsHoldScroll = 0;  // after you scroll by hand, auto-scroll waits a few seconds

async function refreshLyricsSet() {
  haveLyrics = await ly.lyricsIds();
  updateLyricsButton();
}
function updateLyricsButton() {
  const t = player.current;
  const b = $('#npLyrics');
  b.classList.toggle('hidden', !t || !!t.isBook);
  b.classList.toggle('on', !!t && haveLyrics.has(t.id));
}

function openLyrics() { lyricsEl.classList.add('open'); renderLyrics(true); }
function closeLyrics() { lyricsEl.classList.remove('open'); lyricsFor = null; lyricsLines = null; }

async function renderLyrics(force = false, mode = null) {
  const t = player.current;
  if (!lyricsEl.classList.contains('open')) return;
  if (!t || t.isBook) { closeLyrics(); return; }
  if (!force && !mode && lyricsFor === t.id) return;
  lyricsFor = t.id;
  lyricsLines = null;
  lyricsActive = -1;
  const rec = await ly.getLyrics(t.id);
  if (lyricsFor !== t.id) return;
  const v = ly.lyricsView(rec);
  let body;
  if (mode === 'searching') body = `<div class="ly-empty"><p>Looking up lyrics…</p></div>`;
  else if (mode === 'edit') {
    body = `<div class="ly-edit">
      <p class="ly-note">Paste or type the lyrics. Lines with times like [01:23.45] will scroll along with the song.</p>
      <textarea id="lyText" spellcheck="false" placeholder="Lyrics…">${esc(rec ? rec.synced || rec.text || '' : '')}</textarea>
      <div class="ly-actions"><button class="pill" data-ly="save">Save</button><button class="pill" data-ly="cancel">Cancel</button></div>
    </div>`;
  } else if (!v) {
    const missing = (await ly.missingMap())[t.id];
    body = `<div class="ly-empty">
      <h2>No lyrics saved for this song</h2>
      <p>${missing ? 'Encore looked before and LRCLIB didn\'t have it. You can try again or paste them in.' : 'Find them online once and they\'re saved for offline listening.'}</p>
      <div class="ly-actions"><button class="pill" data-ly="find">Find lyrics</button><button class="pill" data-ly="edit">Paste lyrics</button></div>
    </div>`;
  } else if (v.kind === 'instrumental') {
    body = `<div class="ly-empty"><h2>♪ Instrumental</h2><p>This song has no words.</p></div>`;
  } else if (v.kind === 'synced') {
    lyricsLines = v.lines;
    body = `<div class="ly-lines">${v.lines.map((l, i) => `<p class="ly-line${l.text ? '' : ' gap'}" data-i="${i}">${esc(l.text) || '♪'}</p>`).join('')}<div class="ly-pad"></div></div>`;
  } else {
    body = `<div class="ly-plain">${esc(v.text)}</div><p class="ly-note">These lyrics aren't time-synced, so they don't scroll by themselves.</p>`;
  }
  const source = rec ? { embedded: 'From the song file', lrclib: 'Lyrics from LRCLIB', pasted: 'Added by you' }[rec.source] || '' : '';
  lyricsEl.innerHTML = `
    <div class="ly-bg" style="${npArtUrl ? `background-image:url('${npArtUrl}')` : ''}"></div>
    <div class="ly-top">
      <button class="icon-btn" data-ly="close" aria-label="Close lyrics">${icons.down}</button>
      <div class="ly-head"><b>${esc(t.title)}</b><span>${esc(t.artist)}</span></div>
      <button class="icon-btn" data-ly="play" aria-label="Play or pause">${player.playing ? icons.pause : icons.play}</button>
    </div>
    <div class="ly-body" id="lyBody">${body}</div>
    ${rec && !mode ? `<div class="ly-foot"><span>${esc(source)}</span>
      <button class="link-btn" data-ly="find">Search again</button>
      <button class="link-btn" data-ly="edit">Edit</button>
      <button class="link-btn" data-ly="remove">Remove</button></div>` : ''}`;
  const lyBody = $('#lyBody');
  const hold = () => { lyricsHoldScroll = Date.now() + 4000; };
  lyBody.addEventListener('touchstart', hold, { passive: true });
  lyBody.addEventListener('wheel', hold, { passive: true });
  syncLyrics(true);
}

// Light up the line being sung and keep it in view.
function syncLyrics(jump = false) {
  if (!lyricsLines || !lyricsEl.classList.contains('open')) return;
  const now = player.position + 0.3;
  let i = -1;
  for (let k = 0; k < lyricsLines.length && lyricsLines[k].t <= now; k++) i = k;
  if (i === lyricsActive && !jump) return;
  lyricsActive = i;
  const els = lyricsEl.querySelectorAll('.ly-line');
  els.forEach((el, k) => { el.classList.toggle('now', k === i); el.classList.toggle('past', k < i); });
  if (Date.now() < lyricsHoldScroll && !jump) return;
  const body = $('#lyBody');
  const target = els[Math.max(0, i)];
  if (body && target) body.scrollTo({ top: target.offsetTop - body.clientHeight * 0.32, behavior: jump ? 'auto' : 'smooth' });
}

async function findLyricsNow() {
  const t = player.current;
  if (!t) return;
  if (!navigator.onLine) { toast("You're offline. Lyrics can be found once you have internet."); return; }
  renderLyrics(true, 'searching');
  try {
    const rec = await ly.fetchAndSave(t);
    await refreshLyricsSet();
    await renderLyrics(true);
    if (!rec) toast("LRCLIB doesn't have lyrics for this song. You can paste them in.");
  } catch {
    await renderLyrics(true);
    toast("Couldn't reach the lyrics service. Check your internet and try again.");
  }
}

lyricsEl.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ly]');
  const t = player.current;
  if (b) {
    const a = b.dataset.ly;
    if (a === 'close') closeLyrics();
    else if (a === 'play') { player.toggle(); }
    else if (a === 'find') findLyricsNow();
    else if (a === 'edit') renderLyrics(true, 'edit');
    else if (a === 'cancel') renderLyrics(true);
    else if (a === 'save' && t) {
      const text = $('#lyText').value.trim();
      if (!text) { await ly.removeLyrics(t.id); }
      else if (ly.hasTimestamps(text)) await ly.saveLyrics(t.id, { text: ly.parseLrc(text).map((l) => l.text).join('\n'), synced: text, source: 'pasted' });
      else await ly.saveLyrics(t.id, { text, synced: '', source: 'pasted' });
      await refreshLyricsSet();
      renderLyrics(true);
    } else if (a === 'remove' && t) {
      if (!confirm('Remove the saved lyrics for this song?')) return;
      await ly.removeLyrics(t.id);
      await refreshLyricsSet();
      renderLyrics(true);
    }
    return;
  }
  const line = e.target.closest('.ly-line');
  if (line && lyricsLines) { // tap a line to jump there
    player.seek(lyricsLines[+line.dataset.i].t);
    player.play();
    lyricsHoldScroll = 0;
    syncLyrics(true);
  }
});

// "Get all lyrics": looks up every song without lyrics, one at a time, while you keep using the app.
const jobBar = $('#jobBar');
let lyricsJob = null;

async function getAllLyrics() {
  if (lyricsJob && lyricsJob.running) return;
  if (artJob && artJob.running) { alert('Artwork is still downloading. Try again when it finishes.'); return; }
  if (!navigator.onLine) { alert("You're offline. Connect to the internet (Wi-Fi is best) and try again."); return; }
  const have = await ly.lyricsIds();
  const missing = await ly.missingMap();
  const todo = lib.songList.filter((id) => !have.has(id) && !(id in missing)).map((id) => lib.tracks.get(id));
  if (!todo.length) { alert('Every song has already been checked. Songs LRCLIB didn\'t have can be tried again from Settings.'); return; }
  if (!confirm(`Look up lyrics for ${plural(todo.length, 'song')}?\n\nThis uses the internet, so make sure you're on Wi-Fi. It runs while you use Encore; keep the app open. If it stops, run it again and it picks up where it left off.`)) return;
  lyricsJob = { running: true, stop: false, done: 0, total: todo.length, found: 0, errors: 0 };
  let wake = null;
  try { wake = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
  updateJobUI();
  for (const t of todo) {
    if (lyricsJob.stop) break;
    try {
      if (await ly.fetchAndSave(t)) { lyricsJob.found++; haveLyrics.add(t.id); }
      lyricsJob.errors = 0;
    } catch {
      lyricsJob.errors++;
      if (!navigator.onLine || lyricsJob.errors >= 3) { lyricsJob.failed = true; break; }
      await new Promise((r) => setTimeout(r, 2000));
      continue;
    }
    lyricsJob.done++;
    updateJobUI();
    await new Promise((r) => setTimeout(r, 120)); // go easy on the free service
  }
  try { await wake?.release(); } catch { /* ignore */ }
  lyricsJob.running = false;
  await refreshLyricsSet();
  updateJobUI();
  toast(lyricsJob.failed ? `Stopped: lost connection to the lyrics service. Found lyrics for ${plural(lyricsJob.found, 'song')} so far.`
    : `Done. Found lyrics for ${plural(lyricsJob.found, 'song')}.`);
  setTimeout(() => { if (!lyricsJob.running) jobBar.classList.remove('show'); }, 2500);
  if (page().view === 'settings') render();
}

function updateJobUI() {
  const j = lyricsJob;
  if (!j) return;
  jobBar.innerHTML = j.running
    ? `<span>Getting lyrics… ${j.done.toLocaleString()} / ${j.total.toLocaleString()} · ${j.found.toLocaleString()} found</span><button data-job="stop">${j.stop ? 'Stopping…' : 'Stop'}</button>`
    : `<span>Lyrics: found ${j.found.toLocaleString()} of ${j.done.toLocaleString()} checked</span>`;
  jobBar.classList.add('show');
  const line = $('#lyricsLine');
  if (line) line.textContent = j.running ? `Checking ${j.done.toLocaleString()} of ${j.total.toLocaleString()}…` : line.textContent;
}
jobBar.addEventListener('click', (e) => {
  if (!e.target.closest('[data-job="stop"]')) return;
  if (lyricsJob && lyricsJob.running) { lyricsJob.stop = true; updateJobUI(); }
  if (artJob && artJob.running) { artJob.stop = true; updateArtJobUI(); }
});

// ---------- album artwork ----------
// Covers you pick are saved like embedded art and remembered per file in
// overrides.art[srcKey] = artId, with overrides.artUrls[artId] = where it came from,
// so a restored backup can download the same cover again.

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const trackKey = (t) => t.srcKey || sourceKey(t.fileName, t.size);

function rememberAlbumArt(al, artId, url) {
  overrides.art ||= {};
  overrides.artUrls ||= {};
  for (const id of al.trackIds) { const t = lib.tracks.get(id); if (t) overrides.art[trackKey(t)] = artId; }
  if (url) overrides.artUrls[artId] = url;
}

function knownCoverUrl(al) {
  for (const id of al.trackIds) {
    const t = lib.tracks.get(id);
    const a = t && (overrides.art || {})[trackKey(t)];
    if (a && (overrides.artUrls || {})[a]) return overrides.artUrls[a];
  }
  return null;
}

let artPickFor = null;
function pickArtwork(key, term) {
  const al = lib.albums.get(key);
  if (!al) return;
  artPickFor = key;
  if (!term && al.untitled) term = `${al.artistName} ${lib.tracks.get(al.trackIds[0]).title}`; // no album name to look up
  const changed = al.trackIds.some((id) => (lib.tracks.get(id) || {}).fileArtId !== undefined);
  let results = [];
  openSheet(`
    <div class="sheet-title">Artwork for “${esc(al.title)}”</div>
    <div class="sheet-group" id="artChoices"><p class="hint pad">${navigator.onLine ? 'Searching…' : "You're offline. Connect to the internet to search, or choose a photo."}</p></div>
    <div class="sheet-group">
      <button class="sheet-item" data-pick="search">${icons.search}<span>Search with Different Words…</span></button>
      <label class="sheet-item">${icons.folder}<span>Choose a Photo…</span><input type="file" id="artPhoto" accept="image/*" hidden></label>
      ${changed ? `<button class="sheet-item" data-pick="file-art">${icons.sync}<span>Use the Artwork from the Files</span></button>` : ''}
    </div>
    <div class="sheet-group"><button class="sheet-item cancel" data-pick="cancel">Cancel</button></div>`, async (pick) => {
    artPickFor = null;
    if (pick === 'search') {
      const words = prompt('Search for:', term || [al.show ? '' : al.artistName, aw.cleanTitle(al.title)].filter(Boolean).join(' '));
      if (words && words.trim()) pickArtwork(key, words.trim());
    } else if (pick === 'file-art') {
      for (const id of al.trackIds) { const t = lib.tracks.get(id); if (t && overrides.art) delete overrides.art[trackKey(t)]; }
      await saveOverrides('Back to the artwork from the files.');
    } else if (/^c\d+$/.test(pick)) {
      const c = results[+pick.slice(1)];
      if (!c) return;
      toast('Downloading artwork…');
      try {
        const got = await aw.downloadChoice(c);
        if (!got) { alert("That cover couldn't be downloaded. Try another one."); return; }
        rememberAlbumArt(al, got.id, got.url);
        await saveOverrides('Artwork saved.');
      } catch {
        alert("Couldn't download the cover. Check your internet connection and try again.");
      }
    }
  });

  const photo = $('#artPhoto');
  photo.addEventListener('change', async () => {
    const file = photo.files[0];
    photo.value = '';
    artPickFor = null;
    closeSheet();
    if (!file) return;
    const id = await saveImageFile(file);
    if (!id) { alert("That picture couldn't be opened. Try a JPEG or PNG."); return; }
    rememberAlbumArt(al, id, null);
    await saveOverrides('Artwork saved.');
  });

  if (!navigator.onLine) return;
  aw.searchCovers(al, term).then((list) => {
    // best matches first, the rest in the order the catalogs gave them
    results = list.map((c, i) => ({ c, i, s: aw.matchScore(c, al) })).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.c);
    return results.length
      ? `<div class="art-choices">${results.map((c, i) => `<button class="art-choice" data-pick="c${i}">
          <img src="${esc(c.preview)}" alt="">
          <span class="ac-title">${esc(c.title)}</span>
          <span class="ac-sub">${esc([c.artist, c.year].filter(Boolean).join(' · '))}</span></button>`).join('')}</div>
        <p class="hint pad">Tap the right cover.</p>`
      : '<p class="hint pad">No covers found. Try different words, or choose a photo.</p>';
  }, () => "<p class=\"hint pad\">Couldn't reach the artwork services. Check your internet connection.</p>").then((html) => {
    const box = $('#artChoices');
    if (artPickFor !== key || !box) return;
    box.innerHTML = html;
    // MusicBrainz entries without a cover just disappear
    for (const img of box.querySelectorAll('img')) img.addEventListener('error', () => img.closest('.art-choice').remove());
  });
}

// "Get all missing artwork": one album at a time, slowly (Apple allows about 20 searches a minute).
let artJob = null;

async function getAllArtwork() {
  if (artJob && artJob.running) return;
  if (lyricsJob && lyricsJob.running) { alert('Lyrics are still downloading. Try again when they finish.'); return; }
  if (!navigator.onLine) { alert("You're offline. Connect to the internet (Wi-Fi is best) and try again."); return; }
  const missing = (await db.get('kv', 'artMissing')) || {};
  const todo = lib.albumList.filter((al) => !al.artId && !al.untitled && !(al.key in missing));
  if (!todo.length) {
    alert(lib.albumList.some((al) => !al.artId) ? "Every album without a cover has already been checked. Albums that weren't found can be tried again from Settings, or pick a cover on the album's page." : 'Every album already has artwork.');
    return;
  }
  const minutes = Math.max(1, Math.round(todo.length * 3.3 / 60));
  if (!confirm(`Look for covers for ${plural(todo.length, 'album')}?\n\nThis uses the internet, so make sure you're on Wi-Fi. It takes about ${plural(minutes, 'minute')} and runs while you use Encore; keep the app open. If it stops, run it again and it picks up where it left off.`)) return;
  artJob = { running: true, stop: false, done: 0, total: todo.length, found: 0, errors: 0 };
  let wake = null;
  try { wake = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
  updateArtJobUI();
  let unsaved = 0;
  for (let i = 0; i < todo.length; i++) {
    if (artJob.stop) break;
    const al = todo[i];
    let got = null;
    let busy = false; // MusicBrainz didn't answer, so try this album again next time
    try {
      const known = knownCoverUrl(al); // picked before, e.g. before restoring a backup
      if (known) { const id = await aw.downloadCover(known); if (id) got = { id, url: known }; }
      if (!got) {
        const c = aw.bestMatch(await aw.searchITunes(al, 10), al);
        if (c) got = await aw.downloadChoice(c);
        if (!got) {
          await wait(1100); // MusicBrainz asks for at most one search a second
          try {
            const m = aw.bestMatch(await aw.searchMusicBrainz(al, 6), al);
            if (m) got = await aw.downloadChoice(m);
          } catch { busy = navigator.onLine; if (!busy) throw new Error('offline'); }
        }
      }
      artJob.errors = 0;
    } catch (e) {
      artJob.errors++;
      if (!navigator.onLine || artJob.errors >= 3) { artJob.failed = true; break; }
      await wait(e.status === 403 || e.status === 429 ? 60000 : 5000); // asked to slow down
      i--; // try this album again
      continue;
    }
    if (got) {
      rememberAlbumArt(al, got.id, got.url);
      artJob.found++;
      unsaved++;
      if (unsaved >= 20) { await saveOverrides(); unsaved = 0; } // show covers as they arrive
      else await db.put('kv', overrides, 'overrides');
    } else if (!busy) {
      missing[al.key] = Date.now();
      await db.put('kv', missing, 'artMissing');
    }
    artJob.done++;
    updateArtJobUI();
    if (i < todo.length - 1 && !artJob.stop) await wait(3000);
  }
  try { await wake?.release(); } catch { /* ignore */ }
  artJob.running = false;
  if (unsaved) await saveOverrides();
  updateArtJobUI();
  toast(artJob.failed ? `Stopped: lost connection to the artwork services. Found ${plural(artJob.found, 'cover')} so far.`
    : `Done. Found ${plural(artJob.found, 'cover')}.`);
  setTimeout(() => { if (!artJob.running) jobBar.classList.remove('show'); }, 2500);
  if (page().view === 'settings') render();
}

function updateArtJobUI() {
  const j = artJob;
  if (!j) return;
  jobBar.innerHTML = j.running
    ? `<span>Getting artwork… ${j.done.toLocaleString()} / ${j.total.toLocaleString()} · ${j.found.toLocaleString()} found</span><button data-job="stop">${j.stop ? 'Stopping…' : 'Stop'}</button>`
    : `<span>Artwork: found ${j.found.toLocaleString()} of ${j.done.toLocaleString()} checked</span>`;
  jobBar.classList.add('show');
  const line = $('#artLine');
  if (line && j.running) line.textContent = `Checking ${j.done.toLocaleString()} of ${j.total.toLocaleString()}…`;
}

// ---------- fixing the library by hand ----------
// Everything here is saved in `overrides` (and so in backups):
//   tracks[srcKey]   — edited song details        artistMerge[fromKey] = intoKey
//   artistNames[key] — renamed artists             shows[albumTitleKey] = true | false

const EDIT_FIELDS = ['title', 'artist', 'albumArtist', 'album', 'trackNo', 'discNo', 'year', 'genre'];

async function saveOverrides(message) {
  await db.put('kv', overrides, 'overrides');
  await reloadLibrary();
  if (message) toast(message);
}

function editSong(id) {
  const t = lib.tracks.get(id);
  if (!t) return;
  const field = (f, label, type = 'text') => `<label class="ed-field"><span>${label}</span><input data-f="${f}" type="${type}" ${type === 'number' ? 'inputmode="numeric" min="0"' : ''} value="${esc(t[f] ?? '')}" autocomplete="off" autocorrect="off"></label>`;
  openSheet(`
    <div class="sheet-title">Edit song details</div>
    <div class="sheet-group ed-form">
      ${field('title', 'Title')}${field('artist', 'Artist')}${field('album', 'Album')}${field('albumArtist', 'Album artist')}
      <div class="ed-row">${field('trackNo', 'Track', 'number')}${field('discNo', 'Disc', 'number')}${field('year', 'Year')}</div>
      ${field('genre', 'Genre')}
      <p class="hint ed-note">Changes Encore's copy only. The file in your foobar folder isn't touched.</p>
    </div>
    <div class="sheet-group">
      <button class="sheet-item" data-pick="save">${icons.edit}<span>Save</span></button>
      ${t.orig ? `<button class="sheet-item" data-pick="reset">${icons.sync}<span>Undo my edits</span></button>` : ''}
    </div>
    <div class="sheet-group"><button class="sheet-item cancel" data-pick="cancel">Cancel</button></div>`, async (pick) => {
    const key = t.srcKey || sourceKey(t.fileName, t.size);
    overrides.tracks ||= {};
    if (pick === 'reset') { delete overrides.tracks[key]; await saveOverrides('Back to the details from the file.'); return; }
    if (pick !== 'save') return;
    const orig = t.orig || Object.fromEntries(EDIT_FIELDS.map((f) => [f, t[f]]));
    const changes = {};
    for (const input of sheet.querySelectorAll('[data-f]')) {
      const f = input.dataset.f;
      let v = input.value.trim();
      if (f === 'trackNo' || f === 'discNo') v = parseInt(v, 10) || 0;
      if (String(v) !== String(orig[f] ?? '')) changes[f] = v;
    }
    if (Object.keys(changes).length) overrides.tracks[key] = changes; else delete overrides.tracks[key];
    await saveOverrides('Song details saved.');
  });
  // Typing in the fields shouldn't trigger press-and-hold or close the sheet.
  sheet.querySelector('input')?.focus({ preventScroll: true });
}

// Edit the album title / album artist / year / genre for every song on an album at once.
function editAlbum(key) {
  const al = lib.albums.get(key);
  if (!al) return;
  const field = (f, label, value) => `<label class="ed-field"><span>${label}</span><input data-f="${f}" value="${esc(value ?? '')}" autocomplete="off" autocorrect="off"></label>`;
  const first = lib.tracks.get(al.trackIds[0]);
  openSheet(`
    <div class="sheet-title">Edit album details</div>
    <div class="sheet-group ed-form">
      ${field('album', 'Album', al.untitled ? '' : al.title)}${field('albumArtist', 'Album artist', first.albumArtist || al.artistName)}
      <div class="ed-row">${field('year', 'Year', al.year)}${field('genre', 'Genre', al.genre)}</div>
      <p class="hint ed-note">Applies to all ${plural(al.trackIds.length, 'song')}. Your foobar files aren't touched.</p>
    </div>
    <div class="sheet-group"><button class="sheet-item" data-pick="save">${icons.edit}<span>Save</span></button></div>
    <div class="sheet-group"><button class="sheet-item cancel" data-pick="cancel">Cancel</button></div>`, async (pick) => {
    if (pick !== 'save') return;
    const vals = Object.fromEntries([...sheet.querySelectorAll('[data-f]')].map((i) => [i.dataset.f, i.value.trim()]));
    overrides.tracks ||= {};
    for (const id of al.trackIds) {
      const t = lib.tracks.get(id);
      const k = t.srcKey || sourceKey(t.fileName, t.size);
      const orig = t.orig || Object.fromEntries(EDIT_FIELDS.map((f) => [f, t[f]]));
      const changes = { ...(overrides.tracks[k] || {}) };
      for (const [f, v] of Object.entries(vals)) {
        if (f === 'albumArtist' && v === al.artistName && !orig.albumArtist) { delete changes[f]; continue; }
        if (String(v) !== String(orig[f] ?? '')) changes[f] = v; else delete changes[f];
      }
      if (Object.keys(changes).length) overrides.tracks[k] = changes; else delete overrides.tracks[k];
    }
    await saveOverrides('Album details saved.');
    const moved = lib.tracks.get(al.trackIds[0]);
    if (moved) goTo({ view: 'album', key: moved.albumKey });
  });
}

function toggleMusical(key) {
  const al = lib.albums.get(key);
  if (!al) return;
  overrides.shows ||= {};
  const makeShow = !al.show;
  if (makeShow === al.autoShow) delete overrides.shows[al.titleKey]; else overrides.shows[al.titleKey] = makeShow;
  saveOverrides(makeShow ? `"${al.title}" is now a musical.` : `"${al.title}" is back with its artists.`).then(() => {
    const t = lib.tracks.get(al.trackIds[0]);
    if (t) goTo({ view: 'album', key: t.albumKey });
  });
}

async function renameArtist(key) {
  const a = lib.artists.get(key);
  if (!a) return;
  const name = prompt(`Rename "${a.name}" to:`, a.name);
  if (name === null) return;
  overrides.artistNames ||= {};
  if (!name.trim() || name.trim() === a.autoName) delete overrides.artistNames[key]; else overrides.artistNames[key] = name.trim();
  await saveOverrides(`Renamed to "${name.trim() || a.autoName}".`);
  render();
}

// Pick the artist to merge into, with a search box for big libraries.
function mergeArtist(key) {
  const a = lib.artists.get(key);
  if (!a) return;
  const others = lib.artistList.filter((x) => x.key !== key && !x.kind);
  const rows = (q) => {
    const n = (s) => s.toLowerCase();
    const list = q ? others.filter((x) => n(x.name).includes(n(q))) : others;
    return list.slice(0, 60).map((x) => `<button class="sheet-item" data-pick="${esc(x.key)}">${artTag(x.artId, 'sm round')}<span>${esc(x.name)}</span><small>${x.trackIds.length}</small></button>`).join('')
      || '<p class="hint pad">No matching artists.</p>';
  };
  openSheet(`
    <div class="sheet-title">Merge "${esc(a.name)}" into…</div>
    <div class="sheet-group"><div class="search-box in-sheet">${icons.search}<input id="mergeSearch" type="search" placeholder="Find an artist" autocomplete="off"></div>
      <div id="mergeList">${rows('')}</div></div>
    <div class="sheet-group"><button class="sheet-item cancel" data-pick="cancel">Cancel</button></div>`, async (pick) => {
    if (pick === 'cancel') return;
    const into = lib.artists.get(pick);
    if (!into || !confirm(`Show everything by "${a.name}" under "${into.name}"? You can undo this in Settings.`)) return;
    overrides.artistMerge ||= {};
    overrides.artistMerge[key] = pick;
    overrides.mergeLabels ||= {};
    overrides.mergeLabels[key] = a.name; // for showing the merge in Settings
    await saveOverrides(`Merged into "${into.name}".`);
    goTo({ view: 'artist', key: mergedKey(pick, overrides.artistMerge) });
  });
  hydrateArtIn(sheet);
  const input = $('#mergeSearch');
  input.addEventListener('input', () => { $('#mergeList').innerHTML = rows(input.value.trim()); hydrateArtIn(sheet); });
}

// Settings: list of fixes with undo buttons.
function fixesPanel() {
  const merges = Object.entries(overrides.artistMerge || {});
  const names = Object.entries(overrides.artistNames || {});
  const edits = Object.keys(overrides.tracks || {}).length;
  const shows = Object.keys(overrides.shows || {}).length;
  const artAlbums = new Set([...lib.tracks.values()].filter((t) => t.fileArtId !== undefined).map((t) => t.albumKey)).size;
  const nameOf = (k) => (lib.artists.get(k) || {}).name || k.replace(/^ar:/, '');
  if (!merges.length && !names.length && !edits && !shows && !artAlbums) return '';
  return `<div class="panel">
    <h2>Your library fixes</h2>
    ${merges.map(([from, into]) => `<div class="fix-row"><span>Merged <b>${esc((overrides.mergeLabels || {})[from] || from.replace(/^ar:/, ''))}</b> into <b>${esc(nameOf(into))}</b></span><button class="link-btn" data-act="undo-merge" data-key="${esc(from)}">Undo</button></div>`).join('')}
    ${names.map(([k, n]) => `<div class="fix-row"><span>Renamed to <b>${esc(n)}</b></span><button class="link-btn" data-act="undo-rename" data-key="${esc(k)}">Undo</button></div>`).join('')}
    ${edits ? `<div class="fix-row"><span>${plural(edits, 'song')} with edited details</span><button class="link-btn" data-act="undo-edits">Undo all</button></div>` : ''}
    ${shows ? `<div class="fix-row"><span>${plural(shows, 'album')} marked or unmarked as musicals</span><button class="link-btn" data-act="undo-shows">Undo all</button></div>` : ''}
    ${artAlbums ? `<div class="fix-row"><span>${plural(artAlbums, 'album')} with new artwork</span><button class="link-btn" data-act="undo-art">Undo all</button></div>` : ''}
  </div>`;
}

// ---------- deleting from Encore ----------

let deletedKeys = [];

async function deleteFromEncore(ids, what) {
  const tracks = ids.map((id) => lib.tracks.get(id)).filter(Boolean);
  if (!tracks.length) return;
  const bytes = tracks.reduce((s, t) => s + (t.size || 0), 0);
  const msg = `Delete ${what}${tracks.length > 1 ? ` (${plural(tracks.length, 'song')})` : ''} from Encore? This frees ${fmtBytes(bytes)}.\n\n`
    + 'The original file in your foobar folder isn\'t touched, and Sync won\'t bring it back.';
  if (!confirm(msg)) return;
  await db.deleteTracks(tracks.map((t) => t.id));
  deletedKeys = [...new Set([...deletedKeys, ...tracks.map((t) => t.srcKey || sourceKey(t.fileName, t.size))])];
  await db.put('kv', deletedKeys, 'deletedKeys');
  await reloadLibrary();
  const valid = new Set(lib.tracks.keys());
  await pl.dropMissingTracks(valid);
  player.forget(valid);
  // Remove album art nothing uses anymore.
  const used = new Set([...lib.tracks.values()].flatMap((t) => [t.artId, t.fileArtId]).filter(Boolean));
  const unused = (await db.keys('art')).filter((k) => !used.has(k));
  await db.deleteKeys('art', unused);
  for (const k of unused) { const u = thumbUrls.get(k); if (u) URL.revokeObjectURL(u); thumbUrls.delete(k); thumbJobs.delete(k); }
  render();
  toast(`Deleted ${what}.`);
}

// ---------- taps ----------

document.addEventListener('pointerdown', () => player.unlock(), { capture: true, once: true });

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const list = page().list || [];
  const label = titleOf(page()); // shown as "Continue Playing from …" in Up Next
  switch (act) {
    case 'back': back(); break;
    case 'settings': if (page().view !== 'settings') push({ view: 'settings' }); break;
    case 'artist': openArtist(el.dataset.key); break;
    case 'album': goTo({ view: 'album', key: el.dataset.key }); break;
    case 'menu': { const row = el.closest('[data-menu]'); if (row) openMenuFor(row); break; }
    case 'playlist': goTo({ view: 'playlist', key: el.dataset.key }); break;
    case 'new-playlist': newPlaylist(); break;
    case 'pl-edit': page().editing = !page().editing; render(); break;
    case 'pl-rename': renamePlaylist(page().key); break;
    case 'pl-delete': removePlaylist(page().key); break;
    case 'q-jump': if (el.closest('#content')) player.playList(list, +el.dataset.i, { label }); break; // editable playlist rows
    case 'backup-save': saveBackup(); break;
    case 'lyrics-all': getAllLyrics(); break;
    case 'edit-album': editAlbum(el.dataset.key); break;
    case 'toggle-musical': toggleMusical(el.dataset.key); break;
    case 'rename-artist': renameArtist(el.dataset.key); break;
    case 'merge-artist': mergeArtist(el.dataset.key); break;
    case 'undo-merge': delete overrides.artistMerge[el.dataset.key]; saveOverrides('Merge undone.'); break;
    case 'undo-rename': delete overrides.artistNames[el.dataset.key]; saveOverrides('Name restored.'); break;
    case 'undo-edits': if (confirm('Undo all your song detail edits?')) { overrides.tracks = {}; saveOverrides('Song details restored from the files.'); } break;
    case 'undo-shows': overrides.shows = {}; saveOverrides('Musical marks undone.'); break;
    case 'diag-jump': if (player.current) player.seek(player.position + 30); break;
    case 'diag-mode': {
      setLoadMode(loadMode() === 'memory' ? 'stored' : 'memory');
      if (player.current) player.load(!player.audio.paused, player.position); // reload the song the new way
      toast(`Loading mode: ${loadMode() === 'memory' ? 'copy in memory' : 'straight from storage'}.`);
      break;
    }
    case 'lyrics-retry': ly.clearMissing().then(() => { render(); getAllLyrics(); }); break;
    case 'stat-period': page().period = el.dataset.period; page().restore = content.scrollTop; render(); break;
    case 'see-all': push({ view: 'statlist', type: el.dataset.type, period: page().period }); break;
    case 'wrapped': openWrapped(+el.dataset.year); break;
    case 'allow-deleted': deletedKeys = []; db.put('kv', [], 'deletedKeys').then(render); break;
    case 'open': push({ view: el.dataset.view }); break;
    case 'book': goTo({ view: 'book', key: el.dataset.key }); break;
    case 'book-resume': resumeBook(page().key); break;
    case 'book-reset': setBookSpot(page().key, null); render(); break;
    case 'move-book': setAlbumKind(el.dataset.key, 'book'); break;
    case 'move-music': setAlbumKind(el.dataset.key, 'music'); break;
    case 'move-artist-books': moveArtistToBooks(el.dataset.key); break;
    case 'play': if (el.closest('#content')) player.playList(list, +el.dataset.i, { label }); break;
    case 'play-all': player.playList(list, 0, { label }); break;
    case 'shuffle-all': player.playList(list, -1, { shuffle: true, label }); break;
    case 'zoom-art': openZoom(el.dataset.art); break;
    case 'get-art': pickArtwork(el.dataset.key); break;
    case 'art-all': getAllArtwork(); break;
    case 'art-retry': db.put('kv', {}, 'artMissing').then(() => { render(); getAllArtwork(); }); break;
    case 'undo-art': if (confirm('Go back to the artwork from the files for every album you changed?')) { overrides.art = {}; saveOverrides('Artwork changes undone.'); } break;
    case 'wipe': wipeLibrary(); break;
  }
});

// Open an artist/album page, unless it's already the page on screen.
function goTo(p) {
  const cur = page();
  if (cur.view === p.view && cur.key === p.key) return;
  push(p);
}

$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) switchTab(b.dataset.tab); });

mini.addEventListener('click', (e) => {
  if (e.target.closest('#miniPlay')) { player.toggle(); return; }
  if (e.target.closest('#miniNext')) { player.next(); return; }
  openNowPlaying();
});

$('#npClose').addEventListener('click', closeNowPlaying);
$('#npPlay').addEventListener('click', () => player.toggle());
$('#npNext').addEventListener('click', () => player.next());
$('#npPrev').addEventListener('click', () => player.prev());
$('#npShuffle').addEventListener('click', () => player.toggleShuffle());
$('#npRepeat').addEventListener('click', () => player.cycleRepeat());
$('#npBack').addEventListener('click', () => player.skip(-15));
$('#npFwd').addEventListener('click', () => player.skip(15));
$('#npArt').addEventListener('click', () => openZoom(player.current?.art));
$('#npQueue').addEventListener('click', openUpNext);
$('#npLyrics').addEventListener('click', openLyrics);
$('#npMore').addEventListener('click', () => { const t = player.current; if (t && !t.isBook) openMenu('song', t.id); });
$('#npAlbum').addEventListener('click', (e) => { const k = e.currentTarget.dataset.key; if (k) { closeNowPlaying(); goTo({ view: 'album', key: k }); } });
$('#zoomClose').addEventListener('click', closeZoom);

const seek = $('#npSeek');
seek.addEventListener('input', () => {
  scrubbing = true;
  const dur = +seek.max || 0;
  const v = +seek.value;
  seek.style.setProperty('--pct', (dur ? (v / dur) * 100 : 0) + '%');
  $('#npPos').textContent = fmtTime(v);
  $('#npRemain').textContent = '-' + fmtTime(Math.max(0, dur - v));
});
seek.addEventListener('change', () => { player.seek(+seek.value); scrubbing = false; renderTime(); });

player.addEventListener('change', () => { renderPlayer(); renderTime(); renderUpNext(); updateLyricsButton(); renderLyrics(); });
player.addEventListener('time', () => syncLyrics());
// Backup clock: while Now Playing or lyrics are open, refresh the bar and lyrics 4× a second
// even if iOS is slow to report time changes.
setInterval(() => {
  if (!player.current || player.audio.paused) return;
  if (np.classList.contains('open') || lyricsEl.classList.contains('open')) { renderTime(); syncLyrics(); }
}, 250);
player.addEventListener('state', () => { const b = lyricsEl.querySelector('[data-ly="play"]'); if (b) b.innerHTML = player.playing ? icons.pause : icons.play; });
player.addEventListener('queue', renderUpNext);
player.addEventListener('state', () => { renderPlayState(); renderModes(); });
player.addEventListener('time', renderTime);
player.addEventListener('error', () => toast(`Couldn't play "${player.current?.title || 'this song'}". Skipping it.`, () => player.next()));

function toast(text, after) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.classList.remove('show'); if (after) after(); }, 2500);
}

// ---------- offline support & updates ----------

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const offer = (worker) => {
      const bar = $('#updateBar');
      bar.innerHTML = '<span>A new version of Encore is ready.</span><button>Update</button>';
      bar.classList.add('show');
      bar.querySelector('button').onclick = () => { updateRequested = true; worker.postMessage('skipWaiting'); };
    };
    if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); });
    });
    // check for a newer version whenever the app comes back to the foreground with internet
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine) reg.update().catch(() => {}); });
  }).catch((err) => console.warn('Offline support unavailable', err));
  // Reload only when the user tapped Update — not when offline support is first installed.
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (updateRequested) { updateRequested = false; location.reload(); } });
}
let updateRequested = false;

// ---------- start ----------

async function start() {
  $('#tabs').innerHTML = TABS.map((t) => `<button data-tab="${t.id}">${icons[t.id]}<span>${t.label}</span></button>`).join('');
  $('#miniNext').innerHTML = icons.next;
  $('#npClose').innerHTML = icons.down;
  $('#npPrev').innerHTML = icons.prev;
  $('#npNext').innerHTML = icons.next;
  $('#npShuffle').innerHTML = icons.shuffle;
  $('#npQueue').innerHTML = icons.queue;
  $('#npLyrics').innerHTML = icons.lyrics;
  $('#npMore').innerHTML = icons.more;
  $('#npBack').innerHTML = icons.back15;
  $('#npFwd').innerHTML = icons.fwd15;
  $('#zoomClose').innerHTML = icons.close;
  checkShortWindow();
  window.addEventListener('resize', checkShortWindow);
  bindSheetDrag();
  bindZoomGestures();
  try {
    await reloadLibrary();
    player.restore();
    refreshLyricsSet();
  } catch (err) {
    console.error(err);
    content.innerHTML = `<div class="empty"><h2>Encore couldn't open its storage</h2><p>${esc(err.message || err)}</p></div>`;
  }
  registerServiceWorker();
}

start();
