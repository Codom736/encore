// icons.js — small inline SVG icons (no network needed).
const svg = (body, vb = '0 0 24 24') => `<svg viewBox="${vb}" aria-hidden="true" focusable="false">${body}</svg>`;

export const icons = {
  artists: svg('<path fill="currentColor" d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Zm0 2c-4.4 0-8 2.2-8 5v1.5h16V19c0-2.8-3.6-5-8-5Z"/>'),
  albums: svg('<rect x="3" y="3" width="18" height="18" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>'),
  songs: svg('<path fill="currentColor" d="M9 18.5V6.8l10-2.3v11.2a3 3 0 1 1-2-2.8V7.8l-6 1.4v9.3a3 3 0 1 1-2-2.8"/>'),
  musicals: svg('<path fill="currentColor" d="M3 4h9v6.5a4.5 4.5 0 0 1-9 0V4Zm2.3 3.2a.9.9 0 1 0 1.8 0 .9.9 0 0 0-1.8 0Zm3.6 0a.9.9 0 1 0 1.8 0 .9.9 0 0 0-1.8 0ZM5.6 11.2c.8 1.5 3 1.5 3.8 0Z"/><path fill="currentColor" opacity=".75" d="M13 8h8v6a4 4 0 0 1-8 0V8Zm2 2.6a.8.8 0 1 0 1.6 0 .8.8 0 0 0-1.6 0Zm3.2 0a.8.8 0 1 0 1.6 0 .8.8 0 0 0-1.6 0Zm-2.9 4.6c.7-1.3 2.7-1.3 3.4 0Z"/>'),
  search: svg('<circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="m15.5 15.5 5 5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>'),
  gear: svg('<path fill="currentColor" d="M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7 7 0 0 0-1.7-1L15 3.3h-4l-.4 2.6a7 7 0 0 0-1.7 1l-2.5-1-2 3.5L6.5 11a7.6 7.6 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1c.5.4 1.1.8 1.7 1l.4 2.6h4l.4-2.6c.6-.2 1.2-.6 1.7-1l2.5 1 2-3.5L19.4 13ZM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z" transform="translate(-1 0)"/>'),
  back: svg('<path d="M15 4 7 12l8 8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>'),
  down: svg('<path d="m5 9 7 7 7-7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>'),
  close: svg('<path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>'),
  play: svg('<path fill="currentColor" d="M7 4.5v15a1 1 0 0 0 1.5.9l12-7.5a1 1 0 0 0 0-1.8l-12-7.5A1 1 0 0 0 7 4.5Z"/>'),
  pause: svg('<rect x="6" y="4" width="4.2" height="16" rx="1.2" fill="currentColor"/><rect x="13.8" y="4" width="4.2" height="16" rx="1.2" fill="currentColor"/>'),
  next: svg('<path fill="currentColor" d="M3 6.2v11.6a.8.8 0 0 0 1.2.7L12 13v4.8a.8.8 0 0 0 1.2.7l8.6-5.8a.8.8 0 0 0 0-1.4l-8.6-5.8A.8.8 0 0 0 12 6.2V11L4.2 5.5A.8.8 0 0 0 3 6.2Z"/>'),
  prev: svg('<path fill="currentColor" d="M21 6.2v11.6a.8.8 0 0 1-1.2.7L12 13v4.8a.8.8 0 0 1-1.2.7l-8.6-5.8a.8.8 0 0 1 0-1.4l8.6-5.8a.8.8 0 0 1 1.2.7V11l7.8-5.5a.8.8 0 0 1 1.2.7Z"/>'),
  shuffle: svg('<path d="M3 7h3.5c2 0 3.3 1 4.4 2.6l2.2 3.8c1 1.7 2.4 2.6 4.4 2.6H20M3 17h3.5c2 0 3.3-1 4.4-2.6M13.1 9.6c1-1.7 2.4-2.6 4.4-2.6H20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="m18 4 3 3-3 3M18 14l3 3-3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'),
  repeat: svg('<path d="M4 11V9a3 3 0 0 1 3-3h13M20 13v2a3 3 0 0 1-3 3H4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="m17 3 3 3-3 3M7 21l-3-3 3-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'),
  repeatOne: svg('<path d="M4 11V9a3 3 0 0 1 3-3h13M20 13v2a3 3 0 0 1-3 3H4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="m17 3 3 3-3 3M7 21l-3-3 3-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M11 10.5 12.6 9.5V15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'),
  note: svg('<path fill="currentColor" d="M9 18.5V6.8l10-2.3v11.2a3 3 0 1 1-2-2.8V7.8l-6 1.4v9.3a3 3 0 1 1-2-2.8"/>'),
  folder: svg('<path fill="currentColor" d="M3 6.5A2.5 2.5 0 0 1 5.5 4h4l2 2.2h7A2.5 2.5 0 0 1 21 8.7v8.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11Z"/>'),
  plus: svg('<path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>'),
  sync: svg('<path d="M20 8a8 8 0 0 0-14.5-2.5M4 16a8 8 0 0 0 14.5 2.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M20 3v5h-5M4 21v-5h5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5A1.5 1.5 0 0 0 8.5 21h7a1.5 1.5 0 0 0 1.5-1.5L18 7M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'),
};
