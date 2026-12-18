// tags.js — reads song info, album art, lyrics and length from MP3, FLAC and M4A files.
// Only the parts of the file that hold tags are read, so this stays fast on big libraries.

const latin1 = new TextDecoder('windows-1252');
const utf8 = new TextDecoder('utf-8');
const utf16le = new TextDecoder('utf-16le');
const utf16be = new TextDecoder('utf-16be');

export const GENRES = ('Blues|Classic Rock|Country|Dance|Disco|Funk|Grunge|Hip-Hop|Jazz|Metal|New Age|Oldies|Other|Pop|R&B|Rap|Reggae|Rock|Techno|Industrial|' +
  'Alternative|Ska|Death Metal|Pranks|Soundtrack|Euro-Techno|Ambient|Trip-Hop|Vocal|Jazz+Funk|Fusion|Trance|Classical|Instrumental|Acid|House|Game|' +
  'Sound Clip|Gospel|Noise|Alternative Rock|Bass|Soul|Punk|Space|Meditative|Instrumental Pop|Instrumental Rock|Ethnic|Gothic|Darkwave|Techno-Industrial|' +
  'Electronic|Pop-Folk|Eurodance|Dream|Southern Rock|Comedy|Cult|Gangsta|Top 40|Christian Rap|Pop-Funk|Jungle|Native American|Cabaret|New Wave|' +
  'Psychedelic|Rave|Showtunes|Trailer|Lo-Fi|Tribal|Acid Punk|Acid Jazz|Polka|Retro|Musical|Rock & Roll|Hard Rock|Folk|Folk-Rock|National Folk|Swing|' +
  'Fast Fusion|Bebop|Latin|Revival|Celtic|Bluegrass|Avantgarde|Gothic Rock|Progressive Rock|Psychedelic Rock|Symphonic Rock|Slow Rock|Big Band|Chorus|' +
  'Easy Listening|Acoustic|Humour|Speech|Chanson|Opera|Chamber Music|Sonata|Symphony|Booty Bass|Primus|Porn Groove|Satire|Slow Jam|Club|Tango|Samba|' +
  'Folklore|Ballad|Power Ballad|Rhythmic Soul|Freestyle|Duet|Punk Rock|Drum Solo|A Cappella|Euro-House|Dance Hall').split('|');

async function readBytes(file, start, length) {
  const end = Math.min(file.size, start + length);
  if (start < 0 || start >= end) return new Uint8Array(0);
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

const ascii = (b, s, n) => { let r = ''; for (let i = 0; i < n && s + i < b.length; i++) r += String.fromCharCode(b[s + i]); return r; };
const u32 = (b, i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const u32le = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const synchsafe = (b, i) => ((b[i] & 0x7f) << 21) | ((b[i + 1] & 0x7f) << 14) | ((b[i + 2] & 0x7f) << 7) | (b[i + 3] & 0x7f);

export async function readTags(file) {
  let raw = {};
  try {
    const head = await readBytes(file, 0, 16);
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (ascii(head, 0, 4) === 'fLaC') raw = await readFlac(file, 0);
    else if (ascii(head, 4, 4) === 'ftyp') raw = await readMp4(file);
    else if (ascii(head, 0, 3) === 'ID3') {
      const tagEnd = synchsafe(head, 6) + 10 + ((head[5] & 0x10) ? 10 : 0);
      const after = await readBytes(file, tagEnd, 4);
      raw = ascii(after, 0, 4) === 'fLaC' ? await readFlac(file, tagEnd) : await readMp3(file);
    } else if (ext === 'mp3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) raw = await readMp3(file);
  } catch (err) {
    console.warn('Could not read tags from', file.name, err);
  }
  return finish(raw);
}

function finish(o) {
  const s = (v) => (v == null ? '' : String(v)).replace(/﻿/g, '').replace(/\u0000+$/, '').replace(/\u0000/g, '/').trim();
  const [tn, tt] = s(o.track).split('/');
  const [dn] = s(o.disc).split('/');
  return {
    title: s(o.title),
    artist: s(o.artist),
    albumArtist: s(o.albumArtist),
    album: s(o.album),
    genre: cleanGenre(s(o.genre)),
    year: (s(o.year).match(/\d{4}/) || [''])[0],
    trackNo: parseInt(tn, 10) || 0,
    trackTotal: parseInt(tt, 10) || 0,
    discNo: parseInt(dn, 10) || 0,
    duration: Number.isFinite(o.duration) ? o.duration : 0,
    picture: o.picture || null,
    lyrics: s(o.lyrics),
  };
}

function cleanGenre(g) {
  if (!g) return '';
  g = g.split('/')[0].trim();
  const m = g.match(/^\((\d+)\)(.*)$/);
  if (m) return m[2].trim() || GENRES[+m[1]] || '';
  if (/^\d+$/.test(g)) return GENRES[+g] || '';
  return g;
}

function sniffImage(data, fallback) {
  if (data[0] === 0xff && data[1] === 0xd8) return 'image/jpeg';
  if (data[0] === 0x89 && data[1] === 0x50) return 'image/png';
  if (ascii(data, 0, 4) === 'RIFF' && ascii(data, 8, 4) === 'WEBP') return 'image/webp';
  if (ascii(data, 0, 3) === 'GIF') return 'image/gif';
  return fallback && fallback.includes('/') ? fallback : 'image/jpeg';
}

function pickPicture(out, pics) {
  const good = pics.filter((p) => p && p.data && p.data.length > 100);
  const pic = good.find((p) => p.type === 3) || good[0];
  if (pic) out.picture = { mime: sniffImage(pic.data, pic.mime), data: pic.data };
}

// ---------- MP3 (ID3v2.2 / 2.3 / 2.4 and ID3v1) ----------

async function readMp3(file) {
  const out = {};
  let audioStart = 0;
  const h = await readBytes(file, 0, 10);
  if (ascii(h, 0, 3) === 'ID3') {
    const ver = h[3], flags = h[5], size = synchsafe(h, 6);
    audioStart = 10 + size + ((flags & 0x10) ? 10 : 0);
    const body = await readBytes(file, 10, size);
    parseId3(body, ver, flags, out);
  }
  let hasV1 = false;
  if (file.size >= 128) {
    const t = await readBytes(file, file.size - 128, 128);
    if (ascii(t, 0, 3) === 'TAG') {
      hasV1 = true;
      const field = (a, n) => latin1.decode(t.subarray(a, a + n)).replace(/\u0000[\s\S]*$/, '').trim();
      out.title ||= field(3, 30);
      out.artist ||= field(33, 30);
      out.album ||= field(63, 30);
      out.year ||= field(93, 4);
      if (!out.track && t[125] === 0 && t[126]) out.track = String(t[126]);
      if (!out.genre && t[127] < GENRES.length) out.genre = String(t[127]);
    }
  }
  out.duration = await mp3Duration(file, audioStart, hasV1);
  return out;
}

function unsync(b) {
  const out = new Uint8Array(b.length);
  let j = 0;
  for (let i = 0; i < b.length; i++) {
    out[j++] = b[i];
    if (b[i] === 0xff && b[i + 1] === 0x00) i++;
  }
  return out.subarray(0, j);
}

function decodeText(enc, b) {
  if (enc === 0) return latin1.decode(b);
  if (enc === 3) return utf8.decode(b);
  if (enc === 2) return utf16be.decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return utf16be.decode(b.subarray(2));
  if (b[0] === 0xff && b[1] === 0xfe) return utf16le.decode(b.subarray(2));
  return utf16le.decode(b);
}

// Index of the null that ends a string starting at `start` (2 bytes wide for UTF-16).
function findTerminator(b, start, enc) {
  if (enc === 1 || enc === 2) {
    for (let i = start; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return i;
    return b.length;
  }
  const i = b.indexOf(0, start);
  return i < 0 ? b.length : i;
}

const ID3_TEXT = {
  TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TPE2: 'albumArtist', TP2: 'albumArtist',
  TALB: 'album', TAL: 'album', TCON: 'genre', TCO: 'genre', TRCK: 'track', TRK: 'track',
  TPOS: 'disc', TPA: 'disc', TYER: 'year', TYE: 'year', TDRC: 'year', TORY: 'year', TDOR: 'year',
};

function parseId3(body, ver, flags, out) {
  if (ver < 4 && (flags & 0x80)) body = unsync(body);
  let pos = 0;
  if ((flags & 0x40) && ver >= 3) pos = ver === 3 ? u32(body, 0) + 4 : synchsafe(body, 0);
  const idLen = ver === 2 ? 3 : 4;
  const hdrLen = ver === 2 ? 6 : 10;
  const idRx = ver === 2 ? /^[A-Z0-9]{3}$/ : /^[A-Z0-9]{4}$/;
  const pics = [];

  while (pos + hdrLen <= body.length) {
    const id = ascii(body, pos, idLen);
    if (!idRx.test(id)) break;
    let size;
    if (ver === 2) size = (body[pos + 3] << 16) | (body[pos + 4] << 8) | body[pos + 5];
    else if (ver === 4) {
      size = synchsafe(body, pos + 4);
      // Some taggers (old iTunes) wrote plain sizes in v2.4. If the synchsafe size
      // doesn't land on another frame but the plain one does, trust the plain one.
      const next = pos + hdrLen + size;
      if (next < body.length && body[next] !== 0 && !idRx.test(ascii(body, next, 4))) {
        const alt = u32(body, pos + 4);
        const next2 = pos + hdrLen + alt;
        if (next2 <= body.length && (next2 === body.length || body[next2] === 0 || idRx.test(ascii(body, next2, 4)))) size = alt;
      }
    } else size = u32(body, pos + 4);

    const fflags = ver === 2 ? 0 : (body[pos + 8] << 8) | body[pos + 9];
    let data = body.subarray(pos + hdrLen, pos + hdrLen + size);
    pos += hdrLen + size;
    if (size <= 0) continue;

    if (ver === 3) {
      if (fflags & 0x00c0) continue; // compressed or encrypted: skip
      if (fflags & 0x0020) data = data.subarray(1); // grouping byte
    } else if (ver === 4) {
      if (fflags & 0x000c) continue;
      if (fflags & 0x0040) data = data.subarray(1);
      if (fflags & 0x0001) data = data.subarray(4);
      if (fflags & 0x0002) data = unsync(data);
    }
    try { readId3Frame(id, data, out, pics); } catch { /* skip a broken frame, keep the rest */ }
  }
  pickPicture(out, pics);
}

function readId3Frame(id, data, out, pics) {
  const enc = data[0];
  const key = ID3_TEXT[id];
  if (key) {
    if (!out[key]) out[key] = decodeText(enc, data.subarray(1)).replace(/\u0000+$/, '');
    return;
  }
  if (id === 'APIC' || id === 'PIC') {
    let i, mime;
    if (id === 'PIC') {
      mime = { JPG: 'image/jpeg', PNG: 'image/png' }[ascii(data, 1, 3).toUpperCase()] || 'image/jpeg';
      i = 4;
    } else {
      const e = data.indexOf(0, 1);
      mime = latin1.decode(data.subarray(1, e)).toLowerCase();
      if (mime && !mime.includes('/')) mime = 'image/' + (mime === 'jpg' ? 'jpeg' : mime);
      i = e + 1;
    }
    const type = data[i++];
    const term = findTerminator(data, i, enc);
    i = term + (enc === 1 || enc === 2 ? 2 : 1);
    pics.push({ type, mime, data: data.subarray(i) });
    return;
  }
  if (id === 'USLT' || id === 'ULT') {
    const term = findTerminator(data, 4, enc);
    const text = decodeText(enc, data.subarray(term + (enc === 1 || enc === 2 ? 2 : 1)));
    if (!out.lyrics && text.trim()) out.lyrics = text;
    return;
  }
  if (id === 'TXXX' || id === 'TXX') {
    const term = findTerminator(data, 1, enc);
    const desc = decodeText(enc, data.subarray(1, term));
    const value = decodeText(enc, data.subarray(term + (enc === 1 || enc === 2 ? 2 : 1)));
    if (!out.lyrics && /^(un)?synced ?lyrics$|^lyrics$/i.test(desc.trim()) && value.trim()) out.lyrics = value;
  }
}

// ----- MP3 length: read the first audio frame, use the Xing/VBRI frame count if present -----

const BITRATES = {
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const SAMPLE_RATES = { 1: [44100, 48000, 32000], 2: [22050, 24000, 16000], 25: [11025, 12000, 8000] };

function frameHeader(b, i) {
  if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const vb = (b[i + 1] >> 3) & 3, lb = (b[i + 1] >> 1) & 3;
  const bri = b[i + 2] >> 4, sri = (b[i + 2] >> 2) & 3, pad = (b[i + 2] >> 1) & 1, mode = b[i + 3] >> 6;
  if (vb === 1 || lb === 0 || bri === 0 || bri === 15 || sri === 3) return null;
  const ver = vb === 3 ? 1 : vb === 2 ? 2 : 25;
  const layer = 4 - lb;
  const table = ver === 1 ? '1-' + layer : '2-' + (layer === 1 ? 1 : 2);
  const bitrate = BITRATES[table][bri] * 1000;
  const sr = SAMPLE_RATES[ver][sri];
  const spf = layer === 1 ? 384 : layer === 2 ? 1152 : ver === 1 ? 1152 : 576;
  const len = layer === 1 ? Math.floor(12 * bitrate / sr + pad) * 4 : Math.floor((spf / 8) * bitrate / sr) + pad;
  return { ver, bitrate, sr, spf, len, mono: mode === 3 };
}

async function mp3Duration(file, start, hasV1) {
  const buf = await readBytes(file, start, 70000);
  for (let i = 0; i + 4 < buf.length; i++) {
    const h = frameHeader(buf, i);
    if (!h || h.len < 20) continue;
    const n = i + h.len;
    if (n + 2 < buf.length && !(buf[n] === 0xff && (buf[n + 1] & 0xe0) === 0xe0)) continue; // false sync
    const side = h.ver === 1 ? (h.mono ? 17 : 32) : (h.mono ? 9 : 17);
    const x = i + 4 + side;
    const xing = ascii(buf, x, 4);
    if ((xing === 'Xing' || xing === 'Info') && (buf[x + 7] & 1)) {
      const frames = u32(buf, x + 8);
      if (frames) return (frames * h.spf) / h.sr;
    }
    if (ascii(buf, i + 36, 4) === 'VBRI') {
      const frames = u32(buf, i + 50);
      if (frames) return (frames * h.spf) / h.sr;
    }
    const audioBytes = file.size - (start + i) - (hasV1 ? 128 : 0);
    return (audioBytes * 8) / h.bitrate;
  }
  return 0;
}

// ---------- FLAC ----------

async function readFlac(file, offset) {
  const out = {};
  const pics = [];
  let pos = offset + 4;
  for (let guard = 0; guard < 128 && pos + 4 <= file.size; guard++) {
    const h = await readBytes(file, pos, 4);
    const last = h[0] & 0x80, type = h[0] & 0x7f, len = (h[1] << 16) | (h[2] << 8) | h[3];
    pos += 4;
    if (type === 0 || type === 4 || type === 6) {
      const b = await readBytes(file, pos, len);
      if (type === 0) {
        const sr = (b[10] << 12) | (b[11] << 4) | (b[12] >> 4);
        const total = (b[13] & 0x0f) * 4294967296 + u32(b, 14);
        if (sr) out.duration = total / sr;
      } else if (type === 4) readVorbisComments(b, out, pics);
      else pics.push(readFlacPicture(b));
    }
    pos += len;
    if (last) break;
  }
  pickPicture(out, pics);
  return out;
}

function readVorbisComments(b, out, pics) {
  let p = 0;
  p += 4 + u32le(b, p);
  const n = u32le(b, p);
  p += 4;
  const fields = {};
  for (let k = 0; k < n && p + 4 <= b.length; k++) {
    const len = u32le(b, p);
    p += 4;
    const s = utf8.decode(b.subarray(p, p + len));
    p += len;
    const eq = s.indexOf('=');
    if (eq < 0) continue;
    const key = s.slice(0, eq).toUpperCase();
    const val = s.slice(eq + 1);
    if (key === 'METADATA_BLOCK_PICTURE') {
      try { pics.push(readFlacPicture(Uint8Array.from(atob(val), (c) => c.charCodeAt(0)))); } catch { /* ignore */ }
      continue;
    }
    (fields[key] ||= []).push(val);
  }
  const all = (...keys) => { for (const k of keys) if (fields[k]) return fields[k].join('/'); return ''; };
  const one = (...keys) => { for (const k of keys) if (fields[k]) return fields[k][0]; return ''; };
  out.title = one('TITLE');
  out.artist = all('ARTIST');
  out.albumArtist = all('ALBUMARTIST', 'ALBUM ARTIST', 'ALBUM_ARTIST');
  out.album = one('ALBUM');
  out.genre = one('GENRE');
  out.year = one('DATE', 'YEAR', 'ORIGINALDATE');
  out.track = one('TRACKNUMBER');
  const total = one('TRACKTOTAL', 'TOTALTRACKS');
  if (total && out.track && !out.track.includes('/')) out.track += '/' + total;
  out.disc = one('DISCNUMBER');
  out.lyrics = one('LYRICS', 'UNSYNCEDLYRICS');
}

function readFlacPicture(b) {
  let p = 0;
  const type = u32(b, p);
  const mimeLen = u32(b, p + 4);
  const mime = ascii(b, p + 8, mimeLen);
  p += 8 + mimeLen;
  p += 4 + u32(b, p); // description
  p += 16; // width, height, depth, colors
  const len = u32(b, p);
  p += 4;
  return { type, mime, data: b.subarray(p, p + len) };
}

// ---------- M4A / MP4 ----------

function eachAtom(b, start, end, fn) {
  let p = start;
  while (p + 8 <= end) {
    let size = u32(b, p);
    const type = ascii(b, p + 4, 4);
    let hdr = 8;
    if (size === 1) { size = u32(b, p + 8) * 4294967296 + u32(b, p + 12); hdr = 16; }
    else if (size === 0) size = end - p;
    if (size < hdr || p + size > end) break;
    fn(type, p + hdr, p + size);
    p += size;
  }
}

const MP4_TEXT = {
  '©nam': 'title', '©ART': 'artist', aART: 'albumArtist', '©alb': 'album',
  '©gen': 'genre', '©day': 'year', '©lyr': 'lyrics',
};

async function readMp4(file) {
  const out = {};
  const pics = [];
  let pos = 0;
  let moov = null;
  for (let guard = 0; guard < 1000 && pos + 8 <= file.size; guard++) {
    const h = await readBytes(file, pos, 16);
    let size = u32(h, 0);
    const type = ascii(h, 4, 4);
    let hdr = 8;
    if (size === 1) { size = u32(h, 8) * 4294967296 + u32(h, 12); hdr = 16; }
    else if (size === 0) size = file.size - pos;
    if (size < 8) break;
    if (type === 'moov') { moov = await readBytes(file, pos + hdr, size - hdr); break; }
    pos += size;
  }
  if (!moov) return out;

  const readMeta = (s, e) => {
    // 'meta' is usually a "full box" with 4 extra bytes before its children.
    const start = /^(hdlr|ilst|keys|free)$/.test(ascii(moov, s + 8, 4)) ? s + 4 : s;
    eachAtom(moov, start, e, (t, cs, ce) => {
      if (t !== 'ilst') return;
      eachAtom(moov, cs, ce, (key, is, ie) => {
        eachAtom(moov, is, ie, (dt, ds, de) => {
          if (dt !== 'data') return;
          const kind = u32(moov, ds) & 0xffffff;
          const payload = moov.subarray(ds + 8, de);
          if (MP4_TEXT[key]) { if (!out[MP4_TEXT[key]]) out[MP4_TEXT[key]] = utf8.decode(payload); }
          else if (key === 'trkn' || key === 'disk') {
            const n = (payload[2] << 8) | payload[3], total = (payload[4] << 8) | payload[5];
            if (n) out[key === 'trkn' ? 'track' : 'disc'] = total ? `${n}/${total}` : String(n);
          } else if (key === 'gnre' && !out.genre) {
            out.genre = GENRES[((payload[0] << 8) | payload[1]) - 1] || '';
          } else if (key === 'covr') {
            pics.push({ type: 3, mime: kind === 14 ? 'image/png' : 'image/jpeg', data: payload });
          }
        });
      });
    });
  };

  eachAtom(moov, 0, moov.length, (t, s, e) => {
    if (t === 'mvhd') {
      const v = moov[s];
      const scale = v === 1 ? u32(moov, s + 20) : u32(moov, s + 12);
      const dur = v === 1 ? u32(moov, s + 24) * 4294967296 + u32(moov, s + 28) : u32(moov, s + 16);
      if (scale) out.duration = dur / scale;
    } else if (t === 'udta') {
      eachAtom(moov, s, e, (t2, s2, e2) => { if (t2 === 'meta') readMeta(s2, e2); });
    } else if (t === 'meta') readMeta(s, e);
  });
  pickPicture(out, pics);
  return out;
}
