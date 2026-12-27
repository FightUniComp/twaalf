// A pretend Spotify for the tests. It answers accounts.spotify.com, api.spotify.com and i.scdn.co inside the test
// browser, so nothing leaves this computer. It plays in real time: tracks follow each other, orders take a moment
// to arrive, and after the last track Autoplay goes on with other music, as the real one does.
import { createHash } from 'node:crypto';

const COVERS = [['0e4a5a', 'f2c21a'], ['e2572b', '1b1b3a'], ['f2c21a', 'b32024'], ['1b1b3a', 'f4b4c4'], ['b32024', 'f7f3e8'], ['a8d2e8', '0b2a4a'], ['f4b4c4', '7a1f3d'], ['111111', 'd9d9d5'], ['2a6236', 'f1e9c9'], ['d9d9d5', 'e2572b'], ['47307c', 'f2c21a'], ['c9d6a3', '1f3a1a']];
const TITLES = ['Low Tide Radio', 'Paper Motorway', 'The Long Vowel', 'Night Bus Home', 'Nine Small Rooms', 'Salt Ledger', 'Glasshouse Weather', 'Milk and Thunder', 'Orchard Arithmetic', 'Kilometre Zero', 'Slow Elevator', 'Songs for a House with Too Many Stairs'];
const PODCASTS = ['Kettle and Comet', 'The Slow Ferry', 'Cartographers at Lunch', 'Small Engines', 'Notes from the Night Desk', 'Half a Loaf', 'The Quiet Carriage'];

const cover = (n) => [640, 300, 64].map((size) => ({ url: `https://i.scdn.co/image/${n}-${size}`, width: size, height: size }));
const link = (kind, id) => ({ spotify: `https://open.spotify.com/${kind}/${id}` });

// An album that is saved in the library. `lengths` are its tracks, in milliseconds.
export function makeAlbum(n, lengths = Array.from({ length: 8 }, (_, i) => 180_000 + i * 10_000)) {
  const id = `album${n}`, uri = `spotify:album:${id}`;
  const tracks = lengths.map((duration_ms, i) => ({ id: `${id}x${i}`, uri: `spotify:track:${id}x${i}`, name: `${TITLES[n % 12]}, part ${i + 1}`, duration_ms, track_number: i + 1 }));
  return { id, uri, name: n < 12 ? TITLES[n] : `${TITLES[n % 12]} ${n}`, external_urls: link('album', id), images: cover(n), artists: [{ name: `Artist ${n}` }], release_date: `${1970 + (n % 50)}-05-01`, total_tracks: tracks.length, tracks };
}

export function makeShow(n, episodes = 24) {
  const id = `show${n}`, uri = `spotify:show:${id}`;
  return { id, uri, name: PODCASTS[n % 7], publisher: `Publisher ${n}`, external_urls: link('show', id), images: cover(n + 4), episodes: Array.from({ length: episodes }, (_, i) => ({ id: `${id}x${i}`, uri: `spotify:episode:${id}x${i}`, name: `Episode ${episodes - i} of ${PODCASTS[n % 7]}`, duration_ms: 1_800_000, release_date: new Date(Date.UTC(2026, 11, 20 - i * 7)).toISOString().slice(0, 10), resume_point: { fully_played: false, resume_position_ms: 0 } })) };
}

const RADIO = { uri: 'spotify:track:radio', name: 'Something else', duration_ms: 200_000, album: { uri: 'spotify:album:radio' } };

export class PretendSpotify {
  albums = Array.from({ length: 130 }, (_, n) => makeAlbum(n));
  shows = Array.from({ length: 7 }, (_, n) => makeShow(n));
  devices = [{ id: 'laptop', name: 'Laptop', type: 'Computer', is_active: true, is_restricted: false }, { id: 'phone', name: 'Phone', type: 'Smartphone', is_active: false, is_restricted: false }];
  lag = 250; // how long an order is on its way
  slow = 0; // how long it takes to say yes to one
  autoplay = true;
  shuffle = true;
  repeat = 'context';
  albumWays = { uri: 'works', uris: 'works', position: 'works' }; // or 'silent', or the message of a refusal
  episodeWays = { uris: 'works', context: 'works' };
  asleep = []; // the ids of devices that take every order and do nothing
  refuse = {}; // the answer to a path, instead of the real one: { '/me/player/play': [status, message, reason] }
  offline = false;
  signIn = {}; // `error` when the visitor says no, `state` when somebody tampered with it
  calls = []; // every order: { method, path, query, body }
  sounded = []; // the uri of everything that could be heard
  token = 'token-0'; // the one that is valid now
  refreshable = true;
  #issued = 0;
  #deck = null; // { list, index, at, since, context }, `since` is null while it is paused
  #news = { until: 0 }; // `old` is what it goes on telling until then

  // ---- What it is doing now

  #settle() {
    const deck = this.#deck;
    while (deck?.since && deck.at + Date.now() - deck.since >= deck.list[deck.index].duration_ms) {
      deck.since += deck.list[deck.index].duration_ms - deck.at;
      deck.at = 0;
      deck.index += 1;
      if (deck.index < deck.list.length) this.#hear(deck);
      else if (this.autoplay && deck.list[0] !== RADIO) {
        Object.assign(deck, { list: [RADIO], index: 0, context: null });
        this.#hear(deck);
      } else Object.assign(deck, { index: 0, since: null });
    }
    return deck;
  }

  #hear(deck) { this.sounded.push(deck.list[deck.index].uri); }

  get playing() {
    const deck = this.#settle();
    if (!deck) return null;
    return { uri: deck.list[deck.index].uri, at: deck.at + (deck.since ? Date.now() - deck.since : 0), sound: deck.since !== null, context: deck.context };
  }

  start(list, index, at, context = null) {
    this.#settle();
    this.#deck = { list, index, at, since: Date.now(), context };
    this.#hear(this.#deck);
  }

  startAlbum(album, index = 0, at = 0) {
    this.start(album.tracks.map((track) => ({ ...track, album: { uri: album.uri } })), index, at, album.uri);
  }

  pause() {
    const deck = this.#settle();
    if (deck?.since) Object.assign(deck, { at: deck.at + Date.now() - deck.since, since: null });
  }

  resume() {
    const deck = this.#settle();
    if (deck && !deck.since) deck.since = Date.now();
  }

  // Makes it go on about what it does now, whatever it does next. The real one can do that for days.
  freeze(ms = Infinity) { this.#news = { old: this.playing && this.#state(), until: Date.now() + ms }; }

  orders(path) { return this.calls.filter((call) => call.path === path); }

  // ---- Answering the browser

  async attach(context) {
    await context.route(/^https:\/\/fonts\./, (route) => route.abort());
    await context.route('https://i.scdn.co/**', (route) => {
      const [ground, ink] = COVERS[parseInt(route.request().url().split('/').pop(), 10) % 12];
      return route.fulfill({ contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 10 10"><path fill="#${ground}" d="M0 0h10v10H0z"/><circle cx="6.4" cy="6.2" r="2.1" fill="#${ink}"/></svg>` });
    });
    await context.route('https://accounts.spotify.com/**', (route) => this.#accounts(route));
    await context.route('https://api.spotify.com/v1/**', (route) => this.#api(route));
  }

  async #accounts(route) {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname === '/authorize') {
      this.asked = Object.fromEntries(url.searchParams);
      const { error, state = this.asked.state } = this.signIn;
      const answer = new URLSearchParams({ state, ...(error ? { error } : { code: 'a-code' }) });
      return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(`${this.asked.redirect_uri}?${answer}`)})</script>` });
    }
    const given = Object.fromEntries(new URLSearchParams(request.postData()));
    const genuine = given.grant_type === 'refresh_token' ? this.refreshable : createHash('sha256').update(given.code_verifier).digest('base64url') === this.asked.code_challenge;
    if (!genuine) return this.#json(route, 400, { error: 'invalid_grant' });
    this.#issued += 1;
    this.token = `token-${this.#issued}`;
    return this.#json(route, 200, { access_token: this.token, expires_in: 3600, ...(given.code && { refresh_token: 'refresh' }) });
  }

  #json(route, status, body = '') {
    return route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: body && JSON.stringify(body) });
  }

  async #api(route) {
    if (this.offline) return route.abort();
    const request = route.request(), url = new URL(request.url()), method = request.method(), path = url.pathname.slice(3);
    const query = Object.fromEntries(url.searchParams), body = request.postDataJSON();
    const answer = (value) => this.#json(route, 200, value), done = () => this.#json(route, 204), refuse = (status, message, reason) => this.#json(route, status, { error: { status, message, reason } });
    const page = (items) => answer({ total: items.length, items: items.slice(Number(query.offset ?? 0), Number(query.offset ?? 0) + Number(query.limit)) });
    if (request.headers().authorization !== `Bearer ${this.token}`) return refuse(401, 'The access token expired');
    this.calls.push({ method, path, query, body });
    if (this.refuse[path]) return refuse(...this.refuse[path]);
    const [, kind, id, part] = path.split('/');
    if (path === '/me/albums') return page(this.albums.map((album) => ({ album: { ...album, tracks: { items: album.tracks.slice(0, 50) } } })));
    if (path === '/me/shows') return page(this.shows.map(({ episodes, ...show }) => ({ show })));
    if (kind === 'albums' && part === 'tracks') return page(this.albums.find((album) => album.id === id).tracks);
    if (kind === 'shows' && part === 'episodes') return page(this.shows.find((show) => show.id === id).episodes);
    if (path === '/me/player/devices') return answer({ devices: this.devices });
    if (path === '/me/player' && method === 'GET') {
      const news = Date.now() < this.#news.until ? this.#news.old : this.playing && this.#state();
      return news ? answer(news) : done();
    }

    // The rest are orders. They need a device, and arrive a little later.
    const wanted = body?.device_ids?.[0] ?? query.device_id, device = this.devices.find((d) => (wanted ? d.id === wanted : d.is_active));
    if (!device) return refuse(404, 'Device not found', 'NO_ACTIVE_DEVICE');
    if (device.is_restricted) return refuse(403, 'Player command failed: Restricted device', 'DEVICE_NOT_CONTROLLABLE');
    const work = this.#order(path, query, body);
    if (typeof work === 'string') return refuse(work.startsWith('Player command failed') ? 403 : 400, work);
    if (!this.asleep.includes(device.id)) setTimeout(() => {
      for (const other of this.devices) other.is_active = other === device;
      work();
    }, this.lag);
    await new Promise((ready) => { setTimeout(ready, this.slow); });
    return done();
  }

  // What an order does when it arrives, or the message of a refusal.
  #order(path, query, body) {
    if (path === '/me/player') return () => (body.play ? this.resume() : null);
    if (path === '/me/player/pause') return this.playing?.sound ? () => this.pause() : 'Player command failed: Restriction violated';
    if (path === '/me/player/seek') return () => { this.#settle(); Object.assign(this.#deck, { at: Number(query.position_ms), since: Date.now() }); };
    if (path === '/me/player/shuffle') return () => { this.shuffle = query.state === 'true'; };
    if (path === '/me/player/repeat') return () => { this.repeat = query.state; };
    if (path === '/me/player/queue') return () => { this.queued = query.uri; };
    const episodes = this.shows.flatMap((show) => show.episodes);
    if (path === '/me/player/next') return () => this.start([episodes.find((episode) => episode.uri === this.queued)], 0, 0);
    if (path !== '/me/player/play') throw new Error(`The pretend Spotify does not know ${path}`);
    const album = this.albums.find(({ uri, tracks }) => uri === body.context_uri || tracks.some((track) => track.uri === body.uris?.[0]));
    const manner = album ? this.albumWays[body.uris ? 'uris' : body.offset.uri ? 'uri' : 'position'] : this.episodeWays[body.uris ? 'uris' : 'context'];
    if (manner === 'silent') return () => {};
    if (manner !== 'works') return manner;
    if (!album) return () => this.start([episodes.find((episode) => episode.uri === (body.uris?.[0] ?? body.offset.uri))], 0, body.position_ms, body.context_uri);
    if (body.uris) return () => this.start(body.uris.map((uri) => ({ ...album.tracks.find((track) => track.uri === uri), album: { uri: album.uri } })), body.offset.position, body.position_ms);
    return () => this.startAlbum(album, body.offset.position ?? album.tracks.findIndex((track) => track.uri === body.offset.uri), body.position_ms);
  }

  #state() {
    const deck = this.#deck;
    return { device: this.devices.find((device) => device.is_active), is_playing: deck.since !== null, progress_ms: this.playing.at, shuffle_state: this.shuffle, repeat_state: this.repeat, context: deck.context && { uri: deck.context }, item: deck.list[deck.index] };
  }
}
