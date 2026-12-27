// Everything that talks to Spotify: signing in and the Web API.
// Signing in uses Authorization Code with PKCE, so there is no secret. The Client ID is public by design.

const CLIENT_ID = '51896d94dbb1430692f67051ae5e01b4';
const SCOPES = [
  'user-library-read', // saved albums and podcasts
  'user-read-playback-state', // devices, and what is playing
  'user-modify-playback-state', // play, pause, seek
  'user-read-playback-position', // where you stopped in an episode
];
const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
const TOKENS = 'twaalf.tokens';
const PENDING = 'twaalf.signin';

// Must match a Redirect URI in the Spotify dashboard to the letter, including the last slash.
const HOME = location.origin + location.pathname.replace(/[^/]*$/, '');

export class SpotifyError extends Error {
  constructor(status, reason, message = reason) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const base64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (size) => base64url(crypto.getRandomValues(new Uint8Array(size)));
const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };

// ---- Signing in

const tokens = () => parse(localStorage.getItem(TOKENS));
const keep = (answer, refresh) => localStorage.setItem(TOKENS, JSON.stringify({
  access: answer.access_token,
  refresh: answer.refresh_token ?? refresh, // Spotify only sends a new one now and then
  until: Date.now() + answer.expires_in * 1000,
}));

export const signedIn = () => tokens() !== null;
export const signOut = () => localStorage.removeItem(TOKENS);

export async function signIn() {
  const verifier = random(48), state = random(16);
  sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state }));
  const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  location.assign(`${ACCOUNTS}/authorize?${new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    redirect_uri: HOME,
    scope: SCOPES.join(' '),
    state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  })}`);
}

// Call on every page load. Does nothing unless Spotify has just sent the visitor back here.
export async function finishSignIn() {
  const query = new URLSearchParams(location.search), code = query.get('code'), refused = query.get('error');
  if (!code && !refused) return;
  const pending = parse(sessionStorage.getItem(PENDING));
  sessionStorage.removeItem(PENDING);
  history.replaceState(null, '', HOME); // a code works once, so a reload must not send it again
  if (refused) throw new SpotifyError(0, refused);
  if (!pending || pending.state !== query.get('state')) throw new SpotifyError(0, 'state_mismatch');
  keep(await requestToken({ grant_type: 'authorization_code', code, redirect_uri: HOME, code_verifier: pending.verifier }));
}

async function requestToken(fields) {
  const response = await send(`${ACCOUNTS}/api/token`, { method: 'POST', body: new URLSearchParams({ ...fields, client_id: CLIENT_ID }) });
  const answer = parse(await response.text());
  if (response.ok && answer?.access_token) return answer;
  throw new SpotifyError(response.status, answer?.error ?? 'token', answer?.error_description);
}

// Only one tab at a time may refresh: a second refresh with the same token can sign you out.
const oneAtATime = (work) => (navigator.locks ? navigator.locks.request('twaalf.refresh', work) : work());

// `rejected` is an access token that Spotify has just refused, whatever the clock says.
async function accessToken(rejected) {
  const usable = (held) => held.access !== rejected && Date.now() < held.until - 60_000;
  const held = tokens();
  if (!held) throw new SpotifyError(401, 'signed_out');
  if (usable(held)) return held.access;
  return oneAtATime(async () => {
    const now = tokens();
    if (!now) throw new SpotifyError(401, 'signed_out');
    if (usable(now)) return now.access;
    try {
      keep(await requestToken({ grant_type: 'refresh_token', refresh_token: now.refresh }), now.refresh);
    } catch (error) {
      if (error.reason === 'invalid_grant') { signOut(); throw new SpotifyError(401, 'signed_out'); }
      throw error;
    }
    return tokens().access;
  });
}

// ---- The Web API

// The last things that were asked of Spotify and what it answered, to find out what went wrong. It stays in this page, until
// somebody copies it.
export const diary = [];
const jot = (line) => {
  diary.push(`${new Date().toLocaleTimeString('en-GB')} ${line}`);
  if (diary.length > 200) diary.shift();
};

async function send(url, options) {
  try {
    return await fetch(url, options);
  } catch {
    throw new SpotifyError(0, 'offline');
  }
}

async function call(method, path, { query, body } = {}, tries = 0, rejected) {
  const access = await accessToken(rejected);
  const given = Object.entries(query ?? {}).filter(([, value]) => value !== undefined);
  const response = await send(`${API}${path}${given.length ? `?${new URLSearchParams(given)}` : ''}`, {
    method,
    cache: 'no-store',
    headers: { Authorization: `Bearer ${access}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  const answer = parse(await response.text()); // some player calls answer with an empty body, or with text that is not JSON
  if (method !== 'GET' || !response.ok) jot(`${method} ${path} ${JSON.stringify({ ...query, ...body })} ${response.status} ${answer?.error?.message ?? ''}`);
  if (response.ok) return answer;
  if (response.status === 401 && !rejected) return call(method, path, { query, body }, tries, access);
  const { reason = '', message = response.statusText } = answer?.error ?? {};
  if (response.status === 429 && reason !== 'QUOTA_EXCEEDED' && tries < 3) {
    await wait(Math.min(Number(response.headers.get('Retry-After')) || 1, 10) * 1000);
    return call(method, path, { query, body }, tries + 1, rejected);
  }
  throw new SpotifyError(response.status, reason, message);
}

export const devices = async () => (await call('GET', '/me/player/devices')).devices;
export const savedAlbums = async (limit, offset = 0) => (await call('GET', '/me/albums', { query: { limit, offset } })).items.map((item) => item.album);
export const savedShows = async (limit, offset = 0) => (await call('GET', '/me/shows', { query: { limit, offset } })).items.map((item) => item.show);
export const episodes = async (show, limit) => (await call('GET', `/shows/${show}/episodes`, { query: { limit } })).items.filter(Boolean);
export const albumTracks = async (album, limit, offset) => (await call('GET', `/albums/${album}/tracks`, { query: { limit, offset } })).items;

// What is playing now, or null when nothing is.
export async function playback() {
  const heard = await call('GET', '/me/player', { query: { additional_types: 'track,episode' } });
  jot(heard ? `${heard.is_playing ? 'plays' : 'does not play'} ${heard.item?.uri} "${heard.item?.name}" at ${Math.round(heard.progress_ms / 1000)} s, from ${heard.context?.uri}, album ${heard.item?.album?.uri}, on ${heard.device?.name}, shuffle ${heard.shuffle_state}, repeat ${heard.repeat_state}` : 'tells nothing');
  return heard;
}
export const play = (device_id, body) => call('PUT', '/me/player/play', { query: { device_id }, body });
export const pause = (device_id) => call('PUT', '/me/player/pause', { query: { device_id } });
export const seek = (device_id, position_ms) => call('PUT', '/me/player/seek', { query: { device_id, position_ms } });
export const queue = (device_id, uri) => call('POST', '/me/player/queue', { query: { device_id, uri } });
export const transfer = (device_id, play) => call('PUT', '/me/player', { body: { device_ids: [device_id], play } });
export const next = (device_id) => call('POST', '/me/player/next', { query: { device_id } });

// A record has no shuffle and no repeat, so switch off whatever was left on. Spotify can refuse the one and not the other.
export async function inOrder({ device, shuffle_state, repeat_state }) {
  if (shuffle_state) await call('PUT', '/me/player/shuffle', { query: { device_id: device?.id, state: false } }).catch(() => {});
  if (repeat_state !== 'off') await call('PUT', '/me/player/repeat', { query: { device_id: device?.id, state: 'off' } }).catch(() => {});
}
