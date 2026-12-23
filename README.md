# Twaalf

A shelf with room for twelve albums and six podcasts, played by hand on top of your own Spotify app. You put the record on, you lower the needle, and after the last track it goes quiet. Personal and non-commercial.

https://fightunicomp.github.io/twaalf/

## How it makes sound

It doesn't. The page controls the Spotify app on your computer or phone through the Web API, so the music plays at the audio quality that is set in that app. That takes Spotify Premium and a Spotify app that is open somewhere.

Spotify's Autoplay goes on with other music after an album. The page stops it, so the page has to stay open until the end of the record.

## On a Sonos

A Sonos only takes orders from Spotify's own app, so the page can't control it. `sonos.py` is the way around, for a laptop with Ubuntu or another Linux: Spotify plays on the laptop, and this program passes the sound on over wifi, uncompressed.

```
sudo apt install pulseaudio-utils
wget -O sonos.py https://fightunicomp.github.io/twaalf/sonos.py
python3 sonos.py
```

It finds the speaker by itself. Then put a record on in Twaalf, with the laptop as the place where it plays. Only Spotify goes to the Sonos, everything else stays on the laptop. Put Spotify's own volume at its maximum and set the volume on the Sonos. Ctrl+C stops the program and puts everything back as it was.

- You hear everything a little later, because a Sonos collects some sound before it plays. The program tells how much.
- When the music stutters, keep more sound ready: `python3 sonos.py --ahead 1.5`.
- When the speaker isn't found, give its address, from the Sonos app: `python3 sonos.py 192.168.1.20`.

It was made for a Play:5 (Gen 1), which runs on the older Sonos S1 system. So far it has only been tested against a pretend Sonos, not on a real one.

## Files

- `js/app.js`: the screens.
- `js/player.js`: the turntable and the tape player. Gives Spotify its orders and keeps the arm in step.
- `js/library.js`: the shelf, kept in the browser's own storage, and the Spotify library it is filled from.
- `js/spotify.js`: signing in and every call to the Web API.
- `js/drawing.js`, `js/colour.js`: the drawings, and the two colours taken from a cover.
- `js/sleep.js`, `js/alarm.js`: waiting that also works while the page is hidden.
- `sonos.py`: passes the sound of the Spotify app on to a Sonos. Stands apart from the page and needs nothing but Python.
- `vendor/preact-htm.js`: Preact and htm, unchanged from `htm@3.1.1/preact/standalone.module.js`.

There is no build step. Everything on `main` goes online by itself.

## Run it on your own computer

```
npm start
```

Then open http://127.0.0.1:5173/. Use that address and not `localhost`, which Spotify refuses.

## Test it

```
npm install
npm test
```

This needs Google Chrome and Python. The tests play every scene against a pretend Spotify (`test/spotify.mjs`) and a pretend Sonos (`test/pretend_sonos.py`), so they need no account, no speaker and no sound, and never reach the real ones.

## Signing in

Signing in uses Authorization Code with PKCE, so there is no Client Secret, and none may ever be added here. The Client ID in `js/spotify.js` is public by design. The sign-in is kept in the browser's own storage and only sent to Spotify.

These Redirect URIs must be in the Spotify dashboard, to the letter:

- `https://fightunicomp.github.io/twaalf/`
- `http://127.0.0.1:5173/`

Only the owner of the Spotify app and the people added under User Management in the dashboard can use it, five at most.
