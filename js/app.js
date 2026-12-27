// The screens: the shelf, a record or a tape, adding something, and choosing where it plays.
import { html, render } from '../vendor/preact-htm.js';
import * as spotify from './spotify.js';
import { PLACES, browse, episodesOf, place, readShelf, take } from './library.js';
import { Player, placeOf, trackAt } from './player.js';
import { isDark } from './colour.js';
import { BACK, PAUSE, PLAY, PLUS, FIRST, Cassette, Icon, LittleTape, SpotifyLogo, Turntable, angleAt, angleTo, partAt } from './drawing.js';

const root = document.getElementById('app');
const view = { page: 'shelf', tab: 'albums', id: null, slot: 0 }; // what the address says
const state = {
  shelf: readShelf(),
  box: { w: innerWidth, h: innerHeight - 200 }, // the room for the shelf
  over: null, // the album under the pointer
  note: '', // a short answer to something that cannot be done yet
  query: '',
  library: {}, // what is saved in Spotify, by tab
  episodes: {}, // by podcast
  taking: null, // what is on its way to the shelf
  hand: null, // the hand on the arm
  way: false, // whether the record is on its way from its sleeve to the turntable
  refused: null, // why signing in went wrong
};
const player = new Player(draw);

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const clock = (ms) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;
const minutes = (ms) => `${Math.max(1, Math.round(ms / 60_000))} min`;
const day = (date) => new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(new Date(date).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
const colours = ({ ground, ink }) => ({ '--ground': ground, '--ink': ink, '--logo': isDark(ground) ? '#fff' : '#000' });
const shown = () => state.shelf[view.tab].find((item) => item?.id === view.id);

function trouble({ status, reason, message }) {
  if (reason === 'access_denied') return 'You did not give access. Sign in again if you want to use Twaalf.';
  if (reason === 'state_mismatch') return 'Signing in was interrupted. Try once more.';
  if (reason === 'offline') return 'Spotify cannot be reached. Check your connection.';
  if (reason === 'ASLEEP') return `Spotify is asleep on ${message}. Open it there and come back, then it starts by itself.`;
  if (reason === 'STILL_PLAYING') return 'Spotify keeps playing. Some speakers only listen to Spotify’s own app, so stop it there.';
  if (reason === 'PREMIUM_REQUIRED') return 'Spotify only allows this with Premium.';
  if (status === 429) return 'That was too much for Spotify. Try again later.';
  if (status === 404) return 'Spotify is closed or asleep here. Open it and come back, then it starts by itself.';
  if (status === 403 && !message.startsWith('Player command failed')) return 'Spotify does not let this account use Twaalf yet. Ask the owner of Twaalf to add you.';
  return `Spotify said no: ${message.replace(/\.$/, '') || status}.`;
}
// Opens Spotify at what is on the turntable or in the tape player, to start it there if need be.
const OpenIt = ({ children }) => html`<a href=${(player.current?.episode ?? player.current?.item)?.uri ?? 'spotify:'}>${children}</a>`;
const WayOut = () => (player.here ? html` <${OpenIt}>Open Spotify</${OpenIt}> or <a href="#/where">play somewhere else</a>.` : html` <a href="#/where">Play somewhere else</a>.`);
const Trouble = ({ error }) => html`${trouble(error)}${([400, 404].includes(error.status) || error.message.startsWith('Player command failed')) && html`<${WayOut} />`}`;

// ---- The shelf

// The largest covers with which every place fits in the room there is.
function fit(count, w, h) {
  let best = { score: -1 };
  for (let columns = 1; columns <= count; columns += 1) {
    const lines = Math.ceil(count / columns), size = Math.floor(Math.min((w - (columns + 1) * 6) / columns, (h - 8 - (lines - 1) * 6) / lines)), wide = columns * size + (columns - 1) * 6;
    const score = size * Math.sqrt(Math.max(0, wide) / (w - 12)) * (count / (columns * lines));
    if (score > best.score) best = { score, columns, size, side: Math.floor((w - wide) / 2) };
  }
  return best;
}

let eye;
function watch(wall) {
  eye?.disconnect();
  if (!wall) return;
  eye = new ResizeObserver(([{ contentRect }]) => {
    const w = Math.round(contentRect.width), h = Math.round(contentRect.height);
    if (!w || !h || (w === state.box.w && h === state.box.h)) return;
    state.box = { w, h };
    draw();
  });
  eye.observe(wall);
}

function hover(item) {
  state.over = item;
  draw();
}

function Shelf() {
  const { tab } = view, { w, h } = state.box, items = state.shelf[tab], places = items.length, free = items.filter((item) => !item).length, one = tab === 'albums' ? 'album' : 'podcast';
  const { columns, size, side } = fit(PLACES.albums, w, h), pad = Math.max(20, side);
  // All podcast titles share one size, small enough for the longest one to stay on one line.
  const longest = Math.max(10, ...items.map((item) => item?.title.length ?? 0)), title = clamp(Math.min(((h - 8 - (places - 1) * 6) / places) * 0.42, (w - 2 * pad) / (longest * 0.56)), 18, 40);
  const sizes = { '--side': `${pad}px`, '--columns': columns, '--cover': `${size}px`, '--title': `${title.toFixed(1)}px`, '--band': w < 640 ? '62px' : '48px' };
  const first = items.indexOf(null);
  const gap = (slot) => html`<a class="gap" href="#/${tab}/add/${slot}" aria-label="Add ${tab === 'albums' ? 'an album' : 'a podcast'}"><${Icon} d=${PLUS} size="28" />${slot === first && (tab === 'podcasts' ? 'Add a podcast' : size > 90 && 'Add an album')}</a>`;
  return html`<main tabindex="-1" style=${sizes}>
    <header class="top">
      <nav class="tabs"><a href="#/albums" aria-current=${tab === 'albums' && 'page'}>Albums</a><a href="#/podcasts" aria-current=${tab === 'podcasts' && 'page'}>Podcasts</a></nav>
      <p class="count line">${free ? `${places - free} of ${places} places filled` : `Shelf full. Take one off to add another ${one}.`}</p>
    </header>
    <div class="wall" ref=${watch}>
      ${tab === 'albums'
        ? html`<div class="records">${items.map((album, slot) => (album
          ? html`<a class="record" href="#/albums/${album.id}" aria-label="${album.title} by ${album.artist}" onPointerEnter=${() => hover(album)} onPointerLeave=${() => hover(null)} onFocus=${() => hover(album)} onBlur=${() => hover(null)}><img src=${album.cover} srcset="${album.cover} 300w, ${album.large} 640w" sizes="${size}px" alt="" /></a>`
          : gap(slot)))}</div>`
        : html`<div class="tapes">${items.map((show, slot) => (show
          ? html`<a class="record" href="#/podcasts/${show.id}" style=${{ background: show.ground, color: show.ink }}><span class="title line">${show.title}</span><span class="newest line">${newest(show)}</span></a>`
          : gap(slot)))}</div>`}
    </div>
    <footer class="foot">
      ${state.over ? html`<span class="line">${state.over.title}, ${state.over.artist}</span>`
        : player.problem && !player.current ? html`<span role="status"><${Trouble} error=${player.problem} /></span>`
        : html`<a class="line" href="#/where">${player.device ? `Plays on ${player.device.name}` : 'Plays through your Spotify app'}</a>`}
      <a class="spotify" href="https://open.spotify.com/" target="_blank" rel="noreferrer">Open <${SpotifyLogo} /></a>
    </footer>
  </main>`;
}

const newest = (show) => {
  const [episode] = state.episodes[show.id]?.list ?? [];
  return episode ? `${episode.name}, ${minutes(episode.len)}` : show.artist;
};

async function listen(show, limit) {
  const had = state.episodes[show.id];
  if (!had) state.episodes[show.id] = { list: null };
  try {
    state.episodes[show.id] = { list: await episodesOf(show, limit) };
  } catch (error) {
    state.episodes[show.id] = { list: had?.list ?? null, error };
  }
  draw();
}

// ---- Adding something to a gap

function fill(tab) {
  const { slot } = view;
  browse(tab, (items, done) => {
    if (view.page !== 'add' || view.tab !== tab || view.slot !== slot) return false;
    state.library[tab] = { items, done };
    draw();
    return true;
  }).catch((error) => {
    state.library[tab] = { items: state.library[tab]?.items ?? [], done: true, error };
    draw();
  });
}

async function put(item) {
  if (state.taking) return;
  const { tab, slot } = view;
  Object.assign(state, { taking: item.id, note: '' });
  draw();
  try {
    state.shelf = place(state.shelf, tab, slot, await take(tab, item));
    if (view.page === 'add') location.hash = `#/${tab}`;
  } catch (error) {
    state.note = trouble(error);
  }
  state.taking = null;
  draw();
}

const MOST = 20; // Spotify allows no more in one list

// The line below the list: how much more there is, or why there is nothing.
function remark(tab, { items, done }, matches, words) {
  if (!done) return 'Loading your library.';
  if (matches.length > MOST) return `And ${matches.length - MOST} more. Type a name to find one.`;
  if (matches.length) return '';
  if (words) return 'Nothing in your library matches that.';
  if (tab === 'albums') return items.length ? 'Every album you saved is on the shelf. Save more in Spotify and they show up here.' : 'You have not saved any albums in Spotify yet. Save one there and it shows up here.';
  return items.length ? 'Every podcast you follow is on the shelf. Follow more in Spotify and they show up here.' : 'You do not follow any podcasts in Spotify yet. Follow one there and it shows up here.';
}

function Add() {
  const { tab } = view, library = state.library[tab] ?? { items: [], done: false }, taken = new Set(state.shelf[tab].map((item) => item?.id)), words = state.query.trim().toLowerCase();
  const matches = library.items.filter((item) => !taken.has(item.id) && `${item.title} ${item.artist}`.toLowerCase().includes(words));
  const line = state.note || (library.error ? trouble(library.error) : remark(tab, library, matches, words));
  return html`<main tabindex="-1" class="sheet">
    <${Back} tab=${tab} />
    <h1>Add ${tab === 'albums' ? 'an album' : 'a podcast'}</h1>
    <input class="search" type="search" aria-label="Search your Spotify library" placeholder="Search your Spotify library" value=${state.query} onInput=${(event) => { state.query = event.target.value; draw(); }} />
    <ul class="rows">${matches.slice(0, MOST).map((item) => html`<li key=${item.id}><button class="row" type="button" aria-busy=${state.taking === item.id} onClick=${() => put(item)}><img src=${item.small} alt="" loading="lazy" /><span><strong>${item.title}</strong>${state.taking === item.id ? 'On its way to the shelf.' : item.artist}</span></button></li>`)}</ul>
    ${line && html`<p role="status">${line}</p>`}
    <a class="spotify" href="https://open.spotify.com/" target="_blank" rel="noreferrer">Open <${SpotifyLogo} /></a>
  </main>`;
}

const Back = ({ tab }) => html`<a class="back" href="#/${tab}"><${Icon} d=${BACK} size="22" />Back to the shelf</a>`;

// ---- A record

const needle = () => (player.lp.playing ? player.stop() : player.play('lp'));
const armAngle = () => state.hand?.angle ?? (player.lp?.down ? angleAt(placeOf(player.lp) / player.lp.len) : 0);

const arm = {
  onTouchStart: (event) => event.preventDefault(), // or the page would scroll along
  onPointerDown(event) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const svg = event.currentTarget.ownerSVGElement;
    state.hand = { svg, x: event.clientX, y: event.clientY, offset: armAngle() - angleTo(svg, event), moved: false };
  },
  onPointerMove(event) {
    const { hand } = state;
    if (!hand) return;
    if (!hand.moved && Math.hypot(event.clientX - hand.x, event.clientY - hand.y) < 5) return;
    hand.angle = clamp(angleTo(hand.svg, event) + hand.offset, 0, angleAt(1));
    if (!hand.moved && player.lp.playing) player.stop(); // a needle in the air makes no sound
    hand.moved = true;
    draw();
  },
  onPointerUp: () => letGo(true),
  onPointerCancel: () => letGo(false),
};

function letGo(meant) {
  const { hand } = state;
  state.hand = null;
  if (!hand) return;
  if (!hand.moved) return meant && needle();
  if (hand.angle > FIRST - 2) player.play('lp', clamp(partAt(hand.angle), 0, 0.995) * player.lp.len);
  else player.rest();
}

function putOn(album) {
  Object.assign(state, { note: '', way: true });
  player.putOn(album);
}

function arrived() {
  state.way = false;
  draw();
}

function pickTrack(album, track) {
  if (player.lp?.item.id === album.id) return player.play('lp', track.at);
  state.note = 'Put the record on first.';
  draw();
}

const Place = () => (player.device ? html`<a href="#/where">${player.device.name}</a>` : 'your Spotify app');
const Playing = ({ rest }) => (player.unsure
  ? html`Spotify does not tell whether it plays on <${Place} />. If it is quiet, ${player.here ? html`<${OpenIt}>open Spotify</${OpenIt}>` : 'open Spotify there'}, come back and <button class="plain" type="button" onClick=${() => player.again()}>${player.last === 'lp' ? 'lower the needle again' : 'press play again'}</button>.`
  : html`Playing on <${Place} />. ${rest}`);
const Ready = ({ children }) => html`${children} It will play on <${Place} />.`;

function Album({ album }) {
  const lp = player.lp?.item.id === album.id ? player.lp : null, pos = lp ? placeOf(lp) : 0, now = lp?.down ? trackAt(album, pos) : null;
  const hint = !lp ? (player.lp ? `This takes ${player.lp.item.title} off the turntable.` : 'Then lower the needle yourself.') : lp.playing ? html`<${Playing} rest="Drag the arm to move through the record." />` : html`<${Ready}>Or drag the arm onto the record.</${Ready}>`;
  if (lp?.down || state.hand) state.way = false; // no need to wait for the record before the needle can come down
  return html`<${Open} item=${album} by="${[album.artist, album.year, minutes(album.len)].filter(Boolean).join(', ')}" problem=${lp && player.last === 'lp' && player.problem} hint=${hint}
    machine=${html`<${Turntable} album=${album} where=${!lp ? 'sleeve' : state.way ? 'way' : 'on'} arrived=${arrived} angle=${armAngle()} held=${!!state.hand?.moved || (lp?.down && !lp.playing)} still=${!!state.hand} turning=${lp?.playing} arm=${arm} />`}
    steps=${html`<button class="step" type="button" onClick=${() => (lp ? needle() : putOn(album))}>${!lp ? 'Put the record on' : lp.playing ? 'Lift the needle' : 'Lower the needle'}</button>`}>
    ${album.tracks.map((track) => html`<${Line} key=${track.uri} name=${track.name} time=${clock(track.len)} on=${track === now} pos=${pos - track.at} len=${track.len} onClick=${() => pickTrack(album, track)} />`)}
  </${Open}>`;
}

// ---- A tape

function Podcast({ show }) {
  const tape = player.tape?.item.id === show.id ? player.tape : null, { list, error } = state.episodes[show.id] ?? {}, known = list ?? [];
  const episodes = tape && !known.some((episode) => episode.uri === tape.episode.uri) ? [tape.episode, ...known] : known, episode = tape?.episode ?? known[0];
  const hint = !episode ? (error ? trouble(error) : list ? 'This podcast has no episodes that can be played.' : 'Loading the episodes.') : !tape ? 'This is the newest episode. Or pick another one.' : tape.playing ? html`<${Playing} />` : html`<${Ready}>The tape remembers where you stopped.</${Ready}>`;
  return html`<${Open} item=${show} by=${show.artist && `By ${show.artist}`} problem=${tape && player.last === 'tape' && player.problem} hint=${hint}
    machine=${html`<${Cassette} show=${show} name=${episode?.name ?? ''} inside=${!!tape} turning=${!!tape?.playing} done=${tape ? placeOf(tape) / tape.len : 0} />`}
    steps=${episode && html`<button class="step" type="button" onClick=${() => (!tape ? player.insert(show, episode) : tape.playing ? player.stop() : player.play('tape'))}>${!tape ? 'Put the tape in' : tape.playing ? 'Stop' : 'Press play'}</button>
      ${tape && html`<button class="skip" type="button" aria-label="Back 15 seconds" onClick=${() => player.skip(-15_000)}>−15 s</button><button class="skip" type="button" aria-label="Forward 15 seconds" onClick=${() => player.skip(15_000)}>+15 s</button>`}`}>
    ${episodes.map((e) => {
      const on = e.uri === tape?.episode.uri, pos = on ? placeOf(tape) : player.heard[e.uri] ?? e.heard;
      return html`<${Line} key=${e.uri} name=${e.name} time=${pos ? `${clock(pos)} / ${clock(e.len)}` : `${day(e.date)}, ${minutes(e.len)}`} on=${on} pos=${pos} len=${e.len} onClick=${() => player.insert(show, e)} />`;
    })}
  </${Open}>`;
}

// ---- What a record and a tape have in common

const Line = ({ name, time, on, pos, len, onClick }) => html`<li><button class=${on ? 'row on' : 'row'} type="button" aria-current=${on && 'true'} onClick=${onClick}>
  <span>${name}</span><span class="time">${on ? `${clock(pos)} / ${clock(len)}` : time}</span>
  ${on && html`<span class="progress" aria-hidden="true"><span style=${{ width: `${((100 * pos) / len).toFixed(1)}%` }}></span></span>`}
</button></li>`;

function Open({ item, by, machine, steps, hint, problem, children }) {
  const { title } = item;
  return html`<main tabindex="-1" class="open" style=${colours(item)}>
    <header class="top"><${Back} tab=${view.tab} /><button class="off" type="button" onClick=${() => takeOff(item)}>Take off the shelf</button></header>
    <div class="pair">
      <div class="machine">${machine}</div>
      <div class="paper">
        <h1 class=${title.length > 50 ? 'longer' : title.length > 24 ? 'long' : ''}>${title}</h1>
        <p class="by">${by}</p>
        <div class="steps">${steps}</div>
        <p class=${problem || state.note ? 'hint problem' : 'hint'} role="status">${problem ? html`<${Trouble} error=${problem} />` : state.note || hint}</p>
        <ol class="tracks">${children}</ol>
        <a class="spotify" href=${item.url} target="_blank" rel="noreferrer">Listen on <${SpotifyLogo} /></a>
      </div>
    </div>
  </main>`;
}

function takeOff(item) {
  const { tab } = view;
  player.remove(tab, item.id);
  state.shelf = place(state.shelf, tab, state.shelf[tab].findIndex((other) => other?.id === item.id), null);
  location.hash = `#/${tab}`;
}

// ---- What is on, at the bottom of every other page

function Bar() {
  const { current: deck, last, problem } = player, tab = last === 'lp' ? 'albums' : 'podcasts';
  if (!deck || !['shelf', 'open'].includes(view.page) || (view.page === 'open' && view.tab === tab && view.id === deck.item.id)) return null;
  const name = last === 'tape' ? deck.episode.name : deck.down ? trackAt(deck.item, placeOf(deck)).name : 'On the turntable';
  return html`<aside class="bar" style=${colours(deck.item)}>
    <a class="now" href="#/${tab}/${deck.item.id}">${last === 'lp' ? html`<img src=${deck.item.cover} alt="" />` : html`<${LittleTape} />`}
      <span>${problem ? html`<strong role="status">${trouble(problem)}</strong>` : html`<strong class="line">${name}</strong><span class="line">${deck.item.title}</span>`}</span></a>
    <button class="toggle" type="button" aria-label=${last === 'lp' ? (deck.playing ? 'Lift the needle' : 'Lower the needle') : deck.playing ? 'Stop the tape' : 'Press play'} onClick=${() => (deck.playing ? player.stop() : player.play(last))}><${Icon} d=${deck.playing ? PAUSE : PLAY} filled /></button>
  </aside>`;
}

// ---- Where it plays

async function lookAround() {
  state.note = 'Looking for your Spotify apps.';
  draw();
  try {
    await player.findDevice(true);
    state.note = player.devices.length ? '' : 'No Spotify app found. Open it on your computer or phone, play something for a moment, and look again.';
  } catch (error) {
    state.note = trouble(error);
  }
  draw();
}

// For when something goes wrong that can't be seen from the outside.
async function copyDiary() {
  try {
    await navigator.clipboard.writeText([navigator.userAgent, ...spotify.diary].join('\n'));
    state.note = 'Copied. Paste it in a message to whoever looks after your Twaalf.';
  } catch {
    state.note = 'This browser does not let Twaalf copy.';
  }
  draw();
}

function Where() {
  return html`<main tabindex="-1" class="sheet">
    <${Back} tab=${view.tab} />
    <h1>Where should it play?</h1>
    <p>The sound comes from a Spotify app, at the quality that is set in that app.</p>
    <ul class="rows">${player.devices.map((device) => html`<li key=${device.id}><button class="row" type="button" aria-pressed=${device.id === player.device?.id} onClick=${() => player.choose(device)}><span><strong>${device.name}</strong>${device.id === player.device?.id ? 'It plays here.' : device.type}</span></button></li>`)}
      ${player.deaf.map((device) => html`<li class="row deaf"><span><strong>${device.name}</strong>Only listens to Spotify’s own app.</span></li>`)}</ul>
    ${state.note && html`<p role="status">${state.note}</p>`}
    <p><button class="plain" type="button" onClick=${lookAround}>Look again</button></p>
    <p><button class="plain" type="button" onClick=${copyDiary}>Copy what Spotify said</button></p>
    <p><button class="plain" type="button" onClick=${() => { player.stop(); spotify.signOut(); location.hash = ''; draw(); }}>Sign out</button></p>
  </main>`;
}

// ---- Signing in

function enter() {
  spotify.signIn().catch((error) => { state.refused = error; draw(); });
}

function SignIn() {
  return html`<main tabindex="-1" class="open" style=${colours({ ground: '#e4572e', ink: '#1a0f0a' })}>
    <div class="pair welcome">
      <div class="machine"><${Turntable} angle=${0} /></div>
      <div class="paper">
        <h1>Twaalf</h1>
        <p class="by">A shelf with room for twelve albums and six podcasts. You put the record on yourself.</p>
        <div class="steps"><button class="step" type="button" onClick=${enter}>Sign in with Spotify</button></div>
        <p class=${state.refused ? 'hint problem' : 'hint'} role="status">${state.refused ? trouble(state.refused) : 'You need Spotify Premium, and the Spotify app open on your computer or phone. The sound comes from there.'}</p>
      </div>
    </div>
  </main>`;
}

// ---- Putting it together

function App() {
  if (!spotify.signedIn()) return html`<div class="app"><${SignIn} /></div>`;
  const item = shown();
  return html`<div class="app ${view.page}">
    ${view.page === 'add' ? html`<${Add} />` : view.page === 'where' ? html`<${Where} />` : view.page !== 'open' ? html`<${Shelf} />` : view.tab === 'albums' ? html`<${Album} key=${item.id} album=${item} />` : html`<${Podcast} key=${item.id} show=${item} />`}
    <${Bar} />
  </div>`;
}

// A phone shows a strip above and below the page. They take the colour of what is on the screen.
function paintEdges() {
  const ground = !spotify.signedIn() ? '#e4572e' : view.page === 'open' ? shown()?.ground : null;
  if (ground) document.body.style.setProperty('--around', ground);
  else document.body.style.removeProperty('--around');
  document.querySelector('meta[name=theme-color]').content = ground ?? '#ffffff';
}

// A browser can report that an element lost the focus while it is being taken away, which asks for a new drawing
// in the middle of this one. That one has to wait, or the screen ends up in the wrong place.
let drawing = false, again = false;
function draw() {
  again = true;
  if (drawing) return;
  drawing = true;
  try {
    while (again) {
      again = false;
      const { current: deck, last } = player;
      document.title = deck?.playing ? `${last === 'lp' ? trackAt(deck.item, placeOf(deck)).name : deck.episode.name}, ${deck.item.title}` : 'Twaalf';
      render(html`<${App} />`, root);
      paintEdges();
    }
  } finally {
    drawing = false;
  }
}

// The address decides what is shown, so the back button of the browser works.
function follow() {
  const [, tab, what, slot] = location.hash.split('/');
  if (tab === 'where') Object.assign(view, { page: 'where', id: null });
  else Object.assign(view, { tab: tab === 'podcasts' ? 'podcasts' : 'albums', page: what === 'add' ? 'add' : what ? 'open' : 'shelf', id: what ?? null, slot: clamp(Number(slot) || 0, 0, PLACES[tab === 'podcasts' ? 'podcasts' : 'albums'] - 1) });
  if (view.page === 'open' && !shown()) Object.assign(view, { page: 'shelf', id: null });
  Object.assign(state, { over: null, note: '', query: '', hand: null, way: false });
  draw();
  if (!spotify.signedIn()) return;
  scrollTo(0, 0);
  document.querySelector('main').focus({ preventScroll: true });
  if (view.page === 'add') fill(view.tab);
  if (view.page === 'where') lookAround();
  if (view.tab === 'podcasts' && view.page === 'open') listen(shown(), 20);
  if (view.tab === 'podcasts' && view.page === 'shelf') state.shelf.podcasts.filter(Boolean).forEach((show) => listen(show, 1));
}

try {
  await spotify.finishSignIn();
} catch (error) {
  state.refused = error;
}
player.restore(state.shelf);
addEventListener('hashchange', follow);
// Something may have happened in Spotify while this page was out of sight.
function comeBack() {
  if (document.hidden || !spotify.signedIn()) return;
  if (player.waiting) player.wake();
  else player.look();
  if (view.page === 'add') fill(view.tab);
  if (view.page === 'where') lookAround();
}
document.addEventListener('visibilitychange', comeBack);
addEventListener('focus', comeBack);
setInterval(() => { if (!document.hidden && player.current?.playing) draw(); }, 1000);
follow();
if (spotify.signedIn()) {
  player.look();
  player.findDevice().catch((error) => { player.problem = error; draw(); });
}
