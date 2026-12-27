import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';
import { chromium } from 'playwright-core';
import { PretendSpotify, makeAlbum, makeShow } from './spotify.mjs';

const SITE = new URL('..', import.meta.url), TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', webmanifest: 'application/manifest+json' };
let server, home, browser;

before(async () => {
  server = http.createServer(async (request, response) => {
    const path = new URL(request.url, SITE).pathname.replace(/\/$/, '/index.html');
    try {
      const file = await readFile(new URL(`.${path}`, SITE));
      response.writeHead(200, { 'Content-Type': TYPES[path.split('.').pop()] ?? 'text/plain' }).end(file);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise((ready) => { server.listen(0, '127.0.0.1', ready); });
  home = `http://127.0.0.1:${server.address().port}/`;
  // Every address but our own leads nowhere, so a scene can never reach the real Spotify.
  browser = await chromium.launch({ channel: 'chrome', args: ['--no-sandbox', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });
});
after(async () => {
  await browser.close();
  server.close();
});

// ---- Help for the scenes

// What the page keeps of an album or a podcast on the shelf.
const kept = (raw, more) => ({ id: raw.id, uri: raw.uri, url: raw.external_urls.spotify, title: raw.name, cover: raw.images[1].url, large: raw.images[0].url, ground: '#0e4a5a', ink: '#f2c21a', ...more });
const album = (raw) => {
  let len = 0;
  const tracks = raw.tracks.map((track) => { const at = len; len += track.duration_ms; return { uri: track.uri, name: track.name, len: track.duration_ms, at }; });
  return kept(raw, { artist: raw.artists[0].name, year: raw.release_date.slice(0, 4), tracks, len });
};
const shelf = (albums = [], podcasts = []) => ({ albums: Array.from({ length: 12 }, (_, i) => (albums[i] ? album(albums[i]) : null)), podcasts: Array.from({ length: 6 }, (_, i) => (podcasts[i] ? kept(podcasts[i], { artist: podcasts[i].publisher }) : null)) });

// Opens the page for one scene, signed in unless told otherwise, and fails it on any error in the page.
function scene(name, { signedIn = true, on = shelf(), width = 1200, height = 860, userAgent, ...how }, play) {
  test(name, { timeout: 60_000 }, async () => {
    const spotify = Object.assign(new PretendSpotify(), how), errors = [];
    const keep = { 'twaalf.shelf': on, ...(signedIn && { 'twaalf.tokens': { access: 'token-0', refresh: 'refresh', until: Date.now() + 3_600_000 } }) };
    const context = await browser.newContext({ viewport: { width, height }, userAgent, storageState: { cookies: [], origins: [{ origin: new URL(home).origin, localStorage: Object.entries(keep).map(([key, value]) => ({ name: key, value: JSON.stringify(value) })) }] } });
    try {
      await spotify.attach(context);
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', (error) => errors.push(error.stack));
      page.on('console', (message) => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
      await page.goto(home);
      await play({
        page,
        spotify,
        press: (label) => page.getByRole('button', { name: label, exact: true }).click(),
        follow: (label) => page.getByRole('link', { name: label }).first().click(),
        sees: (text) => page.getByText(text).first().waitFor(),
        comeBack: () => page.evaluate(() => dispatchEvent(new Event('focus'))), // from another app or window
        until: async (what, check) => {
          for (const end = Date.now() + 12_000; !check(); await page.waitForTimeout(50)) assert.ok(Date.now() < end, what);
        },
      });
      assert.deepEqual(errors, []);
      assert.deepEqual(await page.locator('#app > *, .app > *').evaluateAll((all) => all.map((element) => element.localName).filter((name) => name !== 'aside')), ['div', 'main'], 'one screen, in its place');
    } finally {
      await context.close();
    }
  });
}
const armAngle = (page) => page.locator('.arm').evaluate((arm) => Number(arm.style.transform.match(/[\d.]+/)[0]));

// Drags the arm to a point of the drawing, which is 120 wide and 100 high.
async function drag(page, x, y) {
  const box = await page.locator('.scene').boundingBox(), at = (px, py) => [box.x + (px / 120) * box.width, box.y + (py / 100) * box.height];
  const angle = (await armAngle(page)) * (Math.PI / 180);
  await page.waitForTimeout(700); // the arm may still be moving
  await page.mouse.move(...at(108 - 55 * Math.sin(angle), 14 + 55 * Math.cos(angle)));
  await page.mouse.down();
  await page.mouse.move(...at(x, y), { steps: 12 });
  await page.mouse.up();
}

const TWO = [makeAlbum(0), makeAlbum(1)], SHORT = makeAlbum(3, [6000, 5000, 4000]), SHOWS = [makeShow(0), makeShow(1)];
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

// ---- The scenes

describe('Twaalf', { concurrency: 6 }, () => {
  scene('signs in and starts with an empty shelf', { signedIn: false }, async ({ page, spotify, press, sees }) => {
    await press('Sign in with Spotify');
    await sees('0 of 12 places filled');
    assert.equal(spotify.asked.code_challenge_method, 'S256');
    assert.equal(spotify.asked.redirect_uri, home);
    assert.equal(page.url(), `${home}#/albums`.replace('#/albums', ''));
    await sees('Plays on Laptop');
  });

  scene('can stand on the Home Screen, with edges in the colour of the record', { on: shelf(TWO), width: 390, height: 760 }, async ({ page, press, follow, sees }) => {
    const get = (file) => page.context().request.get(new URL(file, home).href);
    const { icons, display } = await (await get(await page.locator('link[rel=manifest]').getAttribute('href'))).json();
    assert.equal(display, 'standalone');
    for (const src of [...icons.map((icon) => icon.src), await page.locator('link[rel=apple-touch-icon]').getAttribute('href')]) assert.equal((await get(src)).status(), 200);
    const edge = () => page.evaluate(() => [document.querySelector('meta[name=theme-color]').content, getComputedStyle(document.body).backgroundColor]);
    assert.deepEqual(await edge(), ['#ffffff', 'rgb(255, 255, 255)']);
    await page.locator('.record').first().click();
    await press('Put the record on');
    assert.deepEqual(await edge(), ['#0e4a5a', 'rgb(14, 74, 90)']);
    if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/record.png` });
    await follow('Back to the shelf');
    await sees('On the turntable');
    assert.deepEqual(await edge(), ['#ffffff', 'rgb(255, 255, 255)']);
    if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/shelf.png` });
  });

  scene('explains when access was refused', { signedIn: false, signIn: { error: 'access_denied' } }, async ({ page, press, sees }) => {
    await press('Sign in with Spotify');
    await sees('You did not give access.');
    await page.getByRole('button', { name: 'Sign in with Spotify' }).waitFor();
  });

  scene('does not trust an answer it did not ask for', { signedIn: false, signIn: { state: 'forged' } }, async ({ page, press, sees }) => {
    await press('Sign in with Spotify');
    await sees('Signing in was interrupted.');
    assert.equal(await page.evaluate(() => localStorage.getItem('twaalf.tokens')), null);
  });

  scene('fills the gap that was chosen', {}, async ({ page, spotify, sees, follow }) => {
    await page.locator('.gap').nth(4).click();
    await sees('And 110 more. Type a name to find one.');
    assert.equal(await page.locator('.rows .row').count(), 20);
    assert.equal(spotify.orders('/me/albums').length, 3);
    await page.getByRole('searchbox').fill('milk and thunder 115');
    await page.getByRole('button', { name: 'Milk and Thunder 115' }).click();
    await sees('1 of 12 places filled');
    assert.equal(await page.locator('.records > *').nth(4).getAttribute('aria-label'), 'Milk and Thunder 115 by Artist 115');
    await page.reload();
    await follow('Milk and Thunder 115');
    await sees('Then lower the needle yourself.');
    assert.deepEqual(await page.locator('main').evaluate((main) => [main.style.getPropertyValue('--ground'), main.style.getPropertyValue('--ink')]), ['#111111', '#d9d9d5']);
    await page.goBack();
    await page.locator('.gap').first().click();
    await page.waitForTimeout(500);
    assert.equal(await page.getByRole('button', { name: 'Milk and Thunder 115' }).count(), 0, 'what is on the shelf is not offered again');
  });

  scene('takes every track of a long album', { albums: [makeAlbum(5, Array(73).fill(60_000))] }, async ({ page, sees, follow }) => {
    await page.locator('.gap').first().click();
    await page.getByRole('button', { name: 'Salt Ledger' }).click();
    await follow('Salt Ledger by Artist 5');
    await sees('Salt Ledger, part 73');
    await sees('Artist 5, 1975, 73 min');
  });

  scene('puts a record on, and only plays once the needle is down', { on: shelf(TWO) }, async ({ page, spotify, press, sees, follow, until }) => {
    await follow('Paper Motorway by Artist 1');
    await press('Put the record on');
    await sees('Or drag the arm onto the record.');
    assert.equal(spotify.playing, null);
    await press('Lower the needle');
    await until('the record plays', () => spotify.playing?.sound);
    const [order] = spotify.orders('/me/player/play');
    assert.deepEqual([order.query.device_id, order.body], ['laptop', { context_uri: 'spotify:album:album1', offset: { uri: 'spotify:track:album1x0' }, position_ms: 0 }]);
    await sees('Playing on Laptop.');
    await until('shuffle and repeat are off', () => !spotify.shuffle && spotify.repeat === 'off');
    assert.match(await page.title(), /Paper Motorway, part 1/);
    await press('Lift the needle');
    await until('it is quiet', () => !spotify.playing.sound);
    const stopped = spotify.playing.at;
    await page.waitForTimeout(1500);
    await press('Lower the needle');
    await until('it plays on', () => spotify.playing.sound);
    assert.ok(Math.abs(spotify.orders('/me/player/play')[1].body.position_ms - stopped) < 700, 'where it stopped');
  });

  scene('slides the record out of its sleeve, and leaves the cover alone', { on: shelf(TWO), width: 390, height: 760 }, async ({ page, press, follow }) => {
    // Holds the record still so many milliseconds after it began to move, and tells what there is to see.
    const at = (moment) => page.evaluate((ms) => {
      for (const move of document.getAnimations().filter(({ animationName }) => animationName !== 'turn')) Object.assign(move, { currentTime: ms }).pause();
      const box = (name) => {
        const drawing = document.querySelector(name);
        return drawing && getComputedStyle(drawing).visibility === 'visible' ? Object.values(drawing.getBoundingClientRect().toJSON()).slice(0, 4).map(Math.round) : null;
      };
      return { record: box('.vinyl')[0], cover: box('.cover'), stand: box('.stand'), arm: !!box('.arm'), width: document.scrollingElement.scrollWidth };
    }, moment);
    await follow('Paper Motorway by Artist 1');
    const { x, width } = await page.locator('.scene').boundingBox(), place = (units) => Math.round(x + (units / 120) * width);
    const inside = await at(0), waiting = await at(749), { cover } = inside;
    assert.equal(inside.record, place(0), 'behind the cover');
    assert.equal(waiting.record, place(22), 'looking out of the sleeve');
    assert.deepEqual(waiting.cover, cover);

    await press('Put the record on');
    const film = [];
    for (const moment of [0, 300, 550, 554, 800, 1199]) film.push(await at(moment));
    assert.deepEqual(film.slice(0, 3).map((shot) => [shot.cover, shot.stand, shot.arm]), Array(3).fill([cover, null, false]), 'first the sleeve, which does not move');
    assert.deepEqual(film.slice(3).map((shot) => [shot.cover, shot.stand, shot.arm]), Array(3).fill([null, film[3].stand, true]), 'then the turntable, with the cover next to it');
    assert.equal(film[0].record, waiting.record, 'on from where it was');
    assert.ok(film[1].record > film[0].record && film[2].record > film[1].record, 'out of the sleeve');
    assert.ok(film[2].record > place(60) && Math.abs(film[3].record - film[2].record) < 2, 'all the way');
    assert.ok(film[4].record < film[3].record && Math.abs(film[5].record - place(0)) < 2, 'and onto the turntable');
    assert.ok([waiting, ...film].every((shot) => shot.width === 390), 'without making the page wider');
    await page.evaluate(() => document.getAnimations().filter(({ animationName }) => animationName !== 'turn').forEach((move) => move.finish()));
    await page.locator('.scene.on').waitFor();
    assert.equal(await page.locator('.cover').count(), 0);

    await follow('Back to the shelf');
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await press('Lower the needle');
    assert.ok(await page.locator('.scene.on .arm').isVisible() && (await armAngle(page)) > 0, 'the needle does not have to wait');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await follow('Back to the shelf');
    await follow('Paper Motorway by Artist 1');
    await page.locator('.scene.sleeve').waitFor();
    assert.equal((await at(0)).record, place(22));
    await press('Put the record on');
    assert.deepEqual(await at(0), { ...film[3], record: place(0) }, 'at once for who wants no movement');
  });

  scene('follows the arm', { on: shelf(TWO) }, async ({ page, spotify, press, follow, until }) => {
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await drag(page, 79, 63); // about halfway between the rim and the label
    await until('the record plays', () => spotify.playing?.sound);
    const [{ body }] = spotify.orders('/me/player/play'), track = Number(body.offset.uri.split('x')[1]);
    assert.ok(track >= 2 && track <= 5, `not the first or the last track, but ${track}`);
    assert.ok(body.position_ms > 0 && body.position_ms < 250_000);
    const angle = await armAngle(page);
    await page.waitForTimeout(2500);
    assert.ok(Math.abs((await armAngle(page)) - angle) < 1, 'the arm stays where it was dropped');
    await drag(page, 112, 76);
    await until('it is quiet', () => !spotify.playing.sound);
    assert.equal(await armAngle(page), 0);
    await page.locator('.arm').click();
    await until('a tap on the arm lowers it', () => spotify.orders('/me/player/play').length === 2);
    assert.equal(spotify.orders('/me/player/play')[1].body.position_ms, 0);
  });

  scene('starts at a track once the record is on', { on: shelf(TWO) }, async ({ page, spotify, press, sees, follow, until }) => {
    await follow('Low Tide Radio by Artist 0');
    await page.getByRole('button', { name: /part 3/ }).click();
    await sees('Put the record on first.');
    await press('Put the record on');
    await sees('Or drag the arm onto the record.');
    await page.getByRole('button', { name: /part 3/ }).click();
    await until('track 3 plays', () => spotify.playing?.uri === 'spotify:track:album0x2');
    await page.locator('.tracks [aria-current=true]', { hasText: 'part 3' }).waitFor();
  });

  scene('goes quiet after the last track', { on: shelf([SHORT]), albums: [SHORT] }, async ({ page, spotify, press, sees, follow }) => {
    await follow('Night Bus Home by Artist 3');
    await press('Put the record on');
    await press('Lower the needle');
    await sees('Playing on Laptop.');
    await page.getByRole('button', { name: 'Lower the needle' }).waitFor({ timeout: 30_000 });
    assert.equal(await armAngle(page), 0);
    await page.waitForTimeout(2500);
    assert.equal(spotify.playing.sound, false);
    assert.deepEqual(spotify.sounded, SHORT.tracks.map((track) => track.uri), 'nothing but the record');
  });

  scene('stops Autoplay when the order to stop came too late', { on: shelf([SHORT]), albums: [SHORT], lag: 1500 }, async ({ page, spotify, press, follow, until }) => {
    await follow('Night Bus Home by Artist 3');
    await press('Put the record on');
    await page.getByRole('button', { name: /part 3/ }).click();
    await until('Autoplay began', () => spotify.playing?.uri === 'spotify:track:radio');
    await until('and was stopped', () => !spotify.playing.sound);
  });

  scene('plays a tape and remembers where it stopped', { on: shelf([], SHOWS) }, async ({ page, spotify, press, sees, follow, until }) => {
    await follow('Podcasts');
    await sees('Episode 24 of Kettle and Comet, 30 min');
    await follow('Kettle and Comet');
    await sees('This is the newest episode. Or pick another one.');
    await press('Put the tape in');
    assert.equal(spotify.playing, null);
    await press('Press play');
    await until('it plays', () => spotify.playing?.sound);
    await sees('Playing on Laptop.');
    assert.deepEqual(spotify.orders('/me/player/play')[0].body, { uris: ['spotify:episode:show0x0'], position_ms: 0 });
    await until('the way is remembered', () => spotify.orders('/me/player').length > 1);
    await press('Forward 15 seconds');
    await until('it skips', () => spotify.playing.at > 15_000);
    await press('Stop');
    await until('it is quiet', () => !spotify.playing.sound);
    await page.getByRole('button', { name: /Episode 22/ }).click();
    await press('Press play');
    await until('another episode plays', () => spotify.playing.uri === 'spotify:episode:show0x2' && spotify.playing.sound);
    await page.getByRole('button', { name: /Episode 24/ }).click();
    await press('Press play');
    await until('the first one goes on', () => spotify.playing.uri === 'spotify:episode:show0x0' && spotify.playing.sound);
    assert.ok(spotify.orders('/me/player/play').at(-1).body.position_ms > 15_000);
  });

  scene('finds another way to start an episode', { on: shelf([], SHOWS), episodeWays: { uris: 'silent', context: 'Non supported context uri' } }, async ({ page, spotify, press, sees, follow, until }) => {
    await follow('Podcasts');
    await follow('Kettle and Comet');
    await press('Put the tape in');
    await press('Press play');
    await sees('Spotify does not tell whether it plays on Laptop.');
    assert.equal(spotify.orders('/me/player/play').length, 1, 'no other way by itself, because it might be playing');
    await press('press play again');
    await until('it plays', () => spotify.playing?.uri === 'spotify:episode:show0x0');
    await sees('Playing on Laptop.');
    await page.waitForFunction(() => localStorage.getItem('twaalf.episode-way'));
    await press('Stop');
    await until('it is quiet', () => !spotify.playing.sound);
    const tried = spotify.orders('/me/player/play').length;
    await press('Press play');
    await until('it plays again', () => spotify.playing.sound);
    assert.equal(spotify.orders('/me/player/play').length, tried, 'straight away in the way that worked');
  });

  scene('stops the record for a tape, and shows below what is on', { on: shelf(TWO, SHOWS) }, async ({ page, spotify, press, sees, follow, until }) => {
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await press('Lower the needle');
    await until('the record plays', () => spotify.playing?.sound);
    await follow('Back to the shelf');
    await page.locator('.bar', { hasText: 'Low Tide Radio, part 1' }).waitFor();
    await follow('Podcasts');
    await follow('The Slow Ferry');
    await press('Put the tape in');
    await until('the record stops', () => !spotify.playing.sound);
    await press('Press play');
    await until('the tape plays', () => spotify.playing.uri === 'spotify:episode:show1x0');
    await sees('Playing on Laptop.');
    await follow('Back to the shelf');
    await press('Stop the tape');
    await until('it is quiet', () => !spotify.playing.sound);
  });

  scene('keeps the arm in step with what happens in Spotify itself', { on: shelf(TWO) }, async ({ page, spotify, press, follow, comeBack, until }) => {
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    spotify.startAlbum(spotify.albums[0], 4, 30_000);
    await comeBack();
    await page.locator('.tracks [aria-current=true]', { hasText: 'part 5' }).waitFor();
    spotify.pause();
    await comeBack();
    await page.getByRole('button', { name: 'Lower the needle' }).waitFor();
    assert.ok((await armAngle(page)) > 20, 'the arm stays above the record');
    spotify.resume();
    await comeBack();
    await page.getByRole('button', { name: 'Lift the needle' }).waitFor();
    spotify.startAlbum(spotify.albums[9]);
    await comeBack();
    await page.getByRole('button', { name: 'Lower the needle' }).waitFor();
    assert.ok(spotify.playing.sound, 'and leaves other music alone');
    await until('without asking much', () => spotify.calls.length < 20);
  });

  scene('finds the arm back after a reload', { on: shelf(TWO) }, async ({ page, spotify, press, follow, until }) => {
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await page.getByRole('button', { name: /part 5/ }).click();
    await until('it plays', () => spotify.playing?.sound);
    await page.reload();
    await page.getByRole('button', { name: 'Lift the needle' }).waitFor();
    await page.locator('.tracks [aria-current=true]', { hasText: 'part 5' }).waitFor();
    assert.equal(spotify.orders('/me/player/play').length, 1);
  });

  scene('finds another way to start a record', { on: shelf(TWO), albumWays: { uri: 'silent', uris: 'Player command failed: Restriction violated', position: 'works' } }, async ({ page, spotify, press, sees, follow, until }) => {
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await page.getByRole('button', { name: /part 3/ }).click();
    await sees('Spotify does not tell whether it plays on Laptop.');
    assert.equal(await page.getByRole('link', { name: 'open Spotify' }).getAttribute('href'), 'spotify:album:album0');
    await press('lower the needle again');
    await until('it plays', () => spotify.playing?.uri === 'spotify:track:album0x2');
    await sees('Playing on Laptop.');
    assert.deepEqual(spotify.orders('/me/player/play').map(({ body }) => body), [
      { context_uri: 'spotify:album:album0', offset: { uri: 'spotify:track:album0x2' }, position_ms: 0 },
      { uris: [2, 3, 4, 5, 6, 7].map((n) => `spotify:track:album0x${n}`), offset: { position: 0 }, position_ms: 0 },
      { context_uri: 'spotify:album:album0', offset: { position: 2 }, position_ms: 0 },
    ]);
    await page.waitForFunction(() => localStorage.getItem('twaalf.album-way'));
    await press('Lift the needle');
    await until('it is quiet', () => !spotify.playing.sound);
    await press('Lower the needle');
    await until('it plays again', () => spotify.playing.sound);
    assert.equal(spotify.orders('/me/player/play').length, 4, 'straight away in the way that worked');
  });

  scene('knows a record that Spotify plays as a list of tracks', { on: shelf([SHORT]), albums: [SHORT], albumWays: { uri: 'Player command failed: Restriction violated', uris: 'works' } }, async ({ page, spotify, press, sees, follow }) => {
    await follow('Night Bus Home by Artist 3');
    await press('Put the record on');
    await press('Lower the needle');
    await sees('Playing on Laptop.');
    await page.locator('.tracks [aria-current=true]', { hasText: 'part 2' }).waitFor();
    await page.getByRole('button', { name: 'Lower the needle' }).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2500);
    assert.equal(spotify.playing.sound, false);
    assert.deepEqual(spotify.sounded, SHORT.tracks.map((track) => track.uri), 'in order, and nothing but the record');
  });

  scene('leaves it to the listener when Spotify took the order and may be asleep', { on: shelf(TWO), userAgent: IPHONE, asleep: ['phone'], width: 390, height: 760 }, async ({ page, spotify, press, sees, follow, comeBack, until }) => {
    await sees('Plays on Phone');
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await sees('It will play on Phone.');
    await press('Lower the needle');
    await sees('Spotify does not tell whether it plays on Phone.');
    if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/unsure.png` });
    spotify.asleep = [];
    await comeBack();
    await page.waitForTimeout(3000);
    assert.equal(spotify.playing, null);
    await press('lower the needle again');
    await until('it plays', () => spotify.playing?.uri === 'spotify:track:album0x0');
    await sees('Playing on Phone.');
    assert.equal(spotify.devices.find((device) => device.is_active).id, 'phone');
    assert.equal(spotify.orders('/me/player/play').length, 2);
  });

  for (const [what, before] of [['nothing', null], ['old news', 9]]) scene(`starts a record once, also when Spotify tells ${what} about it`, { on: shelf(TWO), slow: 1000 }, async ({ page, spotify, press, sees, follow, comeBack, until }) => {
    if (before) spotify.startAlbum(spotify.albums[before]);
    spotify.freeze();
    await comeBack();
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await press('Lower the needle');
    await until('it plays', () => spotify.playing?.uri === 'spotify:track:album0x0' && spotify.playing.sound);
    await comeBack(); // while the order is still on its way
    await sees('Spotify does not tell whether it plays on Laptop.');
    for (let times = 0; times < 8; times += 1) {
      await page.waitForTimeout(4000);
      await comeBack();
    }
    assert.equal(spotify.orders('/me/player/play').length, 1, 'one press, one start');
    assert.ok(spotify.playing.sound && spotify.playing.at > 35_000, 'and it plays on');
    await sees('Spotify does not tell whether it plays on Laptop.');
    await press('Lift the needle');
    await until('the needle still stops it', () => !spotify.playing.sound);
  });

  scene('waits for Spotify when it tells late that it plays', { on: shelf(TWO) }, async ({ spotify, press, sees, follow, until }) => {
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    spotify.freeze(9000);
    await press('Lower the needle');
    await sees('Spotify does not tell whether it plays on Laptop.');
    await sees('Playing on Laptop.');
    assert.equal(spotify.orders('/me/player/play').length, 1);
    await until('shuffle and repeat are off', () => !spotify.shuffle && spotify.repeat === 'off');
  });

  scene('leaves other music alone when it comes back', { on: shelf(TWO) }, async ({ page, spotify, press, sees, follow, comeBack }) => {
    const { devices } = spotify;
    spotify.devices = [];
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await press('Lower the needle');
    await sees('Spotify is asleep on Laptop.');
    spotify.devices = devices;
    spotify.startAlbum(spotify.albums[9]);
    await comeBack();
    await sees('It will play on Laptop.');
    await page.waitForTimeout(6000);
    assert.deepEqual(spotify.sounded, ['spotify:track:album9x0']);
  });

  scene('lifts the needle when something else plays instead', { on: shelf(TWO), asleep: ['laptop'] }, async ({ page, spotify, press, sees, follow }) => {
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await press('Lower the needle');
    await sees('Spotify does not tell whether it plays on Laptop.');
    spotify.startAlbum(spotify.albums[9]);
    await page.getByRole('button', { name: 'Lower the needle', exact: true }).waitFor({ timeout: 40_000 });
    await sees('It will play on Laptop.');
    assert.deepEqual(spotify.sounded, ['spotify:track:album9x0']);
  });

  scene('says so when Spotify fell asleep, and does not play in another room', { on: shelf(TWO), userAgent: IPHONE }, async ({ page, spotify, press, sees, follow, until }) => {
    await sees('Plays on Phone');
    const [laptop, phone] = spotify.devices;
    spotify.devices = [laptop];
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await press('Lower the needle');
    await sees('Spotify is asleep on Phone.');
    assert.equal(spotify.playing, null);
    spotify.devices = [laptop, { ...phone, id: 'phone-again' }];
    await press('Lower the needle');
    await until('it plays', () => spotify.playing?.sound);
    await sees('Playing on Phone.');
    await press('Lift the needle');
    await until('it is quiet', () => !spotify.playing.sound);
    spotify.devices = [laptop];
    await press('Lower the needle');
    await sees('Spotify is asleep on Phone.');
    await follow('play somewhere else');
    await page.getByRole('button', { name: 'Laptop' }).click();
    await until('it plays where it was asked to', () => laptop.is_active && spotify.playing.sound);
  });

  scene('says so when no Spotify app is open', { on: shelf(TWO), devices: [] }, async ({ page, spotify, press, sees, follow, comeBack, until }) => {
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await press('Lower the needle');
    await sees('Spotify is closed or asleep here.');
    assert.equal(await page.getByRole('link', { name: 'Open Spotify' }).getAttribute('href'), 'spotify:album:album0');
    spotify.devices = [{ id: 'other', name: 'Phone', type: 'Smartphone', is_active: true, is_restricted: false }];
    await press('Lower the needle');
    await sees('Spotify is closed or asleep here.');
    spotify.devices.push({ id: 'new', name: 'Laptop', type: 'Computer', is_active: false, is_restricted: false });
    await comeBack();
    await until('it plays', () => spotify.playing?.sound);
    await sees('Playing on Laptop.');
  });

  scene('finds a device back under a new id', { on: shelf(TWO) }, async ({ spotify, press, sees, follow, until }) => {
    await sees('Plays on Laptop');
    spotify.devices = [{ ...spotify.devices[1], is_active: true }, { ...spotify.devices[0], id: 'laptop-again', is_active: false }];
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await press('Lower the needle');
    await until('it plays', () => spotify.playing?.sound);
  });

  scene('moves the sound to another device', { on: shelf(TWO) }, async ({ page, spotify, press, sees, follow, until }) => {
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await press('Lower the needle');
    await follow('Laptop');
    await sees('It plays here.');
    await page.getByRole('button', { name: 'Phone' }).click();
    await until('the phone plays', () => spotify.devices[1].is_active && spotify.playing.sound);
    await page.reload();
    await page.locator('[aria-pressed=true]', { hasText: 'Phone' }).waitFor();
  });

  scene('is honest about a speaker that takes no orders', { on: shelf(TWO), devices: [{ id: 'laptop', name: 'Laptop', type: 'Computer', is_active: false, is_restricted: false }, { id: 'sonos', name: 'Living room', type: 'Speaker', is_active: true, is_restricted: true }] }, async ({ page, spotify, press, sees, follow, comeBack, until }) => {
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    spotify.startAlbum(spotify.albums[0], 1);
    await comeBack();
    await sees('Playing on Living room.');
    await press('Lift the needle');
    await sees('Spotify keeps playing.');
    await follow('Back to the shelf');
    await follow('Plays on Living room');
    await sees('Only listens to Spotify’s own app.');
    await page.getByRole('button', { name: 'Laptop' }).click();
    await until('the laptop takes over', () => spotify.devices[0].is_active);
  });

  scene('takes a record off the shelf and leaves the gap', { on: shelf([...TWO, SHORT]) }, async ({ page, spotify, press, sees, follow, until }) => {
    await follow('Paper Motorway by Artist 1');
    await press('Put the record on');
    await press('Lower the needle');
    await until('it plays', () => spotify.playing?.sound);
    await press('Take off the shelf');
    await sees('2 of 12 places filled');
    await until('it is quiet', () => !spotify.playing.sound);
    assert.deepEqual(await page.locator('.records > *').evaluateAll((places) => places.slice(0, 3).map((place) => place.className)), ['record', 'gap', 'record']);
    assert.equal(await page.locator('.bar').count(), 0);
  });

  scene('offers what was saved in Spotify a moment ago', { albums: [] }, async ({ page, spotify, sees, comeBack }) => {
    await page.locator('.gap').first().click();
    await sees('You have not saved any albums in Spotify yet.');
    spotify.albums = [makeAlbum(6)];
    await comeBack();
    await page.getByRole('button', { name: 'Glasshouse Weather' }).waitFor();
  });

  scene('tells a friend who is not on the list whom to ask', { refuse: { '/me/player/devices': [403, 'User not registered in the Developer Dashboard'], '/me/albums': [403, 'User not registered in the Developer Dashboard'] } }, async ({ page, sees }) => {
    await sees('Ask the owner of Twaalf to add you.');
    await page.locator('.gap').first().click();
    await sees('Ask the owner of Twaalf to add you.');
  });

  scene('has no room for a thirteenth album', { on: shelf(Array.from({ length: 12 }, (_, n) => makeAlbum(n))) }, async ({ page, sees }) => {
    await sees('Shelf full. Take one off to add another album.');
    assert.equal(await page.locator('.gap').count(), 0);
  });

  scene('signs in again by itself when a token has run out', { on: shelf(TWO) }, async ({ spotify, press, sees, follow, until }) => {
    await sees('Plays on Laptop');
    spotify.token = 'another';
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await press('Lower the needle');
    await until('it plays', () => spotify.playing?.sound);
  });

  scene('asks to sign in when Spotify has ended the sign-in', { on: shelf(TWO) }, async ({ page, spotify, press, sees, follow }) => {
    await sees('Plays on Laptop');
    Object.assign(spotify, { token: 'another', refreshable: false });
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    await press('Lower the needle');
    await page.getByRole('button', { name: 'Sign in with Spotify' }).waitFor();
  });

  scene('says what is wrong', { on: shelf(TWO) }, async ({ spotify, press, sees, follow }) => {
    await follow('Low Tide Radio by Artist 0');
    await press('Put the record on');
    for (const [answer, text] of [[[429, 'Too many', 'QUOTA_EXCEEDED'], 'That was too much for Spotify.'], [[403, 'Player command failed: Premium required', 'PREMIUM_REQUIRED'], 'Spotify only allows this with Premium.']]) {
      spotify.refuse = { '/me/player/play': answer };
      await press('Lower the needle');
      await sees(text);
    }
    spotify.offline = true;
    await press('Lower the needle');
    await sees('Spotify cannot be reached.');
  });
});
