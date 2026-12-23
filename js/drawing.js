// The drawings: sleeve, turntable, cassette, and the geometry of the arm. All sizes are in a field of 120 by 100.
import { html } from '../vendor/preact-htm.js';
import { isDark } from './colour.js';

const circle = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
const HOLE = circle(50, 50, 1.5); // a real one, so the spindle comes into sight once the record lies on it
const GROOVES = [22, 25, 28, 31, 34, 37, 40, 43].map((r) => circle(50, 50, r)).join('');
const GRILLE = Array.from({ length: 22 }, (_, i) => `M${26 + i * 4} 84v10`).join('');
const teeth = (x) => Array.from({ length: 6 }, (_, i) => {
  const at = (r, turn) => `${(x + r * Math.cos((i * Math.PI) / 3 + turn)).toFixed(2)} ${(40.5 + r * Math.sin((i * Math.PI) / 3 + turn)).toFixed(2)}`;
  return `M${at(6, -0.16)}L${at(6, 0.16)}L${at(3.6, 0.26)}L${at(3.6, -0.26)}z`;
}).join('');
const LEFT_TEETH = teeth(38), RIGHT_TEETH = teeth(82);

// ---- The arm. The record turns around (50, 50), the arm around (108, 14), and the needle is 62 from there.
const PIVOT = [108, 14], ARM = 62, APART = Math.hypot(PIVOT[0] - 50, 50 - PIVOT[1]), AIM = 58.2, OUTER = 44, INNER = 20, DEGREES = 180 / Math.PI;
// The angle of the arm when `part` of the record has been played, from 0 to 1, and the other way round.
export const angleAt = (part) => AIM - Math.acos((ARM ** 2 + APART ** 2 - (OUTER - (OUTER - INNER) * part) ** 2) / (2 * ARM * APART)) * DEGREES;
export const partAt = (angle) => (OUTER - Math.sqrt(ARM ** 2 + APART ** 2 - 2 * ARM * APART * Math.cos((AIM - angle) / DEGREES))) / (OUTER - INNER);
const LAST = angleAt(1);
export const FIRST = angleAt(0);
// The angle that points from the pivot to the pointer.
export function angleTo(svg, { clientX, clientY }) {
  const box = svg.getBoundingClientRect(), x = ((clientX - box.left) / box.width) * 120 - PIVOT[0], y = ((clientY - box.top) / box.height) * 100 - PIVOT[1];
  return Math.min(LAST, Math.max(0, Math.atan2(y, x) * DEGREES - 90));
}

// ---- The paper label. Spotify does not allow artwork to be cropped or to turn, so the label carries text only.
const halve = (text) => {
  const words = text.split(' '), longest = (lines) => Math.max(...lines.map((line) => line.length));
  return words.map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')]).sort((a, b) => longest(a) - longest(b))[0];
};
const size = (most, one, two, lines) => Math.min(most, one / lines[0].length, two / (lines[1].length || 1)).toFixed(2);
function label({ title, artist, ground, ink }) {
  const short = title.replace(/\s*[([].*$|\s+-\s.*(remaster|edition|version|deluxe).*$/i, '') || title; // no room for "(2011 Remaster)"
  const name = halve(short), by = artist.length > 20 ? halve(artist) : [artist, ''], [paper, print] = isDark(ground) ? [ink, ground] : [ground, ink];
  const big = size(3.8, 36, 44, name), small = size(2.8, 42, 34, by);
  return html`<path d="${circle(50, 50, 16)}${HOLE}" fill=${paper} fill-rule="evenodd" />
<circle cx="50" cy="50" r="14.8" fill="none" stroke=${print} stroke-width="0.25" />
<g fill=${print} text-anchor="middle">
<text x="50" y="42.6" font-size=${big} font-weight="700">${name[0]}</text><text x="50" y="46.6" font-size=${big} font-weight="700">${name[1]}</text>
<text x="50" y="57.2" font-size=${small}>${by[0]}</text><text x="50" y="59.8" font-size=${small}>${by[1]}</text>
</g>`;
}

// The rectangle under the picture is the empty sleeve you see while the picture is still loading.
const Cover = ({ name, src, x, y, side }) => html`<g class=${name}>
<clipPath id=${name}><rect x=${x} y=${y} width=${side} height=${side} rx="0.9" /></clipPath>
<rect x=${x} y=${y} width=${side} height=${side} rx="0.9" fill="var(--ground)" />
<image href=${src} x=${x} y=${y} width=${side} height=${side} clip-path="url(#${name})" />
<rect x=${x} y=${y} width=${side} height=${side} rx="0.9" fill="none" stroke="var(--edge)" stroke-width="0.4" />
</g>`;
const Layer = ({ name, children, ...more }) => html`<svg class="layer ${name}" viewBox="0 0 120 100" ...${more}>${children}</svg>`;

// `where` says where the record is: in its 'sleeve', on its 'way' to the turntable, or 'on' it. The style sheet moves it.
// The cover itself stays still and whole, because Spotify does not allow artwork to be animated or covered.
// `angle` is where the arm is, `held` whether a hand or the lift keeps it above the record.
export const Turntable = ({ album, where = 'on', arrived, angle, held, still, turning, arm }) => html`<div class="scene ${where}" role="img" aria-label=${!album ? 'An empty turntable' : `${album.title} by ${album.artist}, ${where === 'sleeve' ? 'in its sleeve' : 'on the turntable'}`}>
${where !== 'sleeve' && html`<${Layer} key="platter" name="platter">
<circle cx="50" cy="50" r="49" fill="var(--edge)" />
<circle cx="50" cy="50" r="1.3" fill="#f4f4f4" stroke="#161616" stroke-width="0.4" />
</${Layer}>`}
<${Layer} key="vinyl" name="vinyl" onAnimationEnd=${arrived}>
<path class="rim" d="${circle(50, 50, 46)}${HOLE}" fill="#161616" fill-rule="evenodd" />
<path d=${GROOVES} fill="none" stroke="#303030" stroke-width="0.35" />
${album && html`<path d=${album.tracks.slice(1).map((track) => circle(50, 50, +(OUTER - ((OUTER - INNER) * track.at) / album.len).toFixed(2))).join('')} fill="none" stroke="#6b6b6b" stroke-width="0.45" />`}
<path d="M50 50L78 13.5A46 46 0 0 1 92 31zM50 50L22 86.5A46 46 0 0 1 8 69z" fill="#fff" opacity="0.09" />
<g class=${turning ? 'disc turning' : 'disc'}>${label(album ?? { title: 'Twaalf', artist: '', ground: '#ffffff', ink: '#111111' })}</g>
</${Layer}>
${where !== 'sleeve' && html`<${Layer} key="works" name="works">
<circle cx="108" cy="14" r="7" fill="var(--ink)" />
<g class=${still ? 'arm still' : 'arm'} style=${{ transform: `rotate(${angle.toFixed(2)}deg)` }} ...${arm}>
<path d="M108 6V80" fill="none" stroke="transparent" stroke-width="16" />
<path d="M110.2 8V79" fill="none" stroke="#000" stroke-width="3.2" stroke-linecap="round" opacity=${held ? 0.35 : 0} />
<path d="M108 5V70" fill="none" stroke="#161616" stroke-width="3.2" stroke-linecap="round" />
<path d="M108 5V70" fill="none" stroke="#e9e9e9" stroke-width="2" stroke-linecap="round" />
<path d="M105.5 67h5l-.6 10h-3.8z" fill="#e9e9e9" stroke="#161616" stroke-width="0.6" />
</g>
<circle cx="108" cy="14" r="3" fill="var(--ground)" />
</${Layer}>`}
${album && html`<${Layer} key="covers" name="covers">
${where !== 'sleeve' && html`<${Cover} key="stand" name="stand" src=${album.cover} x="99" y="79.5" side="20" />`}
${where !== 'on' && html`<${Cover} key="cover" name="cover" src=${album.large} x="0.5" y="0.5" side="99" />`}
</${Layer}>`}
</div>`;

// `done` is the part of the tape that has been played, from 0 to 1.
export const Cassette = ({ show, name, inside, turning, done }) => html`<svg class="scene" viewBox="0 0 120 100" role="img" aria-label="Cassette of ${show.title}, ${inside ? 'in the player' : 'not in the player yet'}">
<rect width="120" height="100" rx="4" fill="var(--edge)" />
<rect x="6" y="6" width="108" height="72" rx="3" fill="#161616" />
<circle cx="12" cy="89" r="2.4" fill=${turning ? '#ff3b2f' : 'transparent'} stroke="var(--ink)" stroke-width="0.6" />
<path d=${GRILLE} stroke="var(--ink)" stroke-width="1.2" stroke-linecap="round" opacity="0.55" />
<g class="tape" style=${{ transform: inside ? 'translate(9.5px, 9px) scale(0.842)' : 'translate(9px, 25px) rotate(-4deg) scale(0.88)' }}>
<rect x="1" y="1" width="118" height="76" rx="5" fill="var(--ink)" stroke="var(--ground)" stroke-width="0.8" />
<rect x="9" y="8" width="102" height="50" rx="3" fill="var(--ground)" />
<clipPath id="sticker"><rect x="9" y="8" width="98" height="50" /></clipPath>
<g fill="var(--ink)" clip-path="url(#sticker)"><text x="14" y="17.5" font-size=${Math.min(6, 170 / show.title.length).toFixed(2)} font-weight="700">${show.title}</text><text x="14" y="24.5" font-size="4.6">${name.length > 42 ? `${name.slice(0, 40).trimEnd()}…` : name}</text></g>
<rect x="26" y="29" width="68" height="23" rx="11.5" fill="var(--ink)" />
<clipPath id="window"><rect x="47" y="31" width="26" height="19" rx="2" /></clipPath>
<rect x="47" y="31" width="26" height="19" rx="2" fill="var(--ground)" />
<g clip-path="url(#window)" fill="#4a2c1d"><circle cx="38" cy="40.5" r=${Math.sqrt(400 - 280 * done).toFixed(2)} /><circle cx="82" cy="40.5" r=${Math.sqrt(120 + 280 * done).toFixed(2)} /></g>
<g fill="var(--ground)"><circle cx="38" cy="40.5" r="7" /><circle cx="82" cy="40.5" r="7" /></g>
<g fill="var(--ink)"><path class=${turning ? 'reel turning' : 'reel'} d=${LEFT_TEETH} /><path class=${turning ? 'reel turning' : 'reel'} d=${RIGHT_TEETH} /></g>
<path d="M28 77l4 -14h56l4 14z" fill="none" stroke="var(--ground)" stroke-width="0.8" />
<g fill="var(--ground)"><circle cx="42" cy="70" r="2" /><circle cx="78" cy="70" r="2" /></g>
</g>
<path d="M30 6H50L26 78H6z" fill="#fff" opacity=${inside ? 0.1 : 0} />
</svg>`;

export const LittleTape = () => html`<svg viewBox="0 0 56 56" aria-hidden="true"><rect y="10" width="56" height="36" rx="3" fill="var(--ink)" /><g fill="var(--ground)"><circle cx="18" cy="28" r="6" /><circle cx="38" cy="28" r="6" /></g></svg>`;
export const Icon = ({ d, size = 24, filled }) => html`<svg class="icon" viewBox="0 0 24 24" width=${size} height=${size} aria-hidden="true" fill=${filled ? 'currentColor' : 'none'} stroke=${filled ? 'none' : 'currentColor'} stroke-width="2"><path d=${d} /></svg>`;
export const BACK = 'M20 12H4M11 5l-7 7 7 7', PLUS = 'M12 4v16M4 12h16', PLAY = 'M7 4v16l13-8z', PAUSE = 'M6 4h4v16H6zM14 4h4v16h-4z';

// Spotify's own logo. It has to be shown wherever its covers and titles are, in black or white, and at least 70 pixels wide.
export const SpotifyLogo = () => html`<svg class="logo" viewBox="0 0 512 160" role="img" aria-label="Spotify"><path fill="currentColor" d="M79.655 0C35.664 0 0 35.663 0 79.654c0 43.993 35.664 79.653 79.655 79.653c43.996 0 79.656-35.66 79.656-79.653c0-43.988-35.66-79.65-79.657-79.65zm36.53 114.884a4.963 4.963 0 0 1-6.83 1.646c-18.702-11.424-42.246-14.011-69.973-7.676a4.967 4.967 0 0 1-5.944-3.738a4.96 4.96 0 0 1 3.734-5.945c30.343-6.933 56.37-3.948 77.367 8.884a4.965 4.965 0 0 1 1.645 6.83m9.75-21.689c-1.799 2.922-5.622 3.845-8.543 2.047c-21.41-13.16-54.049-16.972-79.374-9.284a6.22 6.22 0 0 1-7.75-4.138a6.22 6.22 0 0 1 4.141-7.745c28.929-8.778 64.892-4.526 89.48 10.583c2.92 1.798 3.843 5.622 2.045 8.538m.836-22.585C101.1 55.362 58.742 53.96 34.231 61.4c-3.936 1.194-8.098-1.028-9.29-4.964a7.453 7.453 0 0 1 4.965-9.294c28.137-8.542 74.912-6.892 104.469 10.655a7.44 7.44 0 0 1 2.606 10.209c-2.092 3.54-6.677 4.707-10.206 2.605zm89.944 2.922c-13.754-3.28-16.198-5.581-16.198-10.418c0-4.57 4.299-7.645 10.7-7.645c6.202 0 12.347 2.336 18.796 7.143c.19.145.437.203.675.165a.9.9 0 0 0 .6-.367l6.715-9.466a.903.903 0 0 0-.171-1.225c-7.676-6.157-16.313-9.15-26.415-9.15c-14.848 0-25.225 8.911-25.225 21.662c0 13.673 8.95 18.515 24.417 22.252c13.155 3.031 15.38 5.57 15.38 10.11c0 5.032-4.49 8.161-11.718 8.161c-8.028 0-14.582-2.71-21.906-9.046a.93.93 0 0 0-.656-.218a.9.9 0 0 0-.619.313l-7.533 8.96a.906.906 0 0 0 .086 1.256c8.522 7.61 19.004 11.624 30.323 11.624c16 0 26.339-8.742 26.339-22.277c.028-11.421-6.81-17.746-23.561-21.821zm59.792-13.564c-6.934 0-12.622 2.732-17.321 8.33V62c0-.498-.4-.903-.894-.903h-12.318a.9.9 0 0 0-.894.902v70.009c0 .494.4.903.894.903h12.318a.9.9 0 0 0 .894-.903v-22.097c4.699 5.26 10.387 7.838 17.32 7.838c12.89 0 25.94-9.92 25.94-28.886c.019-18.97-13.032-28.894-25.93-28.894zm11.614 28.893c0 9.653-5.945 16.397-14.468 16.397c-8.418 0-14.772-7.048-14.772-16.397c0-9.35 6.354-16.397 14.772-16.397c8.38 0 14.468 6.893 14.468 16.396m47.759-28.893c-16.598 0-29.601 12.78-29.601 29.1c0 16.143 12.917 28.784 29.401 28.784c16.655 0 29.696-12.736 29.696-28.991c0-16.2-12.955-28.89-29.496-28.89zm0 45.385c-8.827 0-15.485-7.096-15.485-16.497c0-9.444 6.43-16.298 15.285-16.298c8.884 0 15.58 7.093 15.58 16.504c0 9.443-6.468 16.291-15.38 16.291m64.937-44.258h-13.554V47.24c0-.497-.4-.902-.894-.902H374.05a.906.906 0 0 0-.904.902v13.855h-5.916a.9.9 0 0 0-.894.902v10.584a.9.9 0 0 0 .894.903h5.916v27.39c0 11.062 5.508 16.674 16.38 16.674c4.413 0 8.075-.914 11.528-2.873a.88.88 0 0 0 .457-.78v-10.083a.9.9 0 0 0-.428-.76a.87.87 0 0 0-.876-.039c-2.368 1.19-4.66 1.741-7.229 1.741c-3.947 0-5.716-1.798-5.716-5.812V73.49h13.554a.9.9 0 0 0 .894-.903V62.003a.873.873 0 0 0-.884-.903zm47.217.054v-1.702c0-5.006 1.921-7.238 6.22-7.238c2.57 0 4.633.51 6.945 1.28a.895.895 0 0 0 1.18-.858l-.001-10.377a.89.89 0 0 0-.637-.865c-2.435-.726-5.555-1.47-10.235-1.47c-11.367 0-17.388 6.405-17.388 18.516v2.606H428.2a.906.906 0 0 0-.904.902v10.638c0 .497.41.903.904.903h5.916v42.237c0 .504.41.904.904.904h12.308c.504 0 .904-.4.904-.904V73.487h11.5l17.616 42.234c-1.998 4.433-3.967 5.317-6.65 5.317c-2.168 0-4.46-.646-6.79-1.93a.98.98 0 0 0-.714-.067a.9.9 0 0 0-.533.485l-4.175 9.16a.9.9 0 0 0 .39 1.17c4.356 2.359 8.284 3.367 13.145 3.367c9.093 0 14.125-4.242 18.548-15.637l21.364-55.204a.88.88 0 0 0-.095-.838a.88.88 0 0 0-.733-.392h-12.822a.9.9 0 0 0-.856.605l-13.136 37.509l-14.382-37.534a.9.9 0 0 0-.837-.58h-21.04zm-27.375-.054h-12.318a.907.907 0 0 0-.903.902v53.724c0 .504.409.904.903.904h12.318c.495 0 .904-.4.904-.904v-53.72a.9.9 0 0 0-.904-.903zm-6.088-24.464c-4.88 0-8.836 3.95-8.836 8.828a8.835 8.835 0 0 0 8.836 8.836c4.88 0 8.827-3.954 8.827-8.836a8.83 8.83 0 0 0-8.827-8.828" /></svg>`;
