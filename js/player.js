// player.js — plays songs, keeps the play order, and talks to the lock screen / car controls.
//
// One <audio> element plays everything. iOS keeps a single element playing in the background
// reliably, and swapping its source when a song ends works with the screen off.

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
    this.queue = [];        // track ids in play order
    this.original = [];     // order before shuffling
    this.index = -1;
    this.shuffle = false;
    this.repeat = 'off';    // 'off' | 'all' | 'one'
    this.objectUrl = null;
    this.loadToken = 0;
    this.unlocked = false;
    this.listen = { trackId: null, ms: 0, counted: false, lastTime: 0, pendingMs: 0 };
    this.bindAudio();
    this.bindMediaSession();
  }

  get current() { return this.index >= 0 ? this.lib().tracks.get(this.queue[this.index]) : null; }
  get playing() { return !!this.objectUrl && !this.audio.paused && !this.audio.ended; }

  emit(type) { this.dispatchEvent(new Event(type)); }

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

  playList(ids, startIndex = 0, { shuffle = false, resumeAt = 0 } = {}) {
    if (!ids.length) return;
    this.original = ids.slice();
    this.shuffle = shuffle;
    if (shuffle) {
      const first = startIndex >= 0 && !Number.isNaN(startIndex) ? ids[startIndex] : null;
      const rest = ids.filter((_, i) => i !== startIndex || first === null);
      this.queue = first ? [first, ...shuffled(rest)] : shuffled(ids);
      this.index = 0;
    } else {
      this.queue = ids.slice();
      this.index = Math.max(0, startIndex);
    }
    this.load(true, resumeAt);
  }

  async load(autoplay, resumeAt = 0) {
    const track = this.current;
    this.saveBookSpot();
    this.finishListen();
    this.loaded = null;
    if (!track) { this.emit('change'); return; }
    const token = ++this.loadToken;
    this.emit('change');
    const blob = await db.get('audio', track.id);
    if (token !== this.loadToken) return; // another song was picked meanwhile
    if (!blob) { console.warn('Missing audio for', track.title); this.next(); return; }
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = URL.createObjectURL(blob);
    this.audio.src = this.objectUrl;
    this.loaded = track;
    this.listen = { trackId: track.id, isBook: !!track.isBook, ms: 0, counted: false, lastTime: resumeAt, pendingMs: 0 };
    if ('mediaSession' in navigator) this.applyMediaHandlers();
    if (resumeAt) {
      const seek = () => { this.audio.currentTime = resumeAt; };
      this.audio.addEventListener('loadedmetadata', seek, { once: true });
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
    if (!this.objectUrl) { this.load(true, this.audio.currentTime || 0); return; }
    this.audio.play().catch(() => this.emit('state'));
  }
  pause() { this.audio.pause(); }

  next(fromEnded = false) {
    if (!this.queue.length) return;
    if (this.index < this.queue.length - 1) this.index++;
    else if (this.repeat === 'all' || !fromEnded) this.index = 0;
    else { // reached the end with repeat off: stop on the first song
      this.index = 0;
      this.load(false);
      return;
    }
    this.load(true);
  }

  prev() {
    if (!this.queue.length) return;
    if (this.audio.currentTime > 3 || this.index === 0) { this.audio.currentTime = 0; this.play(); return; }
    this.index--;
    this.load(true);
  }

  seek(seconds) {
    if (!Number.isFinite(seconds)) return;
    this.audio.currentTime = Math.max(0, Math.min(seconds, this.audio.duration || seconds));
    this.listen.lastTime = this.audio.currentTime;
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
      this.index = Math.max(0, this.queue.indexOf(cur));
    }
    this.save();
    this.emit('change');
  }

  cycleRepeat() {
    this.repeat = this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off';
    this.save();
    this.emit('state');
  }

  // Remove songs that no longer exist (after deleting music).
  forget(validIds) {
    const cur = this.queue[this.index];
    this.queue = this.queue.filter((id) => validIds.has(id));
    this.original = this.original.filter((id) => validIds.has(id));
    this.index = this.queue.indexOf(cur);
    if (this.index < 0) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
      if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
      this.queue = [];
      this.original = [];
    }
    this.save();
    this.emit('change');
  }

  // ---------- remembering where you were ----------

  save() {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify({
        queue: this.queue, original: this.original, index: this.index,
        shuffle: this.shuffle, repeat: this.repeat, time: this.audio.currentTime || 0,
      }));
    } catch { /* storage full: not critical */ }
  }

  restore() {
    try {
      const s = JSON.parse(localStorage.getItem(STATE_KEY) || 'null');
      if (!s) return;
      const tracks = this.lib().tracks;
      this.queue = (s.queue || []).filter((id) => tracks.has(id));
      this.original = (s.original || []).filter((id) => tracks.has(id));
      this.shuffle = !!s.shuffle;
      this.repeat = s.repeat || 'off';
      this.index = this.queue.indexOf((s.queue || [])[s.index]);
      if (this.index >= 0) this.load(false, s.time || 0);
    } catch { /* ignore a corrupted saved state */ }
  }

  // ---------- audio element events ----------

  bindAudio() {
    const a = this.audio;
    a.addEventListener('ended', () => {
      if (a.src === SILENCE) return;
      this.finishListen();
      const t = this.loaded;
      if (t && t.isBook && this.index === this.queue.length - 1) { // finished the whole book
        setBookSpot(t.albumKey, { trackId: t.id, time: 0, finished: true });
        this.loaded = null;
      }
      if (this.repeat === 'one') { a.currentTime = 0; a.play().catch(() => {}); return; }
      this.next(true);
    });
    const setState = (s) => { if ('mediaSession' in navigator) navigator.mediaSession.playbackState = s; };
    a.addEventListener('play', () => { setState('playing'); this.emit('state'); });
    a.addEventListener('pause', () => { setState('paused'); this.save(); this.saveBookSpot(); this.flushListen(); this.emit('state'); });
    a.addEventListener('loadedmetadata', () => this.fixDuration());
    let lastSave = 0;
    a.addEventListener('timeupdate', () => {
      this.trackListening();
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
    const { primary, owner, albumKey, art, artistKey, isBook, ...stored } = t;
    db.put('tracks', stored).catch(() => {});
  }

  // ---------- audiobooks: each book remembers its own spot ----------

  saveBookSpot() {
    const t = this.loaded;
    if (!t || !t.isBook || this.audio.src === SILENCE || this.audio.ended) return;
    const time = this.audio.currentTime || 0;
    if (time < 1 && this.index === 0) return; // don't overwrite a saved spot with "start"
    setBookSpot(t.albumKey, { trackId: t.id, time, finished: false });
  }

  skip(seconds) {
    if (!this.current) return;
    this.seek((this.audio.currentTime || 0) + seconds);
    this.updatePosition();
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

// Saved spot per audiobook: { trackId, time, finished, at }
const BOOKS_KEY = 'encore.books';
export function getBookSpots() {
  try { return JSON.parse(localStorage.getItem(BOOKS_KEY) || '{}'); } catch { return {}; }
}
export function setBookSpot(bookKey, spot) {
  const all = getBookSpots();
  if (spot === null) delete all[bookKey];
  else all[bookKey] = { ...spot, at: Date.now() };
  try { localStorage.setItem(BOOKS_KEY, JSON.stringify(all)); } catch { /* not critical */ }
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
