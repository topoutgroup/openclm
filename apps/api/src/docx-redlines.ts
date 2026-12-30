import { XMLSerializer, type Document as XmlDocument, type Element as XmlElement, type Node as XmlNode } from '@xmldom/xmldom';
import { strFromU8, strToU8, zipSync } from 'fflate';
import { InvalidDocxError, WORD, closest, elements, isFallback, parse, setText, storyNames, unpack, type Package } from './docx.js';

/** A change to the text of a document, in character offsets of `documentLayout().text`. */
export interface TextEdit { start: number; end: number; text: string; author?: { name: string; date: string } | undefined }
/** `accept` changes the text, `track` writes Word tracked changes, `show` draws them as colored text for a PDF. */
export type EditMode = 'accept' | 'track' | 'show';

interface Piece { node: XmlElement; run: XmlElement; start: number; end: number }
interface Line { paragraph: XmlElement; pieces: Piece[]; start: number; end: number; style: string; soft: boolean }
export interface LayoutLine { start: number; end: number; style: string; /** The break after this line can be removed. */ soft: boolean }
export interface LayoutStory { name: string; start: number; end: number; lines: LayoutLine[] }
export interface RevisedStory { name: string; lines: Array<{ text: string; style: string }> }

const TEXT = new Set(['t', 'tab', 'br', 'cr']);
const SPACERS = new Set(['proofErr', 'bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd', 'permStart', 'permEnd']);
const childElements = (node: XmlNode) => Array.from(node.childNodes).filter((item): item is XmlElement => item.nodeType === 1);
const child = (node: XmlElement, name: string) => childElements(node).find((item) => item.localName === name && item.namespaceURI === WORD);
const attribute = (node: XmlElement | undefined, name: string) => node?.getAttributeNS(WORD, name) ?? '';

function styleOf(paragraph: XmlElement): string {
  const properties = child(paragraph, 'pPr'); const numbering = properties && child(properties, 'numPr');
  return [attribute(properties && child(properties, 'pStyle'), 'val'), numbering ? attribute(child(numbering, 'numId'), 'val') : '', numbering ? attribute(child(numbering, 'ilvl'), 'val') : '', closest(paragraph, 'tc') ? 'cell' : ''].join('|');
}

function piecesOf(paragraph: XmlElement): Piece[] {
  const pieces: Piece[] = []; let offset = 0;
  for (const node of Array.from(paragraph.getElementsByTagNameNS(WORD, '*'))) {
    if (!TEXT.has(node.localName!) || closest(node, 'p') !== paragraph) continue;
    const run = closest(node, 'r'); if (!run) continue;
    const length = node.localName === 't' ? (node.textContent ?? '').length : 1;
    if (length) pieces.push({ node, run, start: offset, end: offset += length });
  }
  return pieces;
}
const pieceText = ({ node }: Piece) => node.localName === 't' ? node.textContent ?? '' : node.localName === 'tab' ? '\t' : '\n';

function nextParagraph(paragraph: XmlElement): XmlElement | undefined {
  for (let next = paragraph.nextSibling; next; next = next.nextSibling) if (next.nodeType === 1 && !SPACERS.has((next as XmlElement).localName!)) return (next as XmlElement).localName === 'p' ? next as XmlElement : undefined;
  return undefined;
}

/** Removing one of these paragraphs would also lose a picture, a section or half of a field. */
function isFixed(paragraph: XmlElement): boolean {
  const marks = elements(paragraph, 'fldChar').map((item) => attribute(item, 'fldCharType'));
  return ['drawing', 'pict', 'object', 'sectPr'].some((name) => elements(paragraph, name).length > 0) || marks.filter((item) => item === 'begin').length !== marks.filter((item) => item === 'end').length;
}

/** The same text that readDocx returns for one part of the document, with the position of every line. */
function layoutStory(story: XmlDocument, base: number): { text: string; lines: Line[] } {
  const paragraphs = elements(story, 'p').filter((item) => !isFallback(item)); const all: Line[] = []; let text = '';
  for (const paragraph of paragraphs) {
    const pieces = piecesOf(paragraph); const start = all.length ? text.length + 1 : 0; const line = pieces.map(pieceText).join('');
    text += `${all.length ? '\n' : ''}${line}`; all.push({ paragraph, pieces, start, end: start + line.length, style: styleOf(paragraph), soft: false });
  }
  const trimmed = text.trim(); const shift = base - (text.length - text.trimStart().length); const limit = base + trimmed.length;
  all.forEach((line, index) => {
    const next = all[index + 1]; line.soft = Boolean(next && nextParagraph(line.paragraph) === next.paragraph && !isFixed(line.paragraph) && !isFixed(next.paragraph));
    line.start += shift; line.end += shift; for (const piece of line.pieces) { piece.start += line.start; piece.end += line.start; }
  });
  const lines = trimmed ? all.filter((line) => line.start <= limit && line.end >= base) : [];
  if (lines.length) lines.at(-1)!.soft = false;
  return { text: trimmed, lines };
}

function layout(stories: Map<string, XmlDocument>) {
  let text = ''; const result: Array<{ name: string; start: number; end: number; lines: Line[] }> = [];
  for (const [name, story] of stories) {
    const start = text ? text.length + 2 : 0; const part = layoutStory(story, start); if (!part.text) continue;
    text += `${text ? '\n\n' : ''}${part.text}`; result.push({ name, start, end: start + part.text.length, lines: part.lines });
  }
  return { text, stories: result };
}

const parseStories = (parts: Package) => new Map(storyNames(parts).map((name) => [name, parse(parts[name]!)]));

export function documentLayout(bytes: Uint8Array): { text: string; stories: LayoutStory[] } {
  const { text, stories } = layout(parseStories(unpack(bytes)));
  return { text, stories: stories.map((story) => ({ ...story, lines: story.lines.map((line) => ({ start: Math.max(line.start, story.start), end: Math.min(line.end, story.end), style: line.style, soft: line.soft })) })) };
}

/** Reads a file someone edited, as it would be with all of its tracked changes accepted. */
export function readRevisedDocx(bytes: Uint8Array): RevisedStory[] {
  const parts = unpack(bytes); const result: RevisedStory[] = [];
  for (const [name, story] of parseStories(parts)) {
    const lines: RevisedStory['lines'] = []; let carried = ''; let carriedInto: XmlElement | undefined;
    for (const paragraph of elements(story, 'p')) {
      if (isFallback(paragraph)) continue;
      const row = closest(paragraph, 'tr'); const rowProperties = row && child(row, 'trPr'); if (rowProperties && child(rowProperties, 'del')) continue;
      const own = piecesOf(paragraph).filter(({ node }) => !['del', 'moveFrom'].some((mark) => { const change = closest(node, mark); return change !== null && closest(change, 'p') === paragraph; })).map(pieceText).join('');
      const text = (carriedInto === paragraph ? carried : '') + own; carried = ''; carriedInto = undefined;
      const properties = child(paragraph, 'pPr'); const mark = properties && child(properties, 'rPr');
      if (mark && (child(mark, 'del') || child(mark, 'moveFrom'))) {
        const next = nextParagraph(paragraph); if (next) { carried = text; carriedInto = next; continue; }
        if (!text) continue;
      }
      lines.push({ text, style: styleOf(paragraph) });
    }
    while (lines.length && !lines[0]!.text.trim()) lines.shift(); while (lines.length && !lines.at(-1)!.text.trim()) lines.pop();
    if (!lines.length) continue;
    lines[0]!.text = lines[0]!.text.trimStart(); lines.at(-1)!.text = lines.at(-1)!.text.trimEnd(); result.push({ name, lines });
  }
  return result;
}

/** Gives every picture, note or field mark its own run, so text around it can be removed on its own. */
function separateText(line: Line): void {
  for (const run of new Set(line.pieces.map((piece) => piece.run))) {
    let current = run; let kind: boolean | undefined; const style = child(run, 'rPr');
    for (const node of childElements(run)) {
      if (node === style) continue;
      const text = TEXT.has(node.localName!); if (kind === undefined || text === kind) { kind = text; if (current !== run) current.appendChild(node); continue; }
      const next = run.cloneNode(false) as XmlElement; if (style) next.appendChild(style.cloneNode(true)); next.appendChild(node);
      current.parentNode!.insertBefore(next, current.nextSibling); current = next; kind = text;
    }
  }
}

/** Makes sure a run ends exactly at this position. */
function splitAt(line: Line, position: number): void {
  const inside = line.pieces.find((piece) => piece.start < position && position < piece.end);
  if (inside) {
    const text = inside.node.textContent ?? ''; const rest = inside.node.cloneNode(false) as XmlElement; inside.node.parentNode!.insertBefore(rest, inside.node.nextSibling);
    setText(rest, text.slice(position - inside.start)); setText(inside.node, text.slice(0, position - inside.start));
  }
  const pieces = refresh(line); const after = pieces.find((piece) => piece.start === position); const before = pieces.find((piece) => piece.end === position);
  if (!after || before?.run !== after.run) return;
  const next = after.run.cloneNode(false) as XmlElement; const style = child(after.run, 'rPr'); if (style) next.appendChild(style.cloneNode(true));
  for (let node: XmlNode | null = after.node; node;) { const following: XmlNode | null = node.nextSibling; next.appendChild(node); node = following; }
  after.run.parentNode!.insertBefore(next, after.run.nextSibling); refresh(line);
}
function refresh(line: Line): Piece[] { line.pieces = piecesOf(line.paragraph).map((piece) => ({ ...piece, start: piece.start + line.start, end: piece.end + line.start })); return line.pieces; }

class Editor {
  private id = 900_000;
  constructor(private readonly mode: EditMode, private readonly story: XmlDocument) {}

  private make(name: string, attributes: Record<string, string> = {}): XmlElement {
    const node = this.story.createElementNS(WORD, `w:${name}`);
    for (const [key, value] of Object.entries(attributes)) node.setAttributeNS(WORD, `w:${key}`, value);
    return node;
  }
  private change(name: 'ins' | 'del', edit: TextEdit): XmlElement { return this.make(name, { id: String(this.id++), author: edit.author?.name ?? 'Reviewer', date: (edit.author?.date ?? '1970-01-01T00:00:00Z').replace(/\.\d+Z$/, 'Z') }); }
  private properties(run: XmlElement): XmlElement {
    const existing = child(run, 'rPr'); if (existing) return existing;
    const created = this.make('rPr'); run.insertBefore(created, run.firstChild); return created;
  }
  private paint(run: XmlElement, kind: 'ins' | 'del'): void {
    const properties = this.properties(run);
    for (const name of ['color', 'u', 'strike', 'dstrike', 'vanish']) { const node = child(properties, name); if (node) properties.removeChild(node); }
    if (kind === 'del') properties.appendChild(this.make('strike'));
    properties.appendChild(this.make('color', { val: kind === 'del' ? 'B3261E' : '1F5FBF' }));
    if (kind === 'ins') properties.appendChild(this.make('u', { val: 'single' }));
  }
  private markParagraph(paragraph: XmlElement, kind: 'ins' | 'del', edit: TextEdit): void {
    let properties = child(paragraph, 'pPr'); if (!properties) { properties = this.make('pPr'); paragraph.insertBefore(properties, paragraph.firstChild); }
    let style = child(properties, 'rPr'); if (!style) { style = this.make('rPr'); properties.insertBefore(style, child(properties, 'sectPr') ?? null); }
    style.insertBefore(this.change(kind, edit), style.firstChild);
  }
  private remove(run: XmlElement, edit: TextEdit): XmlElement {
    if (this.mode === 'accept') { run.parentNode!.removeChild(run); return run; }
    if (this.mode === 'show') { this.paint(run, 'del'); return run; }
    for (const node of childElements(run).filter((item) => item.localName === 't')) {
      const deleted = this.make('delText'); deleted.setAttribute('xml:space', 'preserve'); deleted.textContent = node.textContent; run.replaceChild(deleted, node);
    }
    const wrapper = this.change('del', edit); run.parentNode!.insertBefore(wrapper, run); wrapper.appendChild(run); return wrapper;
  }
  private drop(paragraph: XmlElement, edit: TextEdit): void {
    if (this.mode === 'track') return this.markParagraph(paragraph, 'del', edit);
    if (this.mode === 'show') return;
    for (const node of childElements(paragraph)) if (node.localName === 'bookmarkStart' || node.localName === 'bookmarkEnd') paragraph.parentNode!.insertBefore(node, paragraph);
    paragraph.parentNode!.removeChild(paragraph);
  }
  private insertion(text: string, style: XmlElement | undefined, edit: TextEdit): XmlElement {
    const run = this.make('r'); if (style) run.appendChild(style.cloneNode(true));
    text.split('\t').forEach((part, index) => {
      if (index) run.appendChild(this.make('tab'));
      if (part) { const node = this.make('t'); setText(node, part); run.appendChild(node); }
    });
    if (this.mode === 'accept') return run;
    if (this.mode === 'show') { this.paint(run, 'ins'); return run; }
    const wrapper = this.change('ins', edit); wrapper.appendChild(run); return wrapper;
  }
  private emptyCopy(paragraph: XmlElement): XmlElement {
    const copy = this.make('p'); const properties = child(paragraph, 'pPr');
    if (properties) {
      const clone = properties.cloneNode(true) as XmlElement; copy.appendChild(clone);
      for (const name of ['sectPr', 'pageBreakBefore']) { const node = child(clone, name); if (node) clone.removeChild(node); }
      const style = child(clone, 'rPr'); for (const node of style ? childElements(style) : []) if (node.localName === 'ins' || node.localName === 'del') style!.removeChild(node);
    }
    return copy;
  }

  apply(lines: Line[], edit: TextEdit): void {
    const from = lines.findIndex((line) => line.start <= edit.start && edit.start <= line.end); const to = lines.findIndex((line) => line.start <= edit.end && edit.end <= line.end);
    if (from < 0 || to < from) throw new InvalidDocxError('This passage could not be found in the Word document.');
    if (lines.slice(from, to).some((line) => !line.soft)) throw new InvalidDocxError('This passage runs across table cells, pictures or sections. Suggest a separate change for each part.');
    const affected = lines.slice(from, to + 1); const first = affected[0]!; const last = affected.at(-1)!;
    const whole = edit.end === last.end; const fromStart = edit.start === first.start;
    if (affected.length > 1 && !whole && !fromStart && edit.text.includes('\n')) {
      // A break remains, so each half is changed on its own.
      const [head, ...rest] = edit.text.split('\n');
      this.apply(affected.slice(1), { ...edit, start: affected[1]!.start, text: rest.join('\n') });
      return this.apply([first], { ...edit, end: first.end, text: head! });
    }
    for (const line of affected) { separateText(line); refresh(line); splitAt(line, Math.max(edit.start, line.start)); splitAt(line, Math.min(edit.end, line.end)); }

    // The paragraph that stays keeps its own numbering and style.
    const kept = affected.length > 1 && !whole && fromStart ? last : first;
    const before = kept.pieces.filter((piece) => piece.end <= (kept === first ? edit.start : kept.start)).at(-1); const after = kept.pieces.find((piece) => piece.start >= (kept === last ? edit.end : kept.end));
    const removed = affected.map((line) => [...new Set(line.pieces.filter((piece) => piece.start >= edit.start && piece.end <= edit.end).map((piece) => piece.run))]);
    const mark = child(kept.paragraph, 'pPr'); const style = child((removed.flat()[0] ?? before?.run ?? after?.run ?? this.make('r')), 'rPr') ?? (mark && child(mark, 'rPr')); const base = style?.cloneNode(true) as XmlElement | undefined;
    for (const node of base ? childElements(base) : []) if (['ins', 'del', 'rPrChange'].includes(node.localName!)) base!.removeChild(node);
    // Holds the place while the runs around it change.
    const place = this.make('r'); const own = removed[affected.indexOf(kept)]!; const beside = own.at(-1) ?? before?.run;
    if (beside) { let anchor: XmlNode = beside; while (anchor.parentNode !== kept.paragraph && !anchor.nextSibling) anchor = anchor.parentNode!; anchor.parentNode!.insertBefore(place, anchor.nextSibling); }
    else if (after) { let anchor: XmlNode = after.run; while (anchor.parentNode !== kept.paragraph && !anchor.previousSibling) anchor = anchor.parentNode!; anchor.parentNode!.insertBefore(place, anchor); }
    else kept.paragraph.appendChild(place);
    for (const run of removed.flat()) this.remove(run, edit);

    if (affected.length > 1) {
      if (whole) affected.slice(1).forEach((line) => this.drop(line.paragraph, edit));
      else if (fromStart) affected.slice(0, -1).forEach((line) => this.drop(line.paragraph, edit));
      else if (this.mode === 'track') affected.slice(0, -1).forEach((line) => this.markParagraph(line.paragraph, 'del', edit));
      else if (this.mode === 'accept') {
        for (const node of childElements(last.paragraph)) if (node.localName !== 'pPr') first.paragraph.appendChild(node);
        affected.slice(1).forEach((line) => this.drop(line.paragraph, edit));
      }
    }
    if (edit.text) this.insert(kept.paragraph, place, edit, base, !before, !after);
    place.parentNode!.removeChild(place);
  }

  private insert(paragraph: XmlElement, place: XmlElement, edit: TextEdit, style: XmlElement | undefined, atStart: boolean, atEnd: boolean): void {
    const texts = edit.text.split('\n'); const put = (target: XmlNode, text: string, reference: XmlNode | null) => { if (text) target.insertBefore(this.insertion(text, style, edit), reference); };
    if (texts.length === 1) return put(place.parentNode!, texts[0]!, place);
    const parent = paragraph.parentNode!;
    const created = (text: string) => { const copy = this.emptyCopy(paragraph); put(copy, text, null); if (this.mode === 'track') this.markParagraph(copy, 'ins', edit); return copy; };
    if (!atEnd && atStart) {
      for (const text of texts.slice(0, -1)) parent.insertBefore(created(text), paragraph);
      return put(place.parentNode!, texts.at(-1)!, place);
    }
    const next = paragraph.nextSibling; const copies = texts.slice(1).map(created); put(place.parentNode!, texts[0]!, place);
    for (const copy of copies) parent.insertBefore(copy, next);
    const tail = copies.at(-1)!;
    // Another change may already have removed the break after this paragraph. That break now follows the last new one.
    const own = child(paragraph, 'pPr'); const ownMark = own && child(own, 'rPr'); const gone = ownMark && child(ownMark, 'del'); if (gone) child(child(tail, 'pPr')!, 'rPr')!.appendChild(gone);
    if (atEnd) {
      const properties = child(paragraph, 'pPr'); const section = properties && child(properties, 'sectPr');
      if (section) { let target = child(tail, 'pPr'); if (!target) { target = this.make('pPr'); tail.insertBefore(target, tail.firstChild); } target.appendChild(section); }
      return;
    }
    let anchor: XmlNode = place; while (anchor.parentNode !== paragraph) anchor = anchor.parentNode!;
    for (let node = anchor.nextSibling; node;) { const following: XmlNode | null = node.nextSibling; tail.appendChild(node); node = following; }
    if (this.mode === 'track') {
      // The break is what was added, so it belongs to the first half; the second half keeps the original one.
      this.markParagraph(paragraph, 'ins', edit); const mark = child(child(tail, 'pPr')!, 'rPr')!; mark.removeChild(child(mark, 'ins')!);
    }
  }
}

/** Applies changes that do not overlap. Offsets refer to `documentLayout(bytes).text`. */
export function applyEdits(bytes: Uint8Array, edits: TextEdit[], mode: EditMode): Uint8Array {
  if (!edits.length) return bytes;
  const parts = unpack(bytes); const stories = parseStories(parts); const changed = new Set<string>();
  const editors = new Map([...stories].map(([name, story]) => [name, new Editor(mode, story)])); const { stories: placed } = layout(stories);
  // From the end, so the offsets of the remaining changes stay valid.
  for (const edit of [...edits].sort((a, b) => b.start - a.start || b.end - a.end)) {
    const target = placed.find((story) => story.start <= edit.start && edit.end <= story.end); if (!target) throw new InvalidDocxError('This passage could not be found in the Word document.');
    const lines = changed.has(target.name) ? layoutStory(stories.get(target.name)!, target.start).lines : target.lines;
    editors.get(target.name)!.apply(lines, edit); changed.add(target.name);
  }
  for (const name of changed) parts[name] = strToU8(new XMLSerializer().serializeToString(stories.get(name)!));
  return zipSync(parts, { level: 6 });
}

/** Removes what the text does not show, such as the author, internal comments and the path of the author's template. */
export function withoutPrivateParts(bytes: Uint8Array): Uint8Array {
  const parts = unpack(bytes); const hidden = /^(?:docProps\/|customXml\/|word\/(?:comments\w*|people|glossary\/.*)(?:\.xml|\.rels)?$|word\/_rels\/(?:comments\w*|settings)\.xml\.rels$)/i;
  const removed = new Set(Object.keys(parts).filter((name) => hidden.test(name))); for (const name of removed) delete parts[name];
  const save = (name: string, document: XmlDocument) => { parts[name] = strToU8(new XMLSerializer().serializeToString(document)); };
  for (const name of Object.keys(parts).filter((item) => item.endsWith('.rels') || item === '[Content_Types].xml')) {
    const document = parse(parts[name]!); const folder = name.replace(/_rels\/[^/]*$/, '').replace('[Content_Types].xml', '');
    for (const node of Array.from(document.getElementsByTagName('*'))) {
      const target = node.localName === 'Override' ? node.getAttribute('PartName') : node.localName === 'Relationship' && node.getAttribute('TargetMode') !== 'External' ? node.getAttribute('Target') : null;
      if (target && removed.has(resolvePath(folder, target))) node.parentNode!.removeChild(node);
    }
    save(name, document);
  }
  for (const name of storyNames(parts)) {
    if (!/comment(?:Range|Reference)/.test(strFromU8(parts[name]!))) continue;
    const story = parse(parts[name]!); for (const mark of ['commentRangeStart', 'commentRangeEnd', 'commentReference']) for (const node of elements(story, mark)) node.parentNode!.removeChild(node);
    save(name, story);
  }
  if (parts['word/settings.xml']) { const settings = parse(parts['word/settings.xml']); for (const name of ['attachedTemplate', 'mailMerge']) for (const node of elements(settings, name)) node.parentNode!.removeChild(node); save('word/settings.xml', settings); }
  return zipSync(parts, { level: 6 });
}

function resolvePath(folder: string, target: string): string {
  const path: string[] = []; for (const part of (target.startsWith('/') ? target : `${folder}${target}`).split('/')) { if (part === '..') path.pop(); else if (part && part !== '.') path.push(part); }
  return path.join('/');
}
