// Two colours from a cover: the one that fills most of it, and one from the same cover that reads well on top.
const SIZE = 48;
const PLAIN = { ground: '#e8e4da', ink: '#161616' };

const channel = (value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a, b) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};
const hex = (colour) => `#${colour.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
const rgb = (colour) => [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16));
const mix = (a, b, part) => a.map((value, i) => value * part + b[i] * (1 - part));
const chroma = (colour) => (Math.max(...colour) - Math.min(...colour)) / 255;

export const isDark = (colour) => luminance(rgb(colour)) < 0.18;

// `pixels` is the RGBA data of a square picture.
export function pick(pixels) {
  const size = Math.sqrt(pixels.length / 4), buckets = new Map();
  for (let i = 0; i < pixels.length; i += 4) {
    const x = (i / 4) % size, y = Math.floor(i / 4 / size);
    const weight = Math.min(x, y, size - 1 - x, size - 1 - y) < 3 ? 3 : 1; // a background usually reaches the edge
    const colour = [pixels[i], pixels[i + 1], pixels[i + 2]], key = colour.map((value) => value >> 5).join();
    const bucket = buckets.get(key) ?? { weight: 0, sum: [0, 0, 0] };
    bucket.weight += weight;
    bucket.sum = bucket.sum.map((value, n) => value + colour[n] * weight);
    buckets.set(key, bucket);
  }
  // Join shades that are nearly the same, starting from the most common one.
  const groups = [];
  let total = 0;
  for (const { weight, sum } of [...buckets.values()].sort((a, b) => b.weight - a.weight)) {
    total += weight;
    const colour = sum.map((value) => value / weight);
    const near = groups.find((group) => Math.hypot(...group.colour.map((value, n) => value - colour[n])) < 40);
    if (near) {
      near.colour = mix(near.colour, colour, near.weight / (near.weight + weight));
      near.weight += weight;
    } else groups.push({ colour, weight });
  }
  groups.sort((a, b) => b.weight - a.weight);
  const ground = groups[0].colour, white = [255, 255, 255], black = [0, 0, 0];
  const score = (colour) => Math.min(contrast(ground, colour), 9) + 4 * chroma(colour);
  const readable = groups.filter((group) => group.weight > total * 0.012 && contrast(ground, group.colour) >= 5).sort((a, b) => score(b.colour) - score(a.colour));
  const plain = contrast(ground, white) > contrast(ground, black) ? white : black, tinted = mix(ground, plain, 0.12);
  const ink = readable[0]?.colour ?? (contrast(ground, tinted) >= 5 ? tinted : plain);
  return { ground: hex(ground), ink: hex(ink) };
}

export async function coloursOf(url) {
  try {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.src = url;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE });
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, SIZE, SIZE);
    return pick(context.getImageData(0, 0, SIZE, SIZE).data);
  } catch {
    return PLAIN; // no picture, or a picture that may not be read
  }
}
