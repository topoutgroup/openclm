import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { inflateSync } from 'node:zlib';
// Fontkit needs this global to shape scripts such as Devanagari.
import 'regenerator-runtime/runtime.js';
import fontkit from '@pdf-lib/fontkit';
import { StandardFonts, type Color, type PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib';

/**
 * Text for PDFs in any script the bundled fonts cover. Each font family ships as many small files, each for a range of
 * characters, so only the files a document needs are embedded in it.
 */
type Style = 'regular' | 'semibold' | 'italic';
type Glyph = { path: { commands: Array<{ command: string; args: number[] }> } };
type ShapingFont = { unitsPerEm: number; hasGlyphForCodePoint(codePoint: number): boolean; layout(text: string): { glyphs: Glyph[]; positions: Array<{ xAdvance: number; xOffset: number; yOffset: number }> } };
type FontFile = { bytes: Buffer; font: ShapingFont; has: (codePoint: number) => boolean };

const require = createRequire(import.meta.url);
const VARIANTS: Record<Style, string> = { regular: '400-normal', semibold: '600-normal', italic: '400-italic' };
// Earlier families win. Only Source Serif has every style; the others are always upright and regular.
const FAMILIES = ['source-serif-4', 'noto-sans-sc', 'noto-sans-kr', 'noto-sans-arabic', 'noto-sans-hebrew', 'noto-sans-devanagari', 'noto-sans-thai'];
const SUBSET_ORDER = ['latin', 'latin-ext', 'vietnamese', 'cyrillic', 'cyrillic-ext', 'greek', 'greek-ext'];

const subsets = FAMILIES.flatMap((family) => {
  const path = require.resolve(`@fontsource/${family}/unicode.json`); const ranges = JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>;
  const order = (name: string) => { const index = SUBSET_ORDER.indexOf(name); return index < 0 ? SUBSET_ORDER.length : index; };
  return Object.entries(ranges).sort(([a], [b]) => order(a) - order(b)).map(([name, range]) => ({
    family, prefix: join(dirname(path), 'files', `${family}-${name.replace(/[[\]]/g, '')}`),
    ranges: range.split(',').map((item) => { const [start, end] = item.trim().slice(2).split('-'); return [Number.parseInt(start!, 16), Number.parseInt(end ?? start!, 16)] as const; }),
  }));
});

/** Unpacks a WOFF file. Fontkit's own unpacking fails on some of the Chinese files. */
function unpackWoff(woff: Buffer): Buffer {
  const count = woff.readUInt16BE(12); const header = Buffer.alloc(12 + count * 16); woff.copy(header, 0, 4, 8); header.writeUInt16BE(count, 4);
  const power = Math.floor(Math.log2(count)); header.writeUInt16BE(16 << power, 6); header.writeUInt16BE(power, 8); header.writeUInt16BE(count * 16 - (16 << power), 10);
  const parts = [header]; let position = header.length;
  for (let index = 0; index < count; index++) {
    const entry = 44 + index * 20; const [offset, packedLength, length] = [4, 8, 12].map((at) => woff.readUInt32BE(entry + at)) as [number, number, number];
    const packed = woff.subarray(offset, offset + packedLength); const table = packedLength < length ? inflateSync(packed) : packed; const record = 12 + index * 16;
    woff.copy(header, record, entry, entry + 4); woff.copy(header, record + 4, entry + 16, entry + 20); header.writeUInt32BE(position, record + 8); header.writeUInt32BE(length, record + 12);
    const padded = Buffer.alloc(Math.ceil(length / 4) * 4); table.copy(padded); parts.push(padded); position += padded.length;
  }
  return Buffer.concat(parts);
}

const files = new Map<string, FontFile>();
function fontFile(path: string): FontFile {
  let file = files.get(path);
  if (!file) {
    const bytes = unpackWoff(readFileSync(path)); const font = fontkit.create(bytes) as unknown as ShapingFont;
    file = { bytes, font, has: (codePoint) => font.hasGlyphForCodePoint(codePoint) }; files.set(path, file);
  }
  return file;
}

const found = new Map<string, string | null>();
/** The font file that draws this character, or null when no bundled font can. */
function fileFor(character: string, style: Style): string | null {
  const key = `${style}${character}`; const known = found.get(key); if (known !== undefined) return known;
  const codePoint = character.codePointAt(0)!; let match: string | null = null;
  for (const subset of subsets) {
    if (!subset.ranges.some(([start, end]) => codePoint >= start && codePoint <= end)) continue;
    const path = `${subset.prefix}-${subset.family === 'source-serif-4' ? VARIANTS[style] : VARIANTS.regular}.woff`;
    if (fontFile(path).has(codePoint)) { match = path; break; }
  }
  found.set(key, match); return match;
}

/** Composes accents, and turns invisible and unusual blank characters into ones every font can draw. */
function normalize(text: string): string {
  return text.normalize('NFC').replace(/[^\S\n]/gu, ' ').replace(/\p{Zs}/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, (character) => character === '\n' || character === '\u200c' || character === '\u200d' ? character : '');
}
const RIGHT_TO_LEFT = /noto-sans-(?:arabic|hebrew)/;
const isJoiner = (character: string) => character === '\u200c' || character === '\u200d';

/** The first character that no bundled font can print, if any. */
export function unprintableCharacter(text: string): string | undefined {
  return [...normalize(text)].find((character) => character !== '\n' && !isJoiner(character) && !fileFor(character, 'regular'));
}

export function assertPrintable(text: string): void {
  const character = unprintableCharacter(text);
  if (character) throw new Error(`“${character}” can't be printed in the signed PDF. Remove it or write it another way, then try again.`);
}

/** Splits text into stretches drawn with one font. Spaces stay with the word before them, so right-to-left words keep their order. */
function split(text: string, style: Style): Array<{ path: string; text: string }> {
  const runs: Array<{ path: string; text: string }> = [];
  for (const character of normalize(text).replaceAll('\n', ' ')) {
    const last = runs.at(-1);
    if (last && (isJoiner(character) || character === ' ') && fontFile(last.path).has(character.codePointAt(0)!)) { last.text += character; continue; }
    if (isJoiner(character)) continue;
    const own = fileFor(character, style); const path = own ?? fileFor('?', style)!; const drawn = own ? character : '?';
    if (last?.path === path) last.text += drawn; else runs.push({ path, text: drawn });
  }
  // The space after a right-to-left word is drawn before what follows it, not on the word's far side.
  runs.forEach((run, index) => {
    const next = runs[index + 1]; const word = run.text.trimEnd();
    if (next && word && word !== run.text && RIGHT_TO_LEFT.test(run.path) && fontFile(next.path).has(32)) { next.text = run.text.slice(word.length) + next.text; run.text = word; }
  });
  return runs;
}

// These scripts place marks and dots around a letter, which pdf-lib's text drawing ignores. They are drawn as outlines instead.
const OUTLINED = /noto-sans-(?:arabic|hebrew|devanagari|thai)/;
const SVG_COMMAND: Record<string, string> = { moveTo: 'M', lineTo: 'L', quadraticCurveTo: 'Q', bezierCurveTo: 'C', closePath: 'Z' };
/** One line of text as an outline, in font units with y pointing down as SVG has it. */
function outline(path: string, text: string): { svg: string; width: number; unitsPerEm: number } {
  const { font } = fontFile(path); const { glyphs, positions } = font.layout(text); let x = 0; let svg = '';
  glyphs.forEach((glyph, index) => {
    const at = positions[index]!; const left = x + at.xOffset;
    for (const { command, args } of glyph.path.commands) svg += `${SVG_COMMAND[command]}${args.map((value, position) => position % 2 ? -(value + at.yOffset) : value + left).join(' ')}`;
    x += at.xAdvance;
  });
  return { svg, width: x, unitsPerEm: font.unitsPerEm };
}

export class PdfTextFont {
  constructor(private readonly style: Style, private readonly embedded: Map<string, PDFFont>) {}
  private runWidth(run: { path: string; text: string }, size: number): number {
    if (!OUTLINED.test(run.path)) return this.embedded.get(run.path)!.widthOfTextAtSize(run.text, size);
    const { width, unitsPerEm } = outline(run.path, run.text); return width * size / unitsPerEm;
  }
  width(text: string, size: number): number { return split(text, this.style).reduce((total, run) => total + this.runWidth(run, size), 0); }
  /** Draws one line. With maxWidth, text that is too long is made smaller until it fits. */
  draw(page: PDFPage, text: string, options: { x: number; y: number; size: number; color: Color; maxWidth?: number }): void {
    const natural = this.width(text, options.size);
    const size = options.maxWidth && natural > options.maxWidth ? options.size * options.maxWidth / natural : options.size; let x = options.x;
    for (const run of split(text, this.style)) {
      if (OUTLINED.test(run.path)) { const { svg, unitsPerEm } = outline(run.path, run.text); if (svg) page.drawSvgPath(svg, { x, y: options.y, scale: size / unitsPerEm, color: options.color }); }
      else page.drawText(run.text, { x, y: options.y, size, font: this.embedded.get(run.path)!, color: options.color });
      x += this.runWidth(run, size);
    }
  }
}

export type PdfFonts = Record<Style, PdfTextFont> & { mono: PDFFont };

/** Embeds the fonts needed to draw the given text. Anything drawn later must be part of it, or be plain Latin text. */
export async function embedPdfFonts(document: PDFDocument, text: string): Promise<PdfFonts> {
  document.registerFontkit(fontkit); const embedded = new Map<string, PDFFont>();
  for (const style of Object.keys(VARIANTS) as Style[]) for (const { path } of split(`${LATIN}\n${text}`, style)) if (!OUTLINED.test(path) && !embedded.has(path)) embedded.set(path, await document.embedFont(fontFile(path).bytes, { subset: true }));
  return { regular: new PdfTextFont('regular', embedded), semibold: new PdfTextFont('semibold', embedded), italic: new PdfTextFont('italic', embedded), mono: await document.embedFont(StandardFonts.Helvetica) };
}
const LATIN = 'Latin text?';
