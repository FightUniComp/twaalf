# Twaalf

A small shelf of albums and podcasts that you play by hand, on top of your own Spotify app. Personal and non-commercial.

The page does not play any sound. It controls the Spotify app on your computer or phone, so the music plays at the audio quality that is set there. Spotify Premium is required, and the Spotify app has to be open.

**Now:** a test page (in Dutch) that checks whether an album starts in order, whether it goes quiet after the last track, and which way of starting a podcast episode works.

## Files

- `index.html`, `css/proef.css`, `js/proef.js`: the test page.
- `js/spotify.js`: signing in and every call to the Spotify Web API.

There is no build step.

## Run it on your own computer

```
python3 -m http.server 5173 --bind 127.0.0.1
```

Then open http://127.0.0.1:5173/. Use that address and not `localhost`, which Spotify refuses.

## Signing in

Signing in uses Authorization Code with PKCE, so there is no Client Secret, and none may ever be added here. The Client ID in `js/spotify.js` is public by design. The sign-in is kept in the browser's own storage and only sent to Spotify.

These Redirect URIs must be in the Spotify dashboard, to the letter:

- `https://fightunicomp.github.io/twaalf/`
- `http://127.0.0.1:5173/`
