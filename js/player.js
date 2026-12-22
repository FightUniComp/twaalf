// The turntable and the tape player. They make no sound: the Spotify app does that, at the quality that is set there.
// This gives Spotify its orders, and keeps the arm and the reels in step with what Spotify really does.
import * as spotify from './spotify.js';
import { sleep } from './sleep.js';

const { SpotifyError } = spotify;
const DECKS = 'twaalf.decks', DEVICE = 'twaalf.device', WAY = 'twaalf.episode-way';
const PATIENCE = 6000; // how long Spotify may take to do what it was told
const LAST_GROOVE = 700; // stop this long before the end, because the order to stop needs time to arrive
const now = () => performance.now();
const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };

// Every position is in milliseconds from the start of the record or the tape.
export const placeOf = (deck) => (deck.playing ? Math.min(deck.len, deck.pos + now() - deck.since) : deck.pos);
export const trackAt = (album, pos) => album.tracks.findLast((track) => pos >= track.at) ?? album.tracks[0];

export class Player {
  lp = null; // { item: album, len, pos, since, down, playing }
  tape = null; // { item: podcast, episode, len, pos, since, playing }
  last = 'lp'; // which of the two was used last
  problem = null; // the SpotifyError that stands in the way
  device = null;
  devices = [];
  deaf = []; // the devices that take no orders from other apps than Spotify's own, a Sonos for one
  heard = {}; // where each tape was stopped, by episode
  #turn = 0; // goes up with every order, so that late answers to older ones can be ignored
  #due = 0; // until when an order may still be on its way, or 0 when Spotify has done it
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
    const from = pos ?? placeOf(deck), turn = this.#turn += 1;
    Object.assign(deck, { pos: from, since: now(), playing: true });
    if (which === 'lp') deck.down = true;
    this.last = which;
    this.problem = null;
    this.#near = false;
    this.#due = Infinity;
    this.#tell();
    try {
      await (which === 'lp' ? this.#startAlbum(deck, from) : this.#startEpisode(deck, from));
      if (turn !== this.#turn) return;
      deck.since = now();
      this.#due = now() + PATIENCE;
      this.#lookIn(900);
    } catch (error) {
      if (turn === this.#turn) this.#fail(error, from);
    }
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
    if (this[which].playing) this.#hush();
    this[which] = null;
    if (this.last === which && this[other]) this.last = other;
    this.#tell();
  }

  async choose(device) {
    this.device = device;
    localStorage.setItem(DEVICE, JSON.stringify({ id: device.id, name: device.name }));
    this.problem = null;
    this.changed();
    if (!this.current?.playing) return;
    try {
      await spotify.transfer(device.id, true);
      this.#lookIn(1500);
    } catch (error) {
      this.#fail(error, placeOf(this.current));
    }
  }

  // ---- Orders to Spotify

  // The device that was chosen here before, or else the one that Spotify used last.
  async findDevice(again = false) {
    if (this.device && !this.device.is_restricted && !again) return this.device;
    const kept = read(DEVICE), found = await spotify.devices(), all = found.filter((d) => d.id && !d.is_restricted);
    Object.assign(this, { devices: all, deaf: found.filter((d) => d.is_restricted) });
    this.device = all.find((d) => d.id === kept?.id) ?? all.find((d) => d.name === kept?.name) ?? all.find((d) => d.is_active) ?? all[0] ?? null;
    this.changed();
    return this.device;
  }

  // A device can disappear or get a new id, so an order that finds nobody home is given once more to a fresh one.
  async #order(work) {
    const give = async (again) => {
      const device = await this.findDevice(again);
      if (!device) throw new SpotifyError(404, 'NO_DEVICE');
      return work(device.id);
    };
    try {
      return await give(false);
    } catch (error) {
      if (error.status !== 404 || error.reason === 'NO_DEVICE') throw error;
      return give(true);
    }
  }

  #startAlbum({ item }, pos) {
    const track = trackAt(item, pos);
    return this.#order((id) => spotify.play(id, { context_uri: item.uri, offset: { uri: track.uri }, position_ms: Math.round(pos - track.at) }));
  }

  // Spotify documents this for music only. There are three ways that may work, so find the one that does and stay with it.
  async #startEpisode({ item, episode }, pos) {
    const position_ms = Math.round(pos), turn = this.#turn, known = localStorage.getItem(WAY);
    const ways = {
      episode: (id) => spotify.play(id, { uris: [episode.uri], position_ms }),
      podcast: (id) => spotify.play(id, { context_uri: item.uri, offset: { uri: episode.uri }, position_ms }),
      queue: async (id) => {
        await spotify.queue(id, episode.uri);
        await spotify.next(id);
        await sleep(1000);
        if (position_ms > 1500) await spotify.seek(id, position_ms);
      },
    };
    for (const way of new Set([known, ...Object.keys(ways)].filter((name) => name in ways))) {
      try {
        await this.#order(ways[way]);
        if (turn !== this.#turn || way === known) return;
        if (await this.#hears(episode.uri)) return localStorage.setItem(WAY, way);
      } catch (error) {
        if (![400, 403].includes(error.status) || error.reason === 'PREMIUM_REQUIRED') throw error;
      }
      if (turn !== this.#turn) return;
    }
    throw new SpotifyError(0, 'NO_EPISODE');
  }

  async #hears(uri) {
    for (let look = 0; look < 6; look += 1) {
      await sleep(700);
      const heard = await spotify.playback();
      if (heard?.is_playing && heard.item?.uri === uri) return true;
    }
    return false;
  }

  // Notes where a deck is and marks it as silent. Does not tell Spotify.
  #halt(deck) {
    Object.assign(deck, { pos: placeOf(deck), playing: false });
    if (deck.episode) this.heard[deck.episode.uri] = deck.pos;
  }

  // Stops whatever plays.
  #hush() {
    this.problem = null;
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
    this.problem = error;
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
    const { lp, tape } = this, uri = heard?.is_playing && heard.item?.uri;
    if (!uri) return null;
    if (uri === tape?.episode.uri) return 'tape';
    return lp && [heard.context?.uri, heard.item.album?.uri].includes(lp.item.uri) ? 'lp' : null;
  }

  #posOf(which, { item, progress_ms }) {
    if (which === 'tape') return progress_ms;
    const { tracks } = this.lp.item, track = tracks.find((t) => t.uri === item.uri) ?? tracks.find((t) => t.name === item.name);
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
    if (heard?.is_playing && !heard.item) return this.#lookIn(2000); // between two tracks
    const deck = this.current, which = this.#ours(heard), pos = which && this.#posOf(which, heard);
    const obeyed = deck?.playing ? which === this.last && Math.abs(pos - placeOf(deck)) < 4000 : !which;
    if (!obeyed && now() < this.#due) return this.#lookIn(700);
    const ignored = !obeyed && this.#due > 0;
    this.#due = 0;
    if (which) this.#follow(which, pos, heard, ignored && !deck?.playing ? new SpotifyError(0, 'STILL_PLAYING') : null);
    else if (deck?.playing) {
      if (ignored) return this.#gaveUp(deck);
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
    Object.assign(deck, { pos, since: now(), playing: true });
    if (which === 'lp') deck.down = true;
    Object.assign(this, { last: which, problem, device: heard.device ?? this.device });
    this.#tell();
    // A record has one order and one end.
    if (which === 'lp' && (heard.shuffle_state || heard.repeat_state !== 'off')) spotify.inOrder(heard.device?.id).catch(() => {});
  }

  // Spotify took the order, but nothing happened. It may still come, so look once more.
  #gaveUp(deck) {
    localStorage.removeItem(WAY);
    this.#fail(new SpotifyError(0, 'SILENT'), deck.pos);
    this.#lookIn(5000);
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
