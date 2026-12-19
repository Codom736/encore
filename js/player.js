// player.js — plays songs, keeps the play order, and talks to the lock screen / car controls.
//
// One <audio> element plays everything. iOS keeps a single element playing in the background
// reliably, and swapping its source when a song ends works with the screen off.
//
// What plays next comes from two lists, like Apple Music:
//   • upNext  — "Playing Next": songs you added with Play Next / Play Last. These go first.
//   • queue   — "Continue Playing": the album, artist, playlist or song list you started.
//               index points at the last song played from it.
// Starting a different album replaces `queue` but keeps your `upNext` songs.

import * as db from './db.js';

const STATE_KEY = 'encore.player';
// A tiny silent WAV. Playing it on the first tap "unlocks" audio on iOS so later
// songs can start without another tap (for example after an async file load).
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

export class Player extends EventTarget {
  constructor(audio, getLibrary) {
    super();
    this.audio = audio;
    this.lib = getLibrary;
    this.queue = [];        // "Continue Playing" track ids, in play order
    this.original = [];     // the same list before shuffling
    this.index = -1;        // position in queue of the last song played from it
    this.upNext = [];       // "Playing Next" track ids
    this.nowId = null;      // the song loaded right now
    this.fromUpNext = false;// true when the current song came from upNext
    this.context = '';      // name of what's playing, e.g. an album title
    this.shuffle = false;
    this.repeat = 'off';    // 'off' | 'all' | 'one'
    this.objectUrl = null;
    this.loadToken = 0;
    this.unlocked = false;
    this.listen = { trackId: null, ms: 0, counted: false, lastTime: 0, pendingMs: 0 };
    this.bindAudio();
    this.bindMediaSession();
  }

  get current() { return this.nowId ? this.lib().tracks.get(this.nowId) || null : null; }
  get playing() { return !!this.objectUrl && !this.audio.paused && !this.audio.ended; }
  // The rest of the album/playlist after the current point.
  get continuing() { return this.queue.slice(this.index + 1); }

  emit(type) { this.dispatchEvent(new Event(type)); }
  changed() { this.save(); this.emit('queue'); }

  // Call from the first user tap so audio is allowed to start later without another tap.
  unlock() {
    if (this.unlocked) return;
    this.unlocked = true;
    if (!this.audio.src) {
      this.audio.src = SILENCE;
      this.audio.play().then(() => this.audio.pause()).catch(() => {});
    }
  }

  // ---------- starting playback ----------

  playList(ids, startIndex = 0, { shuffle = false, resumeAt = 0, label = '' } = {}) {
    if (!ids.length) return;
    this.original = ids.slice();
    this.shuffle = shuffle;
    this.context = label;
    if (shuffle) {
      const first = startIndex >= 0 ? ids[startIndex] : null;
      const rest = first ? ids.filter((_, i) => i !== startIndex) : ids;
      this.queue = first ? [first, ...shuffled(rest)] : shuffled(ids);
      this.index = 0;
    } else {
      this.queue = ids.slice();
      this.index = Math.min(Math.max(0, startIndex), ids.length - 1);
    }
    this.nowId = this.queue[this.index];
    this.fromUpNext = false;
    this.load(true, resumeAt);
    this.emit('queue');
  }

  // Play Next: right after the current song (before anything queued earlier).
  playNext(ids, label = '') {
    if (!ids.length) return;
    if (!this.current) { this.playList(ids, 0, { label }); return; }
    this.upNext.unshift(...ids);
    this.changed();
  }

  // Play Last: after everything already in Playing Next.
  playLast(ids, label = '') {
    if (!ids.length) return;
    if (!this.current) { this.playList(ids, 0, { label }); return; }
    this.upNext.push(...ids);
    this.changed();
  }

  async load(autoplay, resumeAt = 0) {
    const track = this.current;
    this.saveBookSpot();
    this.finishListen();
    this.loaded = null;
    this.pendingResume = null;
    this.audio.muted = false;
    if (!track) { this.emit('change'); return; }
    const token = ++this.loadToken;
    this.emit('change');
    const stored = await db.get('audio', track.id);
    if (token !== this.loadToken) return; // another song was picked meanwhile
    if (!stored) { console.warn('Missing audio for', track.title); this.next(); return; }
    // On iPhone, a song played straight from storage can act like a radio stream: it plays,
    // but reports no position and ignores jumps. Copying the one playing song into memory
    // gives iOS an ordinary, fully seekable file.
    const mode = loadMode();
    let src = stored;
    const type = stored.type || track.mime || 'audio/mpeg';
    if (mode === 'memory') {
      const bytes = await stored.arrayBuffer();
      if (token !== this.loadToken) return;
      src = new Blob([bytes], { type });
    } else if (!stored.type) src = new Blob([stored], { type });
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = URL.createObjectURL(src);
    this.loadInfo = { mode, type: src.type, size: src.size };
    this.audio.src = this.objectUrl;
    this.loaded = track;
    this.listen = { trackId: track.id, isBook: !!track.isBook, ms: 0, counted: false, lastTime: resumeAt, pendingMs: 0 };
    if ('mediaSession' in navigator) this.applyMediaHandlers();
    // Starting partway in (after reopening the app, or resuming a book): iOS accepts a jump
    // made before the song is actually playing, reports the new time, then plays from the
    // start anyway — and the time bar stays wrong for the rest of the song. So remember the
    // spot, and jump only once the song is really playing, muted for that first instant.
    if (resumeAt > 0.5) {
      this.pendingResume = resumeAt;
      this.audio.muted = true;
      const resume = () => {
        if (token !== this.loadToken) return;
        const target = this.pendingResume;
        this.pendingResume = null;
        const unmute = () => { if (token === this.loadToken) this.audio.muted = false; };
        if (target == null) { unmute(); return; }
        // Unmute on whichever comes first: iOS confirming the jump, or the song reporting any
        // progress at all. (Not a timer: with the screen locked iOS barely runs timers, which
        // once left a song playing silently.)
        this.audio.addEventListener('seeked', unmute, { once: true });
        let ticks = 0;
        const onTick = () => {
          ticks++;
          if (Math.abs(this.audio.currentTime - target) < 3 || ticks >= 5) { unmute(); this.audio.removeEventListener('timeupdate', onTick); }
        };
        this.audio.addEventListener('timeupdate', onTick);
        setTimeout(unmute, 1500);
        this.seekNow(target);
      };
      this.audio.addEventListener('playing', resume, { once: true });
      this.emit('time'); // show the saved spot on the time bar right away
    }
    this.updateMediaSession();
    if (autoplay) this.audio.play().catch((err) => { console.warn('Play was blocked', err); this.emit('state'); });
    this.save();
  }

  // ---------- controls ----------

  toggle() {
    if (!this.current) return;
    if (this.audio.paused) this.play(); else this.audio.pause();
  }
  play() {
    if (!this.current) return;
    if (!this.objectUrl) { this.load(true, this.position); return; }
    this.audio.play().catch(() => this.emit('state'));
  }
  pause() { this.audio.pause(); }

  next(fromEnded = false) {
    if (this.upNext.length) {
      this.nowId = this.upNext.shift();
      this.fromUpNext = true;
      this.load(true);
      this.emit('queue');
      return;
    }
    if (!this.queue.length) { if (!fromEnded) return; this.audio.currentTime = 0; return; }
    if (this.index < this.queue.length - 1) this.index++;
    else if (this.repeat === 'all' || !fromEnded) this.index = 0;
    else { // reached the end with repeat off: stop, ready on the first song
      this.index = 0;
      this.nowId = this.queue[0];
      this.fromUpNext = false;
      this.load(false);
      this.emit('queue');
      return;
    }
    this.nowId = this.queue[this.index];
    this.fromUpNext = false;
    this.load(true);
    this.emit('queue');
  }

  prev() {
    if (!this.current) return;
    const restart = () => {
      if (this.pendingResume != null) { this.pendingResume = 0; this.emit('time'); }
      else this.audio.currentTime = 0;
      this.play();
    };
    if (this.position > 3) { restart(); return; }
    if (this.fromUpNext) {
      // Step back out of the queued song to the album song that was playing before it.
      if (this.index >= 0 && this.queue[this.index]) {
        this.upNext.unshift(this.nowId);
        this.nowId = this.queue[this.index];
        this.fromUpNext = false;
        this.load(true);
        this.emit('queue');
      } else restart();
      return;
    }
    if (this.index > 0) {
      this.index--;
      this.nowId = this.queue[this.index];
      this.load(true);
      this.emit('queue');
    } else restart();
  }

  // Where the song is (or where it will start, if it's waiting to resume).
  get position() { return this.pendingResume != null ? this.pendingResume : (this.audio.currentTime || 0); }

  // Jump to a time. Before a resumed song starts, this just moves where it will start.
  seek(seconds) {
    if (!Number.isFinite(seconds)) return;
    if (this.pendingResume != null) {
      const dur = (this.current && this.current.duration) || Infinity;
      this.pendingResume = Math.max(0, Math.min(seconds, dur - 0.5));
      this.lastSeek = { target: this.pendingResume, from: this.pendingResume, result: null, error: null, waited: true };
      this.emit('time');
      this.save();
      return;
    }
    this.seekNow(seconds);
  }

  // If the song isn't ready to jump yet, do it as soon as it is.
  seekNow(seconds) {
    const a = this.audio;
    const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : null;
    const target = Math.max(0, dur ? Math.min(seconds, dur - 0.2) : seconds);
    const info = { target, from: a.currentTime || 0, result: null, error: null, waited: false };
    this.lastSeek = info;
    const apply = () => {
      try { a.currentTime = target; } catch (err) { info.error = err.message || String(err); }
    };
    if (a.readyState >= 1) apply();
    else { info.waited = true; a.addEventListener('loadedmetadata', apply, { once: true }); }
    this.listen.lastTime = target;
  }

  skip(seconds) {
    if (!this.current) return;
    this.seek(this.position + seconds);
    this.updatePosition();
  }

  toggleShuffle() {
    const cur = this.queue[this.index];
    this.shuffle = !this.shuffle;
    if (this.shuffle) {
      const rest = this.original.filter((id) => id !== cur);
      this.queue = cur ? [cur, ...shuffled(rest)] : shuffled(this.original);
      this.index = cur ? 0 : -1;
    } else {
      this.queue = this.original.slice();
      this.index = this.queue.indexOf(cur);
    }
    this.changed();
    this.emit('state');
  }

  cycleRepeat() {
    this.repeat = this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off';
    this.save();
    this.emit('state');
  }

  // ---------- editing Up Next ----------

  // Play a song from Playing Next right now (it leaves the list).
  jumpUpNext(i) {
    const [id] = this.upNext.splice(i, 1);
    if (!id) return;
    this.nowId = id;
    this.fromUpNext = true;
    this.load(true);
    this.emit('queue');
  }
  // Jump ahead in Continue Playing (songs in between are skipped, like Apple Music).
  jumpContinuing(i) {
    const target = this.index + 1 + i;
    if (target >= this.queue.length) return;
    this.index = target;
    this.nowId = this.queue[target];
    this.fromUpNext = false;
    this.load(true);
    this.emit('queue');
  }
  removeUpNext(i) { this.upNext.splice(i, 1); this.changed(); }
  moveUpNext(from, to) { move(this.upNext, from, to); this.changed(); }
  clearUpNext() { this.upNext = []; this.changed(); }
  removeContinuing(i) {
    const [id] = this.queue.splice(this.index + 1 + i, 1);
    const o = this.original.indexOf(id);
    if (o >= 0) this.original.splice(o, 1);
    this.changed();
  }
  moveContinuing(from, to) {
    const base = this.index + 1;
    move(this.queue, base + from, base + to);
    if (!this.shuffle) this.original = this.queue.slice();
    this.changed();
  }

  // Remove songs that no longer exist (after deleting music).
  forget(validIds) {
    const ctxCur = this.queue[this.index];
    this.queue = this.queue.filter((id) => validIds.has(id));
    this.original = this.original.filter((id) => validIds.has(id));
    this.upNext = this.upNext.filter((id) => validIds.has(id));
    this.index = this.queue.indexOf(ctxCur);
    if (this.nowId && !validIds.has(this.nowId)) {
      // The song that was playing was deleted: stop, and get the next one ready (paused).
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
      if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
      this.loaded = null;
      this.nowId = null;
      if (this.upNext.length) { this.nowId = this.upNext.shift(); this.fromUpNext = true; }
      else if (this.index + 1 < this.queue.length) { this.index++; this.nowId = this.queue[this.index]; this.fromUpNext = false; }
      if (this.nowId) this.load(false);
    }
    this.changed();
    this.emit('change');
  }

  // ---------- remembering where you were ----------

  save() {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify({
        queue: this.queue, original: this.original, index: this.index, upNext: this.upNext,
        nowId: this.nowId, fromUpNext: this.fromUpNext, context: this.context,
        shuffle: this.shuffle, repeat: this.repeat, time: this.position,
      }));
    } catch { /* storage full: not critical */ }
  }

  restore() {
    try {
      const s = JSON.parse(localStorage.getItem(STATE_KEY) || 'null');
      if (!s) return;
      const tracks = this.lib().tracks;
      const ok = (id) => tracks.has(id);
      const ctxCur = (s.queue || [])[s.index];
      this.queue = (s.queue || []).filter(ok);
      this.original = (s.original || []).filter(ok);
      this.upNext = (s.upNext || []).filter(ok);
      this.index = this.queue.indexOf(ctxCur);
      this.shuffle = !!s.shuffle;
      this.repeat = s.repeat || 'off';
      this.context = s.context || '';
      this.nowId = ok(s.nowId) ? s.nowId : (this.queue[this.index] || null); // older saves had no nowId
      this.fromUpNext = !!s.fromUpNext && this.nowId !== this.queue[this.index];
      if (this.nowId) this.load(false, s.time || 0);
    } catch { /* ignore a corrupted saved state */ }
  }

  // ---------- audio element events ----------

  bindAudio() {
    const a = this.audio;
    a.addEventListener('ended', () => {
      if (a.src === SILENCE) return;
      this.finishListen();
      const t = this.loaded;
      if (t && t.isBook && isLastChapter(this.lib(), t)) { // finished the whole book
        setBookSpot(t.albumKey, { trackId: t.id, time: 0, finished: true });
        this.loaded = null;
      }
      if (this.repeat === 'one') { a.currentTime = 0; a.play().catch(() => {}); return; }
      this.next(true);
    });
    const setState = (s) => { if ('mediaSession' in navigator) navigator.mediaSession.playbackState = s; };
    a.addEventListener('play', () => {
      if (this.pendingResume == null && a.muted) a.muted = false; // muted only while resuming
      setState('playing');
      this.emit('state');
    });
    a.addEventListener('playing', () => { if (this.pendingResume == null && a.muted) setTimeout(() => { if (this.pendingResume == null) a.muted = false; }, 0); });
    a.addEventListener('pause', () => { setState('paused'); this.save(); this.saveBookSpot(); this.flushListen(); this.emit('state'); });
    a.addEventListener('loadedmetadata', () => this.fixDuration());
    a.addEventListener('seeked', () => { if (this.lastSeek) this.lastSeek.result = a.currentTime; });
    this.timeUpdates = 0;
    let lastSave = 0;
    a.addEventListener('timeupdate', () => {
      this.timeUpdates++;
      try { this.trackListening(); } catch (err) { console.warn('Listening history', err); }
      this.emit('time');
      const now = Date.now();
      if (now - lastSave > 5000) { lastSave = now; this.save(); this.saveBookSpot(); this.updatePosition(); }
    });
    a.addEventListener('error', () => {
      if (!this.objectUrl || a.src === SILENCE) return;
      console.warn('Could not play', this.current && this.current.fileName);
      this.emit('error');
    });
    const flush = () => { this.save(); this.saveBookSpot(); this.flushListen(); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
    window.addEventListener('pagehide', flush);
  }

  // If the real length differs from what the tags said, correct it for library totals.
  fixDuration() {
    const t = this.current;
    const d = this.audio.duration;
    if (!t || !Number.isFinite(d) || Math.abs((t.duration || 0) - d) < 1.5) return;
    t.duration = d;
    db.put('tracks', storedTrack(t)).catch(() => {});
  }

  // ---------- audiobooks: each book remembers its own spot ----------

  saveBookSpot() {
    const t = this.loaded;
    if (!t || !t.isBook || this.audio.src === SILENCE || this.audio.ended) return;
    const time = this.position;
    const book = this.lib().albums.get(t.albumKey);
    if (time < 1 && book && book.trackIds[0] === t.id) return; // don't overwrite a saved spot with "start"
    setBookSpot(t.albumKey, { trackId: t.id, time, finished: false });
  }

  // ---------- listening history (used by the Stats page in a later phase) ----------

  trackListening() {
    const L = this.listen;
    if (!L.trackId || this.audio.paused) return;
    const now = this.audio.currentTime;
    const delta = now - L.lastTime;
    L.lastTime = now;
    if (delta <= 0 || delta > 2) return; // ignore seeks
    L.ms += delta * 1000;
    L.pendingMs += delta * 1000;
    const t = this.current;
    const need = Math.min(30000, ((t && t.duration) || 60) * 500);
    if (!L.counted && L.ms >= need && t) {
      L.counted = true;
      db.put('plays', { trackId: t.id, ts: Date.now(), title: t.title, artist: t.artist, album: t.album, artistKey: t.artistKey, book: !!t.isBook }).catch(() => {});
    }
    if (L.pendingMs > 15000) this.flushListen();
  }

  flushListen() {
    const L = this.listen;
    if (L.pendingMs < 1000) return;
    const ms = Math.round(L.pendingMs);
    L.pendingMs = 0;
    // Book listening is counted separately so it doesn't land in the music stats.
    db.addToCounter((L.isBook ? 'listen-book:' : 'listen:') + dayKey(new Date()), ms).catch(() => {});
  }

  finishListen() { this.flushListen(); }

  // ---------- lock screen, Control Center, car and headphone buttons ----------

  // Music: previous/next track buttons. iOS shows "skip seconds" buttons unless clearly told
  // otherwise, so the seek-skip handlers are switched off explicitly and everything is
  // re-applied each time playback starts (iOS reads them then).
  // Audiobooks: the opposite — skip back/forward 15 seconds instead of changing chapter.
  bindMediaSession() {
    if (!('mediaSession' in navigator)) return;
    this.applyMediaHandlers();
    this.audio.addEventListener('playing', () => this.applyMediaHandlers());
  }

  applyMediaHandlers() {
    const ms = navigator.mediaSession;
    const set = (action, fn) => { try { ms.setActionHandler(action, fn); } catch { /* unsupported action */ } };
    const book = !!(this.current && this.current.isBook);
    set('play', () => this.play());
    set('pause', () => this.pause());
    set('seekto', (e) => { this.seek(e.seekTime); this.updatePosition(); });
    if (book) {
      set('previoustrack', null);
      set('nexttrack', null);
      set('seekbackward', (e) => this.skip(-(e.seekOffset || 15)));
      set('seekforward', (e) => this.skip(e.seekOffset || 15));
    } else {
      set('seekforward', null);
      set('seekbackward', null);
      set('previoustrack', () => this.prev());
      set('nexttrack', () => this.next());
    }
  }

  async updateMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const t = this.current;
    if (!t) { navigator.mediaSession.metadata = null; return; }
    const meta = { title: t.title, artist: t.artist || t.primary, album: t.album || '' };
    navigator.mediaSession.metadata = new MediaMetadata(meta);
    if (t.art) {
      const art = await db.get('art', t.art);
      if (art && this.current === t) {
        const dataUrl = await blobToDataUrl(art.thumb);
        navigator.mediaSession.metadata = new MediaMetadata({ ...meta, artwork: [{ src: dataUrl, sizes: '300x300', type: 'image/jpeg' }] });
      }
    }
  }

  updatePosition() {
    const a = this.audio;
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    if (!Number.isFinite(a.duration) || a.duration <= 0) return;
    try {
      navigator.mediaSession.setPositionState({ duration: a.duration, position: Math.min(a.currentTime, a.duration), playbackRate: 1 });
    } catch { /* ignore */ }
  }
}

// How the playing song is handed to the audio player: 'memory' (a copy in memory, default on
// iPhone) or 'stored' (straight from storage, default elsewhere). Switchable in Settings.
const IS_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export function loadMode() { return localStorage.getItem('encore.loadMode') || (IS_IOS ? 'memory' : 'stored'); }
export function setLoadMode(m) { localStorage.setItem('encore.loadMode', m); }

// The track as saved in the database, without the fields the library adds when it loads.
export function storedTrack(t) {
  const { primary, owner, albumKey, art, artistKey, isBook, orig, ...stored } = t;
  return orig ? { ...stored, ...orig } : stored; // never save your edits over the file's own tags
}

function isLastChapter(lib, t) {
  const book = lib.albums.get(t.albumKey);
  return !!book && book.trackIds[book.trackIds.length - 1] === t.id;
}

function move(arr, from, to) {
  if (from === to || from < 0 || from >= arr.length) return;
  const [x] = arr.splice(from, 1);
  arr.splice(Math.max(0, Math.min(to, arr.length)), 0, x);
}

// Saved spot per audiobook: { trackId, time, finished, at }
const BOOKS_KEY = 'encore.books';
export function getBookSpots() {
  try { return JSON.parse(localStorage.getItem(BOOKS_KEY) || '{}'); } catch { return {}; }
}
export function saveBookSpots(all) {
  try { localStorage.setItem(BOOKS_KEY, JSON.stringify(all)); } catch { /* not critical */ }
}
export function setBookSpot(bookKey, spot) {
  const all = getBookSpots();
  if (spot === null) delete all[bookKey];
  else all[bookKey] = { ...spot, at: Date.now() };
  saveBookSpots(all);
}

function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function dayKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function blobToDataUrl(blob) {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => resolve('');
    r.readAsDataURL(blob);
  });
}
