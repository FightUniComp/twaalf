// The turntable and the tape player. They make no sound: the Spotify app does that, at the quality that is set there.
// This gives Spotify its orders, and keeps the arm and the reels in step with what Spotify really does.
import * as spotify from './spotify.js';
import { sleep } from './sleep.js';

const { SpotifyError } = spotify;
const DECKS = 'twaalf.decks', DEVICE = 'twaalf.device', WAY = { lp: 'twaalf.album-way', tape: 'twaalf.episode-way' };
const HERE = [/iPhone|Android/.test(navigator.userAgent) ? 'smartphone' : 'computer', 'tablet']; // what this page can be open on, as Spotify calls it
const PATIENCE = 5000; // how long Spotify may take to do what it was told
const WANTED = 120_000; // after this long nobody expects the sound any more that they asked for
const LAST_GROOVE = 700; // stop this long before the end, because the order to stop needs time to arrive
const now = () => performance.now();
const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const kindOf = (device) => device.type?.toLowerCase();

// Every position is in milliseconds from the start of the record or the tape.
export const placeOf = (deck) => (deck.playing ? Math.min(deck.len, deck.pos + now() - deck.since) : deck.pos);
export const trackAt = (album, pos) => album.tracks.findLast((track) => pos >= track.at) ?? album.tracks[0];

// Finds the track that Spotify plays. It can be the same recording from another release, under another uri.
const trackOf = ({ tracks }, { uri, linked_from: asked, name, duration_ms: len }) => tracks.find((track) => track.uri === uri) ?? tracks.find((track) => track.uri === asked?.uri || (track.name === name && Math.abs(track.len - len) < 2000));

export class Player {
  lp = null; // { item: album, len, pos, since, down, playing }
  tape = null; // { item: podcast, episode, len, pos, since, playing }
  last = 'lp'; // which of the two was used last
  problem = null; // the SpotifyError that stands in the way
  slow = false; // whether Spotify was told to start and stayed silent, so that another way is being tried
  device = null;
  devices = [];
  deaf = []; // the devices that take no orders from other apps than Spotify's own, a Sonos for one
  heard = {}; // where each tape was stopped, by episode
  #turn = 0; // goes up with every order, so that late answers to older ones can be ignored
  #due = 0; // until when an order may still be on its way, or 0 when Spotify has done it
  #asked = 0; // when a hand asked for sound that has not been heard yet, or 0
  #ways = []; // the ways to start that are left to try, each with its name
  #way = null; // the name of the one that is being tried
  #refusal = null; // what Spotify said to the ones before it
  #alarm = 0;
  #near = false;

  constructor(changed) { this.changed = changed; }

  get current() { return this[this.last]; }

  // Finds back what was on the turntable and in the tape player before the page was closed.
  restore(shelf) {
    const kept = read(DECKS);
    const album = shelf.albums.find((item) => item && item.id === kept?.lp?.id), show = shelf.podcasts.find((item) => item && item.id === kept?.tape?.id);
    if (album) this.lp = { item: album, len: album.len, pos: kept.lp.pos, since: 0, down: kept.lp.down, playing: false };
    if (show) this.tape = { item: show, episode: kept.tape.episode, len: kept.tape.episode.len, pos: kept.tape.pos, since: 0, playing: false };
    this.last = kept?.last === 'tape' && show ? 'tape' : 'lp';
  }

  #tell() {
    const { lp, tape, last } = this;
    localStorage.setItem(DECKS, JSON.stringify({
      last,
      lp: lp && { id: lp.item.id, pos: placeOf(lp), down: lp.down },
      tape: tape && { id: tape.item.id, episode: tape.episode, pos: placeOf(tape) },
    }));
    this.changed();
  }

  // ---- What a hand can do

  putOn(album) {
    this.#hush();
    this.lp = { item: album, len: album.len, pos: 0, since: 0, down: false, playing: false };
    this.last = 'lp';
    this.#tell();
  }

  insert(show, episode) {
    this.#hush();
    this.tape = { item: show, episode, len: episode.len, pos: this.heard[episode.uri] ?? episode.heard, since: 0, playing: false };
    this.last = 'tape';
    this.#tell();
  }

  // Lowers the needle, or presses play. Leave `pos` out to go on where it stopped.
  async play(which, pos) {
    const deck = this[which], other = this[which === 'lp' ? 'tape' : 'lp'];
    if (other?.playing) this.#halt(other);
    deck.pos = pos ?? placeOf(deck);
    if (which === 'lp') deck.down = true;
    this.last = which;
    this.#asked = Date.now();
    await this.#start();
  }

  // Whether somebody asked for sound a moment ago that has not been heard yet. A phone puts Spotify to sleep when it has been
  // quiet for a while, and only opening it there wakes it up.
  get waiting() { return Date.now() - this.#asked < WANTED; }

  // Asks for that sound again, now that Spotify may have woken up. Leaves other music alone.
  async wake() {
    this.#alarm += 1;
    this.#due = 0;
    const turn = this.#turn += 1, heard = await spotify.playback().catch(() => null);
    if (turn !== this.#turn || !this.waiting) return;
    if (!heard?.is_playing) return this.#start();
    if (!this.#ours(heard)) { // somebody chose something else there
      this.#asked = 0;
      this.#fail(null, this.current.pos);
    }
    this.look();
  }

  // Lifts the needle, or presses stop.
  stop() {
    this.#hush();
    this.#tell();
  }

  // Puts the arm back on its rest.
  rest() {
    this.#hush();
    Object.assign(this.lp, { pos: 0, down: false });
    this.#tell();
  }

  async skip(ms) {
    const { tape } = this, to = Math.max(0, Math.min(tape.len - 1000, placeOf(tape) + ms));
    if (tape.playing) return this.play('tape', to);
    tape.pos = to;
    this.#tell();
  }

  remove(tab, id) {
    const which = tab === 'albums' ? 'lp' : 'tape', other = which === 'lp' ? 'tape' : 'lp';
    if (this[which]?.item.id !== id) return;
    if (this.last === which) this.#hush();
    this[which] = null;
    if (this.last === which && this[other]) this.last = other;
    this.#tell();
  }

  async choose(device) {
    this.device = device;
    localStorage.setItem(DEVICE, JSON.stringify({ id: device.id, name: device.name }));
    this.problem = null;
    this.changed();
    if (this.waiting) return this.#start();
    if (!this.current?.playing) return;
    try {
      await spotify.transfer(device.id, true);
      this.#lookIn(1500);
    } catch (error) {
      this.#fail(error, placeOf(this.current));
    }
  }

  // ---- Orders to Spotify

  // Whether it plays on what this page is open on, as far as anyone can tell from here.
  get here() { return !this.device || HERE.includes(kindOf(this.device)); }

  // The device that was chosen here before, or else the one that this page is open on, also when it is asleep. Never another
  // one by itself: that may be in another room.
  async findDevice(again = false) {
    if (this.device && !this.device.is_restricted && !again) return this.device;
    await this.#list();
    const kept = read(DEVICE), all = this.devices, near = HERE.flatMap((kind) => all.filter((d) => kindOf(d) === kind).sort((a, b) => b.is_active - a.is_active));
    this.device = all.find((d) => d.id === kept?.id) ?? all.find((d) => d.name === kept?.name) ?? near[0] ?? (this.device?.is_restricted ? null : this.device);
    this.changed();
    return this.device;
  }

  async #list() {
    const found = await spotify.devices();
    this.devices = found.filter((d) => d.id && !d.is_restricted);
    this.deaf = found.filter((d) => d.is_restricted);
  }

  // A device can get a new id, so an order that finds nobody home is given once more to the one with the same name.
  async #order(work) {
    let device = await this.findDevice();
    if (!device) throw new SpotifyError(404, 'NO_DEVICE');
    const { name } = device;
    for (let tries = 0; device && tries < 2; tries += 1) {
      this.device = device;
      try {
        return await work(device.id);
      } catch (error) {
        if (error.status !== 404) throw error;
      }
      await this.#list();
      device = this.devices.find((d) => d.name === name);
    }
    throw new SpotifyError(404, 'ASLEEP', name);
  }

  // A device can refuse a way to start, or say yes and stay silent, and Spotify documents none of that. So there are three
  // ways for a record and three for a tape. The one that worked last time goes first.
  #start() {
    const deck = this.current, ways = this.last === 'lp' ? this.#albumWays(deck) : this.#episodeWays(deck), known = localStorage.getItem(WAY[this.last]);
    this.#ways = Object.entries(ways).sort(([a], [b]) => (b === known) - (a === known));
    this.#refusal = null;
    this.#near = false;
    Object.assign(this, { problem: null, slow: false });
    return this.#tryNext();
  }

  #albumWays({ item, pos }) {
    const track = trackAt(item, pos), first = item.tracks.indexOf(track), position_ms = Math.round(pos - track.at);
    return {
      album: (id) => spotify.play(id, { context_uri: item.uri, offset: { uri: track.uri }, position_ms }),
      tracks: (id) => spotify.play(id, { uris: item.tracks.slice(first).map(({ uri }) => uri), offset: { position: 0 }, position_ms }),
      woken: async (id) => {
        const turn = this.#turn;
        await spotify.transfer(id, false);
        await sleep(1000);
        if (turn === this.#turn) await spotify.play(id, { context_uri: item.uri, offset: { position: first }, position_ms });
      },
    };
  }

  #episodeWays({ item, episode, pos }) {
    const position_ms = Math.round(pos);
    return {
      episode: (id) => spotify.play(id, { uris: [episode.uri], position_ms }),
      podcast: (id) => spotify.play(id, { context_uri: item.uri, offset: { uri: episode.uri }, position_ms }),
      queue: async (id) => {
        await spotify.queue(id, episode.uri);
        await spotify.next(id);
        await sleep(1000);
        if (position_ms > 1500) await spotify.seek(id, position_ms);
      },
    };
  }

  async #tryNext() {
    const deck = this.current, turn = this.#turn += 1, [way, work] = this.#ways.shift();
    this.#way = way;
    this.#due = Infinity;
    Object.assign(deck, { since: now(), playing: true });
    this.#tell();
    try {
      await this.#order(work);
      if (turn !== this.#turn) return;
      deck.since = now();
      this.#due = now() + PATIENCE;
      this.#lookIn(900);
    } catch (error) {
      if (turn === this.#turn) this.#notHeard(error);
    }
  }

  // Spotify refused to start, or said yes and stayed silent.
  #notHeard(error) {
    const { status, reason } = error, silent = reason === 'SILENT';
    if ([401, 429].includes(status) || reason === 'PREMIUM_REQUIRED') this.#asked = 0; // asking again would not help
    if (!silent) this.#refusal = error;
    this.slow ||= silent;
    if ((silent || [400, 403].includes(status) || status >= 500) && this.#ways.length && this.waiting) return this.#tryNext();
    this.#fail(this.#refusal ?? error, this.current.pos);
    this.#lookIn(5000); // it may still come
  }

  // Notes where a deck is and marks it as silent. Does not tell Spotify.
  #halt(deck) {
    Object.assign(deck, { pos: placeOf(deck), playing: false });
    if (deck.episode) this.heard[deck.episode.uri] = deck.pos;
  }

  // Stops whatever plays.
  #hush() {
    Object.assign(this, { problem: null, slow: false });
    this.#asked = 0;
    const deck = this.current;
    if (!deck?.playing) return;
    this.#turn += 1;
    this.#halt(deck);
    this.#pause();
    this.#due = now() + PATIENCE;
    this.#lookIn(1000);
  }

  #pause() {
    spotify.pause().catch(() => {}); // to Spotify it is an error to pause what is already silent
  }

  #fail(error, pos) {
    this.#turn += 1;
    this.#due = 0;
    this.#way = null;
    Object.assign(this, { problem: error, slow: false });
    if (this.current) Object.assign(this.current, { pos, playing: false });
    this.#tell();
  }

  // ---- Staying in step

  #lookIn(ms) {
    const alarm = this.#alarm += 1;
    sleep(ms).then(() => { if (alarm === this.#alarm) this.look(); });
  }

  // Which of the two decks is Spotify playing, if any?
  #ours(heard) {
    const { lp, tape } = this, item = heard?.is_playing && heard.item;
    if (!item) return null;
    if (item.uri === tape?.episode.uri) return 'tape';
    return lp && ([heard.context?.uri, item.album?.uri].includes(lp.item.uri) || trackOf(lp.item, item)) ? 'lp' : null;
  }

  #posOf(which, { item, progress_ms }) {
    if (which === 'tape') return progress_ms;
    const track = trackOf(this.lp.item, item);
    return track ? track.at + progress_ms : placeOf(this.lp);
  }

  // Asks Spotify what it is doing and moves the arm or the reels to match.
  async look() {
    const turn = this.#turn;
    let heard;
    try {
      heard = await spotify.playback();
    } catch (error) {
      if (turn !== this.#turn) return;
      if (error.status === 401) this.#fail(error, this.current ? placeOf(this.current) : 0);
      else if (this.current?.playing) this.#lookIn(15_000);
      return;
    }
    if (turn !== this.#turn) return;
    if (heard?.is_playing && !heard.item && !(this.#due > 0 && now() > this.#due)) return this.#lookIn(2000); // between two tracks
    const deck = this.current, which = this.#ours(heard), pos = which && this.#posOf(which, heard);
    const obeyed = deck?.playing ? which === this.last && Math.abs(pos - placeOf(deck)) < 4000 : !which;
    if (!obeyed && now() < this.#due) return this.#lookIn(700);
    const ignored = !obeyed && this.#due > 0;
    this.#due = 0;
    if (ignored && deck?.playing && which !== this.last) return this.#notHeard(new SpotifyError(0, 'SILENT', this.device?.name));
    if (which) this.#follow(which, pos, heard, ignored && !deck?.playing ? new SpotifyError(0, 'STILL_PLAYING') : null);
    else if (deck?.playing) {
      if (deck.len - placeOf(deck) < 10_000) return this.#finish();
      // Somebody pressed pause in Spotify, or chose something else there.
      const paused = this.#ours({ ...heard, is_playing: true });
      this.#halt(deck);
      if (paused === this.last) deck.pos = this.#posOf(paused, heard);
      this.#tell();
    }
    this.#plan();
  }

  #follow(which, pos, heard, problem) {
    const deck = this[which], { current } = this;
    if (current !== deck && current?.playing) this.#halt(current);
    if (this.#way && which === this.last) localStorage.setItem(WAY[which], this.#way);
    this.#way = null;
    this.#asked = 0;
    Object.assign(deck, { pos, since: now(), playing: true });
    if (which === 'lp') deck.down = true;
    Object.assign(this, { last: which, problem, slow: false, device: heard.device ?? this.device });
    this.#tell();
    // A record has one order and one end.
    if (which === 'lp' && (heard.shuffle_state || heard.repeat_state !== 'off')) spotify.inOrder(heard.device?.id).catch(() => {});
  }

  // Spotify counts requests, so look no more often than is needed to be right about the end.
  #plan() {
    const deck = this.current;
    if (!deck?.playing) return;
    const left = deck.len - placeOf(deck);
    if (left > 12_000) {
      this.#near = false;
      this.#lookIn(Math.min(document.hidden ? 60_000 : 15_000, left - 10_000));
    } else if (!this.#near) {
      this.#near = true;
      this.#lookIn(0);
    } else {
      const turn = this.#turn;
      sleep(left - LAST_GROOVE).then(() => { if (turn === this.#turn) this.#finish(); });
    }
  }

  // The last groove: the arm goes back to its rest, and nothing else starts.
  async #finish() {
    const deck = this.current, turn = this.#turn += 1;
    Object.assign(deck, { pos: 0, playing: false });
    if (deck.episode) this.heard[deck.episode.uri] = 0;
    else deck.down = false;
    this.#tell();
    this.#pause();
    // Autoplay goes on with other music when the order to stop came too late.
    await sleep(1500);
    const heard = await spotify.playback().catch(() => null);
    if (heard?.is_playing && turn === this.#turn) this.#pause();
  }
}
