// The test page: three short tests against the visitor's own Spotify, and a report to copy.
import * as spotify from './spotify.js';

const $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const seconds = (ms) => `${(ms / 1000).toFixed(1).replace('.', ',')} s`;

let device = null, album = null;
const found = {}; // one line of the report per test

// ---- Page helpers

function say(id, text, kind = '') {
  $(id).textContent = text;
  $(id).dataset.kind = kind;
}

function explain(error) {
  if (!(error instanceof spotify.SpotifyError)) return `Er ging iets mis in deze pagina: ${error.message}`;
  const { status, reason, message } = error;
  if (reason === 'access_denied') return 'Je hebt de toegang niet goedgekeurd. Log opnieuw in als je toch wilt testen.';
  if (reason === 'state_mismatch') return 'Het inloggen werd onderbroken. Probeer het nog een keer.';
  if (reason === 'offline') return 'Spotify is niet bereikbaar. Controleer je internetverbinding.';
  if (reason === 'QUOTA_EXCEEDED') return 'De app heeft de limiet van Spotify bereikt. Probeer het later opnieuw.';
  if (reason === 'PREMIUM_REQUIRED') return 'Spotify zegt dat dit account geen Premium heeft.';
  if (status === 401) return 'Je bent uitgelogd. Log opnieuw in.';
  if (status === 404) return 'Dit apparaat is weg. Open de Spotify-app en klik op Zoek apparaten.';
  if (status === 429) return 'Dat waren te veel verzoeken achter elkaar. Wacht een minuut en probeer het opnieuw.';
  return `Spotify gaf een fout (${status}): ${message}`;
}

// Runs one test at a time and shows what goes wrong where it went wrong.
let busy = false;
async function run(status, work) {
  if (busy) return;
  busy = true;
  document.body.setAttribute('aria-busy', 'true');
  try {
    await work();
  } catch (error) {
    say(status, explain(error), 'fout');
    if (error.status === 401) showSignedOut();
  }
  busy = false;
  document.body.removeAttribute('aria-busy');
}

function cover(images, size) {
  const img = document.createElement('img');
  const fits = [...(images ?? [])].sort((a, b) => a.width - b.width).find((image) => image.width >= size);
  img.src = (fits ?? images?.[0])?.url ?? 'icon.svg';
  img.alt = '';
  img.loading = 'lazy';
  return img;
}

function choice(images, size, lines, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.append(cover(images, size), ...lines.map((line) => Object.assign(document.createElement('span'), { textContent: line })));
  button.addEventListener('click', onClick);
  return button;
}

// Spotify takes a moment to obey, so keep looking until it does.
async function until(check, ms = 6000) {
  const end = performance.now() + ms;
  let now = null;
  do {
    await wait(600);
    now = await spotify.playback();
    if (check(now)) return { ok: true, now };
  } while (performance.now() < end);
  return { ok: false, now };
}

const hush = () => spotify.pause(device.id).catch(() => {}); // pausing what is already silent is an error in Spotify's eyes
const naming = (now) => (now?.item ? `"${now.item.name}"` : now?.is_playing ? `iets zonder naam (${now.currently_playing_type})` : 'niets');

// ---- Report

function record(test, line) {
  found[test] = line;
  const order = ['Apparaat', 'Album', 'Kwaliteit', 'Einde', 'Podcast'];
  $('report').textContent = [
    `Uitslag proefdraaien, ${new Date().toLocaleString('nl-NL', { dateStyle: 'medium', timeStyle: 'short' })}`,
    ...order.filter((name) => found[name]).map((name) => `${name}: ${found[name]}`),
    `Browser: ${navigator.userAgent}`,
  ].join('\n');
  $('uitslag').hidden = !found.Album;
}

$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('report').textContent);
    say('copy-status', 'Gekopieerd.');
  } catch {
    getSelection().selectAllChildren($('report'));
    say('copy-status', 'De tekst is geselecteerd. Kopieer hem met Ctrl+C of Cmd+C.');
  }
});

// ---- Signing in

function showSignedOut() {
  $('login').hidden = $('login-uitleg').hidden = false;
  $('logout').hidden = true;
  for (const id of ['apparaat', 'proef-album', 'proef-einde', 'proef-podcast']) $(id).hidden = true;
}

$('login').addEventListener('click', () => run('login-status', spotify.signIn));
$('logout').addEventListener('click', () => {
  spotify.signOut();
  say('login-status', '');
  showSignedOut();
});

async function start() {
  await spotify.finishSignIn();
  if (!spotify.signedIn()) return;
  say('login-status', 'Bezig met inloggen.');
  let me;
  try {
    me = await spotify.profile();
  } catch (error) {
    if (error.status !== 403) throw error;
    say('login-status', 'Dit account mag de app niet gebruiken. Log in met het account waarmee je de app hebt gemaakt, en controleer of dat Premium heeft.', 'fout');
    $('logout').hidden = false;
    return;
  }
  say('login-status', `Ingelogd als ${me.display_name || me.id}.`);
  $('login').hidden = $('login-uitleg').hidden = true;
  $('logout').hidden = $('apparaat').hidden = false;
  await findDevices();
}

// ---- Choosing a device

async function findDevices() {
  say('device-status', 'Zoeken.');
  const all = await spotify.devices(), was = device?.id;
  device = all.find((d) => d.id === was) ?? all.find((d) => d.is_active) ?? all[0] ?? null;
  $('devices').replaceChildren(...all.map((d) => {
    const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'device', checked: d === device });
    input.addEventListener('change', () => choose(d));
    const label = document.createElement('label');
    label.append(input, `${d.name} (${d.type})`);
    return label;
  }));
  $('search').textContent = all.length ? 'Zoek opnieuw' : 'Zoek apparaten';
  if (!device) return say('device-status', 'Er is geen Spotify-app gevonden. Open de app, speel een paar seconden iets af en zoek opnieuw.', 'fout');
  say('device-status', '');
  choose(device);
  await Promise.all([
    showAlbums().catch((error) => say('album-status', explain(error), 'fout')),
    showPodcasts().catch((error) => say('podcast-status', explain(error), 'fout')),
  ]);
}

function choose(d) {
  device = d;
  record('Apparaat', `${d.name} (${d.type})`);
}

$('search').addEventListener('click', () => run('device-status', findDevices));

// ---- Test 1: start an album, in order, from the first track

async function showAlbums() {
  $('proef-album').hidden = false;
  const albums = await spotify.savedAlbums(12);
  if (!albums.length) return say('album-status', 'Je hebt nog geen albums bewaard. Bewaar er een in Spotify en laad deze pagina opnieuw.', 'fout');
  $('albums').replaceChildren(...albums.map((a) => choice(a.images, 300, [a.name, a.artists.map((artist) => artist.name).join(', ')], () => run('album-status', () => startAlbum(a)))));
}

async function startAlbum(chosen) {
  say('album-status', `${chosen.name} wordt gestart.`);
  const asked = performance.now();
  await spotify.play(device.id, { context_uri: chosen.uri, offset: { position: 0 }, position_ms: 0 });
  const { ok, now } = await until((p) => p?.is_playing && p.context?.uri === chosen.uri);
  const took = performance.now() - asked;
  if (!ok) {
    record('Album', `niet gestart. Er speelt ${naming(now)}.`);
    return say('album-status', 'Spotify kreeg de opdracht, maar het album begon niet. Kies het nog een keer.', 'fout');
  }
  const first = now.item.track_number === 1 && now.item.disc_number === 1;
  await spotify.inOrder(device.id);
  const after = (await until((p) => p && !p.shuffle_state && p.repeat_state === 'off', 3000)).ok;
  album = chosen;
  record('Album', `gestart na ${seconds(took)}, ${first ? 'bij nummer 1' : `maar bij nummer ${now.item.track_number}`}, shuffle en herhalen ${after ? 'uit' : 'NIET uit'}.`);
  say('album-status', `${chosen.name} speelt op ${device.name}.`);
  $('quality').hidden = $('proef-einde').hidden = false;
}

$('quality').addEventListener('change', (event) => record('Kwaliteit', event.target.value));

// ---- Test 2: does it go quiet after the last track?

$('ending').addEventListener('click', () => run('ending-status', async () => {
  say('ending-status', 'Het laatste nummer wordt gestart.');
  const last = await spotify.albumTrack(album.id, album.total_tracks - 1);
  await spotify.play(device.id, { context_uri: album.uri, offset: { uri: last.uri }, position_ms: Math.max(0, last.duration_ms - 10_000) });
  const { ok, now } = await until((p) => p?.is_playing && p.context?.uri === album.uri && p.item?.name === last.name);
  if (!ok) {
    record('Einde', `het laatste nummer begon niet. Er speelt ${naming(now)}.`);
    return say('ending-status', 'Het laatste nummer begon niet. Probeer het nog een keer.', 'fout');
  }
  for (let left = Math.ceil((now.item.duration_ms - now.progress_ms) / 1000); left > 0; left -= 1) {
    say('ending-status', `Nog ${left} ${left === 1 ? 'seconde' : 'seconden'}.`);
    await wait(1000);
  }
  say('ending-status', 'Is het nu stil?');
  let after = null;
  for (let look = 0; look < 4; look += 1) { // Spotify can need a few seconds to pick something else, so a short silence proves nothing
    await wait(1500);
    after = await spotify.playback();
    if (after?.is_playing && after.item?.uri !== now.item.uri) break;
  }
  if (after?.is_playing) {
    await hush();
    record('Einde', `Spotify ging door met ${naming(after)}.`);
    say('ending-status', `Spotify ging door met ${naming(after)}. De echte speler moet de muziek dus zelf stoppen.`);
  } else {
    record('Einde', 'de muziek stopte vanzelf.');
    say('ending-status', 'De muziek stopte vanzelf.');
  }
}));

// ---- Test 3: start one particular episode. Spotify documents this for music only, so try three ways.

const MINUTE = 60_000;
const WAYS = {
  'A, aflevering': (show, episode) => spotify.play(device.id, { uris: [episode.uri], position_ms: MINUTE }),
  'B, podcast met aflevering': (show, episode) => spotify.play(device.id, { context_uri: show.uri, offset: { uri: episode.uri }, position_ms: MINUTE }),
  'C, wachtrij': async (show, episode) => {
    await spotify.queue(device.id, episode.uri);
    await spotify.next(device.id);
    await wait(1200);
    await spotify.seek(device.id, MINUTE);
  },
};

async function showPodcasts() {
  $('proef-podcast').hidden = false;
  const shows = await spotify.savedShows(8);
  if (!shows.length) return say('podcast-status', 'Je volgt nog geen podcasts. Volg er een in Spotify en laad deze pagina opnieuw, of sla deze proef over.');
  $('shows').replaceChildren(...shows.map((show) => choice(show.images, 64, [show.name], () => run('podcast-status', () => startPodcast(show)))));
}

async function startPodcast(show) {
  say('podcast-status', `Een aflevering van ${show.name} wordt gestart.`);
  await hush();
  const recent = await spotify.episodes(show.id, 5);
  if (!recent.length) return say('podcast-status', 'Deze podcast heeft geen afleveringen die je kunt afspelen. Kies een andere.', 'fout');
  const episode = recent[1] ?? recent[0]; // not the newest: Spotify might have picked that one by itself
  const tried = [];
  let worked = false;
  for (const [way, attempt] of Object.entries(WAYS)) {
    say('podcast-status', `Manier ${way}.`);
    try {
      await attempt(show, episode);
      const { ok, now } = await until((p) => p?.is_playing && p.item?.uri === episode.uri);
      const at = now?.progress_ms ?? 0, there = at >= MINUTE - 5000 && at < MINUTE + 30_000;
      tried.push(`${way}: ${ok ? `gelukt, ${there ? 'op 1 minuut' : `maar op ${Math.round(at / 1000)} s`}` : `mislukt, er speelt ${naming(now)}`}`);
      worked = ok;
    } catch (error) {
      if (error.status === 401 || error.reason === 'offline') throw error;
      tried.push(`${way}: fout ${error.status} ${error.message}`);
    }
    if (worked) break;
  }
  await wait(worked ? 4000 : 0); // long enough to hear it
  await hush();
  record('Podcast', tried.join('; ') + '.');
  if (worked) say('podcast-status', `Gelukt. Je hoorde een stukje van "${episode.name}".`);
  else say('podcast-status', 'Geen van de drie manieren werkte. Voor podcasts is een andere oplossing nodig.', 'fout');
}

run('login-status', start);
