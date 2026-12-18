# Encore

An offline music player for the songs on your iPhone. It's a home-screen web app: after the
first install it runs entirely from the phone, with no internet needed.

## Install on iPhone
1. Open the Encore link in **Safari**. It must be Safari, because other browsers can't add web apps to the home screen.
2. Tap **Share**, then **Add to Home Screen**.
3. Open Encore **from the home screen icon**. The icon and a Safari tab keep separate storage, and your music lives in the icon's.
4. Tap the gear icon, choose **Choose songs**, go to *On My iPhone → foobar2000*, and select everything.

## Adding new songs later
Put new songs in your foobar folder, then in Encore choose the same songs or folder again.
Songs already imported are skipped and only the new ones are copied.

## Phase 1 (this version)
- Import MP3, FLAC and M4A files, with tags, album art and embedded lyrics read from the files
- An Artists page that ignores featured artists ("Queen/David Bowie" files under Queen)
- Musicals and soundtracks as one entry per show, plus their own tab
- Albums, Songs and Search (search still finds featured artists)
- Now Playing with lock-screen and car controls, shuffle and repeat
- Tap album art to zoom: pinch, drag, double-tap
- Remembers what was playing; logs plays for the future Stats page

## 1.1
- A Library home list (Artists, Albums, Songs, Musicals & Soundtracks, Audiobooks) plus Recently Added
- Audiobooks: detected from an Audiobook/Speech genre, .m4b files, or albums of very long tracks,
  with a "Move to Audiobooks / Music" button for anything it gets wrong
- Each book remembers its own spot; lock screen and Now Playing show 15-second skips for books
- Books stay out of Artists, Albums, Songs, shuffle and the music listening totals

## 1.2 (Phase 2)
- Press and hold any song, album, artist or playlist (or tap ••• on a song) for a menu:
  Play Next, Play Last, Add to a Playlist, Go to Album/Artist, Delete from Encore
- Up Next (button at the bottom of Now Playing): "Playing Next" for songs you queued, then
  "Continue Playing" from the album/playlist; drag ≡ to reorder, swipe left to remove, tap to play
- Playlists on the Library page: create, add to, reorder, rename, delete
- Deleted songs are remembered so Sync doesn't bring them back (can be undone in Settings)

## 1.3 (Phase 3)
- Stats (on the Library page): listening time, plays, streaks, top artists/songs/albums
  (top 5 + See all) for Week / Month / Year / All time, listening and time-of-day charts,
  audiobook stats, and library charts (biggest artists, decades, genres)
- Wrapped: "Your year so far" anytime, plus past years; tap through the cards
- Backup & Restore in Settings (playlists, history, audiobook spots, choices; not the music)

## Coming next
4. Lyrics (downloaded on Wi-Fi, shown offline)
5. Polish, a fix-the-tags screen, and stats backup

## Testing on the PC
`powershell -ExecutionPolicy Bypass -File tools\serve.ps1`, then open http://localhost:8123/.
When any app file changes, bump `VERSION` in `sw.js` so phones pick up the update.
