# Twaalf

A shelf with room for twelve albums and six podcasts, played by hand on top of your own Spotify app. You put the record on, you lower the needle, and after the last track it goes quiet. Personal and non-commercial.

https://fightunicomp.github.io/twaalf/

## How it makes sound

It doesn't. The page controls the Spotify app on your computer or phone through the Web API, so the music plays at the audio quality that is set in that app. That takes Spotify Premium and a Spotify app that is open somewhere.

Spotify's Autoplay goes on with other music after an album. The page stops it, so the page has to stay open until the end of the record.

Some speakers, Sonos among them, only take orders from Spotify's own app. The page can't control those.

## Files

- `js/app.js`: the screens.
- `js/player.js`: the turntable and the tape player. Gives Spotify its orders and keeps the arm in step.
- `js/library.js`: the shelf, kept in the browser's own storage, and the Spotify library it is filled from.
- `js/spotify.js`: signing in and every call to the Web API.
- `js/drawing.js`, `js/colour.js`: the drawings, and the two colours taken from a cover.
- `js/sleep.js`, `js/alarm.js`: waiting that also works while the page is hidden.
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

This needs Google Chrome. The tests play every scene against a pretend Spotify (`test/spotify.mjs`), so they need no account and never reach the real one.

## Signing in

Signing in uses Authorization Code with PKCE, so there is no Client Secret, and none may ever be added here. The Client ID in `js/spotify.js` is public by design. The sign-in is kept in the browser's own storage and only sent to Spotify.

These Redirect URIs must be in the Spotify dashboard, to the letter:

- `https://fightunicomp.github.io/twaalf/`
- `http://127.0.0.1:5173/`

Only the owner of the Spotify app and the people added under User Management in the dashboard can use it, five at most.
