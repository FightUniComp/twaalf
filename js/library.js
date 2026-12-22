// The shelf, which lives in this browser, and the Spotify library that it is filled from.
import * as spotify from './spotify.js';
import { coloursOf } from './colour.js';

export const PLACES = { albums: 12, podcasts: 6 };
const SHELF = 'twaalf.shelf';
const PAGE = 50; // the most Spotify gives at once

// ---- The shelf: fixed places, null is a gap

const empty = () => ({ albums: Array(PLACES.albums).fill(null), podcasts: Array(PLACES.podcasts).fill(null) });

export function readShelf() {
  try {
    const kept = JSON.parse(localStorage.getItem(SHELF));
    const shelf = empty();
    for (const tab of Object.keys(shelf)) shelf[tab] = shelf[tab].map((_, place) => kept[tab][place] ?? null);
    return shelf;
  } catch {
    return empty();
  }
}

export function place(shelf, tab, slot, item) {
  const next = { ...shelf, [tab]: shelf[tab].with(slot, item) };
  localStorage.setItem(SHELF, JSON.stringify(next));
  return next;
}

// ---- The library

const picture = (images = [], width) => (images.filter((image) => image.width >= width).sort((a, b) => a.width - b.width)[0] ?? images[0])?.url ?? '';
const names = (artists) => artists.map((artist) => artist.name).join(', ');

// Goes through everything that is saved, a page at a time, and hands over what there is so far.
// Stops as soon as `show` returns false.
const complete = {}; // the whole list as it was last time, by tab
export async function browse(tab, show) {
  const load = tab === 'albums' ? spotify.savedAlbums : spotify.savedShows;
  const all = [];
  for (let offset = 0; ; offset += PAGE) {
    const items = await load(PAGE, offset);
    all.push(...items.filter(Boolean).map((raw) => ({ id: raw.id, title: raw.name, artist: tab === 'albums' ? names(raw.artists) : raw.publisher ?? '', small: picture(raw.images, 144), raw })));
    // The newest come first, so when those are all known, the rest has not changed either.
    if (offset === 0 && complete[tab] && all.every(({ id }) => complete[tab].some((item) => item.id === id))) return show(complete[tab], true);
    const done = items.length < PAGE;
    if (done) complete[tab] = all;
    if (!show([...all], done) || done) return;
  }
}

// Everything the player needs to know about an album or a podcast that goes on the shelf.
export async function take(tab, { raw }) {
  const base = { id: raw.id, uri: raw.uri, url: raw.external_urls?.spotify ?? 'https://open.spotify.com/', title: raw.name, cover: picture(raw.images, 300), large: picture(raw.images, 600) };
  const colours = coloursOf(picture(raw.images, 48));
  if (tab === 'podcasts') return { ...base, artist: raw.publisher ?? '', ...(await colours) };
  const list = [...(raw.tracks?.items ?? [])];
  while (list.length < raw.total_tracks) {
    const more = await spotify.albumTracks(raw.id, PAGE, list.length);
    if (!more.length) break;
    list.push(...more);
  }
  let at = 0;
  const tracks = list.map((track) => {
    const placed = { uri: track.uri, name: track.name, len: track.duration_ms, at };
    at += track.duration_ms;
    return placed;
  });
  return { ...base, artist: names(raw.artists), year: raw.release_date?.slice(0, 4) ?? '', tracks, len: at, ...(await colours) };
}

// Episodes change, so they are not kept on the shelf, only for a while in this page.
const fresh = new Map();
export async function episodesOf(show, limit = 20) {
  const kept = fresh.get(show.id);
  if (kept && kept.limit >= limit && performance.now() - kept.at < 600_000) return kept.list;
  const list = (await spotify.episodes(show.id, limit)).map(({ uri, name, duration_ms: len, release_date: date, resume_point: point }) => {
    const at = point?.resume_position_ms ?? 0;
    return { uri, name, len, date, heard: point?.fully_played || at > len - 15_000 ? 0 : at }; // the last seconds count as finished
  });
  fresh.set(show.id, { at: performance.now(), limit, list });
  return list;
}
