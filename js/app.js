// app.js — Encore's screens: tabs, library pages, mini player, Now Playing, art zoom, import.

import * as db from './db.js';
import { buildLibrary, search, sortLetter } from './library.js';
import { importFiles, sourceKey } from './importer.js';
import { Player } from './player.js';
import { icons } from './icons.js';

const APP_VERSION = '1.0.0';

// ---------- state ----------

let lib = buildLibrary([]);
const player = new Player(document.getElementById('audio'), () => lib);
const TABS = [
  { id: 'artists', label: 'Artists' },
  { id: 'albums', label: 'Albums' },
  { id: 'songs', label: 'Songs' },
  { id: 'musicals', label: 'Musicals' },
  { id: 'search', label: 'Search' },
];
const stacks = Object.fromEntries(TABS.map((t) => [t.id, [{ view: t.id }]]));
let tab = 'artists';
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

  const views = { artists: viewArtists, albums: viewAlbums, songs: viewSongs, musicals: viewMusicals, search: viewSearch, artist: viewArtist, album: viewAlbum, settings: viewSettings };
  if (!lib.tracks.size && p.view !== 'settings') content.innerHTML = viewEmpty();
  else views[p.view](p);
  hydrateArt(content);
}

function titleOf(p) {
  if (p.view === 'artist') { const a = lib.artists.get(p.key); return a ? a.name : ''; }
  if (p.view === 'album') { const a = lib.albums.get(p.key); return a ? a.title : ''; }
  if (p.view === 'settings') return 'Library';
  return (TABS.find((t) => t.id === p.view) || {}).label || '';
}

// ---------- list building blocks ----------

const largeTitle = (text, extra = '') => `<h1 class="large-title">${esc(text)}${extra}</h1>`;

function songRow(t, i, { showArt = true, number = null, sub = null } = {}) {
  const playing = player.current && player.current.id === t.id;
  const lead = number !== null
    ? `<span class="track-no">${playing ? '<span class="eq"><i></i><i></i><i></i></span>' : number || ''}</span>`
    : showArt ? artTag(t.art, 'sm') : '';
  return `<div class="row song${playing ? ' now' : ''}" data-act="play" data-i="${i}">
    ${lead}
    <div class="row-text"><div class="row-title">${esc(t.title)}</div><div class="row-sub">${esc(sub ?? t.artist)}</div></div>
    ${number !== null ? `<span class="row-time">${fmtTime(t.duration)}</span>` : ''}
  </div>`;
}

function artistRow(a) {
  const sub = a.kind ? a.kind : plural(a.trackIds.length, 'song');
  return `<div class="row artist" data-act="artist" data-key="${esc(a.key)}">
    ${artTag(a.artId, 'sm round')}
    <div class="row-text"><div class="row-title">${esc(a.name)}</div><div class="row-sub">${a.kind ? `<span class="badge">${esc(sub)}</span>` : esc(sub)}</div></div>
    <span class="chev">${icons.back}</span>
  </div>`;
}

function albumCard(al, sub) {
  return `<div class="card" data-act="album" data-key="${esc(al.key)}">
    ${artTag(al.artId, 'card-art')}
    <div class="card-title">${esc(al.title)}</div>
    <div class="card-sub">${esc(sub ?? al.artistName)}</div>
  </div>`;
}

const playButtons = () => `<div class="play-buttons">
  <button class="pill" data-act="play-all">${icons.play}<span>Play</span></button>
  <button class="pill" data-act="shuffle-all">${icons.shuffle}<span>Shuffle</span></button>
</div>`;

// A list that only draws the rows on screen, so 5,000+ songs scroll smoothly.
const ROW_H = 60;
function virtualList(holder, items, renderRow, letters) {
  holder.style.height = items.length * ROW_H + 'px';
  let first = -1, last = -1;
  const draw = () => {
    const top = content.scrollTop - holder.offsetTop;
    const f = Math.max(0, Math.floor(top / ROW_H) - 8);
    const l = Math.min(items.length, Math.ceil((top + content.clientHeight) / ROW_H) + 8);
    if (f === first && l === last) return;
    first = f; last = l;
    let html = '';
    for (let i = f; i < l; i++) html += `<div class="vrow" style="transform:translateY(${i * ROW_H}px)">${renderRow(items[i], i)}</div>`;
    holder.innerHTML = html;
    hydrateArt(holder);
  };
  const redraw = () => { first = last = -1; draw(); };
  content.addEventListener('scroll', draw, { passive: true });
  window.addEventListener('resize', redraw);
  cleanup.push(() => { content.removeEventListener('scroll', draw); window.removeEventListener('resize', redraw); });
  draw();
  if (letters) alphabetScrubber(holder, items, letters);
  return redraw;
}

// The A–Z strip on the right edge, like the iPhone Music app.
function alphabetScrubber(holder, items, letterOf) {
  const firstIndex = new Map();
  items.forEach((it, i) => { const L = letterOf(it); if (!firstIndex.has(L)) firstIndex.set(L, i); });
  if (items.length < 30) return;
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
      if (firstIndex.has(all[k])) { content.scrollTop = holder.offsetTop + firstIndex.get(all[k]) * ROW_H - 8; return; }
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

function viewArtists(p) {
  content.innerHTML = largeTitle('Artists', `<span class="count">${lib.artistList.length.toLocaleString()}</span>`) + '<div class="vlist" id="vl"></div>';
  p.list = null;
  virtualList($('#vl'), lib.artistList, (a) => artistRow(a), (a) => sortLetter(a.name));
}

function viewAlbums() {
  content.innerHTML = largeTitle('Albums', `<span class="count">${lib.albumList.length.toLocaleString()}</span>`)
    + `<div class="grid">${lib.albumList.map((al) => albumCard(al)).join('')}</div>`;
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
    if (!r.artists.length && !r.albums.length && !r.songs.length) { results.innerHTML = `<p class="hint pad">No results for "${esc(searchText)}".</p>`; return; }
    results.innerHTML = (r.artists.length ? `<h2 class="section">Artists</h2>${r.artists.map(artistRow).join('')}` : '')
      + (r.albums.length ? `<h2 class="section">Albums</h2><div class="hscroll">${r.albums.map((al) => albumCard(al)).join('')}</div>` : '')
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
    <div class="hscroll">${albums.map((al) => {
      const mine = al.trackIds.filter((id) => lib.tracks.get(id).artistKey === a.key).length;
      return albumCard(al, [al.year, mine < al.trackIds.length ? plural(mine, 'song') : ''].filter(Boolean).join(' · ') || al.artistName);
    }).join('')}</div>
    <h2 class="section">Songs</h2>
    <div class="vlist" id="vl"></div>`;
  virtualList($('#vl'), a.trackIds, (id, i) => { const t = lib.tracks.get(id); return songRow(t, i, { sub: t.album }); });
}

function viewAlbum(p) {
  const al = lib.albums.get(p.key);
  if (!al) { back(); return; }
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
      <div class="zoomable" data-act="zoom-art" data-art="${al.artId || ''}">${artTag(al.artId, 'hero-sq')}</div>
      <h1 class="album-title">${esc(al.title)}</h1>
      <button class="album-artist" data-act="artist" data-key="${esc(artistKey)}">${esc(al.show || al.artistName)}</button>
      <div class="hint">${[al.showKind, al.show ? '' : al.genre, al.year].filter(Boolean).map(esc).join(' · ')}</div>
    </div>
    ${playButtons()}
    <div class="tracks">${rows}</div>
    <p class="hint pad">${plural(al.trackIds.length, 'song')}, ${fmtLong(al.duration)}</p>`;
}

// ---------- settings / import ----------

async function viewSettings() {
  const supportsFolder = 'webkitdirectory' in document.createElement('input');
  content.innerHTML = `
    ${largeTitle('Library')}
    <div class="panel">
      <h2>Add music</h2>
      <p class="hint">Pick songs from your foobar2000 folder (<b>On My iPhone → foobar2000</b>). Encore keeps its own copy, so it plays with no signal.</p>
      <label class="big-btn">${icons.plus}<span>Choose songs</span>
        <input type="file" id="pickFiles" multiple accept="audio/*,.mp3,.flac,.m4a,.aac,.wav" hidden></label>
      ${supportsFolder ? `<label class="big-btn secondary">${icons.folder}<span>Choose a whole folder</span>
        <input type="file" id="pickFolder" webkitdirectory multiple hidden></label>` : ''}
      <h2>Sync new songs</h2>
      <p class="hint">Added new songs to your foobar folder? Choose the same songs or folder again. Encore recognizes what it already has and copies only the new ones.</p>
    </div>
    <div class="panel" id="libStats">
      <h2>Your library</h2>
      <div class="stat-grid">
        <div><b>${lib.tracks.size.toLocaleString()}</b><span>songs</span></div>
        <div><b>${lib.albums.size.toLocaleString()}</b><span>albums</span></div>
        <div><b>${lib.artistList.filter((a) => !a.kind).length.toLocaleString()}</b><span>artists</span></div>
        <div><b>${lib.showList.length.toLocaleString()}</b><span>musicals &amp; soundtracks</span></div>
      </div>
      <p class="hint">${fmtLong(lib.totalDuration)} of music · ${fmtBytes(lib.totalBytes)}</p>
      <p class="hint" id="storageLine">Checking storage…</p>
    </div>
    <div class="panel">
      <h2>Start over</h2>
      <p class="hint">Removes every song from Encore (your foobar folder isn't touched). Your listening history is kept.</p>
      <button class="big-btn danger" data-act="wipe">${icons.trash}<span>Delete all music from Encore</span></button>
    </div>
    <p class="hint center pad">Encore ${APP_VERSION} · works offline</p>`;

  for (const id of ['pickFiles', 'pickFolder']) {
    const input = document.getElementById(id);
    if (input) input.addEventListener('change', () => {
      const files = [...input.files]; // copy now: clearing the input empties its live file list
      input.value = '';
      if (files.length) runImport(files);
    });
  }
  updateStorageLine();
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

  const known = new Set([...lib.tracks.values()].map((t) => t.srcKey || sourceKey(t.fileName, t.size)));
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
  for (const url of thumbUrls.values()) if (url) URL.revokeObjectURL(url);
  thumbUrls.clear();
  thumbJobs.clear();
  await reloadLibrary();
  player.forget(new Set());
}

async function reloadLibrary() {
  const all = await db.getAll('tracks');
  lib = buildLibrary(all);
  for (const id of TABS.map((t) => t.id)) {
    stacks[id] = stacks[id].filter((p) => (p.view !== 'artist' || lib.artists.has(p.key)) && (p.view !== 'album' || lib.albums.has(p.key)));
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
  $('#npAlbum').textContent = [t.album, t.year].filter(Boolean).join(' · ');
  $('#npAlbum').dataset.key = t.albumKey;
  renderPlayState();
  renderModes();
  if (npArtFor !== t.art) loadNowPlayingArt(t.art);
  // Highlight the playing song in any visible list.
  content.querySelectorAll('.row.song').forEach((row) => {
    const i = +row.dataset.i;
    const list = page().list;
    const isNow = list && list[i] === t.id;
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
  const pos = a.currentTime || 0;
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

// ---------- taps ----------

document.addEventListener('pointerdown', () => player.unlock(), { capture: true, once: true });

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const list = page().list || [];
  switch (act) {
    case 'back': back(); break;
    case 'settings': if (page().view !== 'settings') push({ view: 'settings' }); break;
    case 'artist': {
      const a = lib.artists.get(el.dataset.key);
      if (!a) break;
      closeNowPlaying();
      // A show with just one album opens straight to its songs.
      goTo(a.kind && a.albumKeys.length === 1 ? { view: 'album', key: a.albumKeys[0] } : { view: 'artist', key: a.key });
      break;
    }
    case 'album': goTo({ view: 'album', key: el.dataset.key }); break;
    case 'play': player.playList(list, +el.dataset.i); break;
    case 'play-all': player.playList(list, 0); break;
    case 'shuffle-all': player.playList(list, -1, { shuffle: true }); break;
    case 'zoom-art': openZoom(el.dataset.art); break;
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
$('#npArt').addEventListener('click', () => openZoom(player.current?.art));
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

player.addEventListener('change', renderPlayer);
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
  $('#zoomClose').innerHTML = icons.close;
  bindSheetDrag();
  bindZoomGestures();
  try {
    await reloadLibrary();
    player.restore();
  } catch (err) {
    console.error(err);
    content.innerHTML = `<div class="empty"><h2>Encore couldn't open its storage</h2><p>${esc(err.message || err)}</p></div>`;
  }
  registerServiceWorker();
}

start();
