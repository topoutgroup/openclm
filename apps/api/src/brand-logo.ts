import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { effectiveLogo, type EntityBranding, type InstallationSettings } from '@bytecrunch/contracts-domain';

export type BrandLogo = {
  png: Buffer; width: number; height: number; kind: 'lockup' | 'symbol';
  /** Set when much of the logo would vanish on that background, so it needs the opposite colour behind it. */
  plateOnDark: boolean; plateOnLight: boolean;
};

// Twice the largest size it is shown at, so it stays sharp on dense screens and in print.
const MAX = { width: 480, height: 120 };
const cache = new Map<string, Promise<BrandLogo | null>>();

/** Email clients and PDFs cannot be relied on to show SVG or WebP, so every logo becomes a small PNG. */
export function brandLogo(settings: InstallationSettings, branding?: EntityBranding | null): Promise<BrandLogo | null> {
  const logo = effectiveLogo(settings, branding);
  if (!logo) return Promise.resolve(null);
  const key = `${logo.kind}:${createHash('sha256').update(logo.dataUrl).digest('hex')}`;
  let result = cache.get(key);
  if (!result) {
    // A logo that cannot be drawn must never hold up an email or a signature: the name is shown instead.
    result = convert(logo.dataUrl, logo.kind).catch((error: unknown) => {
      console.warn(`A brand logo could not be used in emails and PDFs: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    });
    if (cache.size >= 50) cache.delete(cache.keys().next().value!);
    cache.set(key, result);
  }
  return result;
}

async function convert(dataUrl: string, kind: BrandLogo['kind']): Promise<BrandLogo | null> {
  const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  const svg = dataUrl.startsWith('data:image/svg+xml');
  // The server has no fonts, so live text in an SVG would silently disappear from the logo.
  if (svg && /<(?:\w+:)?text[\s>]/i.test(bytes.toString('utf8'))) throw new Error('the SVG contains text that has not been converted to outlines.');
  const limits = { limitInputPixels: 40_000_000 };
  const { width = 1, height = 1 } = await sharp(bytes, limits).metadata();
  const density = svg ? Math.min(2400, Math.max(1, 72 * Math.min(MAX.width / width, MAX.height / height))) : undefined;
  const { data, info } = await sharp(bytes, { ...limits, ...(density ? { density } : {}) })
    .rotate().resize({ ...MAX, fit: 'inside', withoutEnlargement: true }).toColourspace('srgb').ensureAlpha()
    .raw().timeout({ seconds: 5 }).toBuffer({ resolveWithObject: true });
  const seen = visibility(data);
  if (!seen) throw new Error('the image is empty.');
  const png = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
  return { png, width: info.width, height: info.height, kind, ...seen };
}

/** How much of the visible logo has almost no contrast with a near-black or a white background. */
function visibility(rgba: Buffer): { plateOnDark: boolean; plateOnLight: boolean } | null {
  const linear = (value: number) => (value /= 255) <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  let visible = 0; let lostOnDark = 0; let lostOnLight = 0; let transparent = 0;
  for (let index = 0; index < rgba.length; index += 4) {
    if (rgba[index + 3]! < 128) { transparent++; continue; }
    const luminance = 0.2126 * linear(rgba[index]!) + 0.7152 * linear(rgba[index + 1]!) + 0.0722 * linear(rgba[index + 2]!);
    visible++;
    if ((luminance + 0.05) / 0.053 < 1.8) lostOnDark++;
    if (1.05 / (luminance + 0.05) < 1.5) lostOnLight++;
  }
  if (!visible) return null;
  // An image that is almost fully opaque brings its own background.
  const cutOut = transparent * 40 >= rgba.length;
  const needed = (lost: number, other: number) => cutOut && lost / visible > 0.15 && other < lost;
  return { plateOnDark: needed(lostOnDark, lostOnLight), plateOnLight: needed(lostOnLight, lostOnDark) };
}

/** Fits the logo in a box, keeping its proportions. */
export function logoSize(logo: BrandLogo, maxWidth: number, maxHeight: number): { width: number; height: number } {
  const scale = Math.min(maxWidth / logo.width, maxHeight / logo.height);
  return { width: Math.max(1, Math.round(logo.width * scale)), height: Math.max(1, Math.round(logo.height * scale)) };
}
