import { DOMParser, XMLSerializer, type Document as XmlDocument, type Element as XmlElement, type Node as XmlNode } from '@xmldom/xmldom';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { CUSTOM_FIELD, TEMPLATE_VARIABLES, WORD_SIGNATURE_VARIABLES } from '@bytecrunch/contracts-domain';

export const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PLACEHOLDER = /\{\{[a-z0-9_.]+\}\}/gi;
const SIGNATURES = '{{signature_blocks}}';
const SIGNING_FIELD = /\{\{(sender|counterparty)\.(signature|signature_date)\}\}/;
export const BLANK = '_'.repeat(30);
const KNOWN = new Set<string>([...TEMPLATE_VARIABLES, ...WORD_SIGNATURE_VARIABLES, '{{party_one}}', '{{party_two}}']);
const MAX_ENTRIES = 2_000;
const MAX_UNPACKED_BYTES = 100 * 1024 * 1024;
const MAX_XML_BYTES = 20 * 1024 * 1024;
export const BODY = 'word/document.xml';
const STORY = /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/;
const REVISIONS = ['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange', 'pPrChange', 'sectPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange', 'cellIns', 'cellDel', 'cellMerge', 'numberingChange'];

export interface SignatureBlock { name: string; title: string; email: string; party: string; side: 'sender' | 'counterparty' }
export type Package = Record<string, Uint8Array>;

export class InvalidDocxError extends Error {}

export function unpack(bytes: Uint8Array): Package {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new InvalidDocxError('This file is not a .docx document. Password-protected files and the older .doc format are not supported; save it as an unprotected .docx in Word first.');
  let entries = 0; let size = 0;
  let parts: Package;
  try {
    // Sizes are checked before inflating, and fflate never writes past the declared size.
    parts = unzipSync(bytes, { filter: (file) => {
      entries += 1; size += file.originalSize;
      if (entries > MAX_ENTRIES || size > MAX_UNPACKED_BYTES || (/\.(?:xml|rels)$/i.test(file.name) && file.originalSize > MAX_XML_BYTES)) throw new InvalidDocxError('This Word document is too large to process.');
      if (file.name.startsWith('/') || file.name.includes('\\') || file.name.split('/').includes('..')) throw new InvalidDocxError('This Word document contains invalid file paths.');
      return true;
    } });
  } catch (error) {
    if (error instanceof InvalidDocxError) throw error;
    throw new InvalidDocxError('This Word document is damaged and could not be opened.');
  }
  if (!parts[BODY] || !parts['[Content_Types].xml']) throw new InvalidDocxError('This file is not a valid Word document.');
  return parts;
}

export function parse(part: Uint8Array): XmlDocument {
  const source = strFromU8(part);
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new InvalidDocxError('This Word document contains unsupported XML declarations.');
  try { return new DOMParser({ onError: (level, message) => { if (level !== 'warning') throw new Error(message); } }).parseFromString(source, 'application/xml'); }
  catch { throw new InvalidDocxError('This Word document is damaged and could not be opened.'); }
}

function assertSafe(parts: Package): void {
  const names = Object.keys(parts);
  if (names.some((name) => /vbaProject|vbaData|\/activeX\//i.test(name)) || /macroEnabled/i.test(strFromU8(parts['[Content_Types].xml']!))) throw new InvalidDocxError('Word documents with macros or active content are not supported. Save a copy as a plain .docx and try again.');
  for (const name of names.filter((item) => item.endsWith('.rels'))) {
    for (const relation of Array.from(parse(parts[name]!).getElementsByTagName('*'))) {
      if (relation.localName !== 'Relationship' || relation.getAttribute('TargetMode') !== 'External') continue;
      const type = relation.getAttribute('Type')?.split('/').at(-1);
      // Links and the author's local template path are inert. Anything else would be fetched when the file is opened.
      if (type !== 'hyperlink' && type !== 'attachedTemplate') throw new InvalidDocxError('This Word document links to content outside the file, such as a linked image. Embed that content in the document and try again.');
    }
  }
}

export const elements = (root: XmlDocument | XmlElement, name: string): XmlElement[] => Array.from(root.getElementsByTagNameNS(WORD, name));

export function closest(node: XmlNode, name: string): XmlElement | null {
  for (let current = node.parentNode; current; current = current.parentNode) if ((current as XmlElement).localName === name && (current as XmlElement).namespaceURI === WORD) return current as XmlElement;
  return null;
}

// Word splits text across runs freely, so placeholders are matched over the whole paragraph.
function textNodes(paragraph: XmlElement): XmlElement[] { return elements(paragraph, 't').filter((node) => closest(node, 'p') === paragraph); }

// Word stores text boxes twice: the real one and a legacy copy for old readers.
export function isFallback(node: XmlNode): boolean {
  for (let current = node.parentNode; current; current = current.parentNode) if ((current as XmlElement).localName === 'Fallback') return true;
  return false;
}

function paragraphText(paragraph: XmlElement): string {
  return Array.from(paragraph.getElementsByTagNameNS(WORD, '*')).filter((node) => closest(node, 'p') === paragraph && closest(node, 'r')).map((node) => node.localName === 't' ? node.textContent ?? '' : node.localName === 'tab' ? '\t' : node.localName === 'br' || node.localName === 'cr' ? '\n' : '').join('');
}

export function storyNames(parts: Package): string[] { return Object.keys(parts).filter((name) => STORY.test(name)).sort((a, b) => a === BODY ? -1 : b === BODY ? 1 : a.localeCompare(b)); }

/** Checks an uploaded document and returns its text, with placeholders intact. */
export function readDocx(bytes: Uint8Array): string {
  const parts = unpack(bytes); assertSafe(parts);
  const stories: string[] = [];
  for (const name of storyNames(parts)) {
    const story = parse(parts[name]!);
    if (REVISIONS.some((revision) => elements(story, revision).length > 0)) throw new InvalidDocxError('This document has unresolved tracked changes. Accept or reject every change before saving it.');
    const text = elements(story, 'p').filter((paragraph) => !isFallback(paragraph)).map(paragraphText).join('\n').trim();
    const misplaced = name === BODY ? undefined : text.includes(SIGNATURES) ? SIGNATURES : text.match(SIGNING_FIELD)?.[0];
    if (misplaced) throw new InvalidDocxError(`Move ${misplaced} into the body of the document. Signatures cannot be placed in a header, footer or note.`);
    if (text) stories.push(text);
  }
  const text = stories.join('\n\n');
  if (!text) throw new InvalidDocxError('This Word document contains no text.');
  const unknown = [...new Set(text.match(PLACEHOLDER) ?? [])].filter((item) => !KNOWN.has(item) && item.replace(CUSTOM_FIELD, '') !== '');
  if (unknown.length) throw new InvalidDocxError(`Unknown field${unknown.length === 1 ? '' : 's'} in the document: ${unknown.join(', ')}. Name your own fields like {{custom.project_name}}, with lowercase letters, numbers and underscores.`);
  return text;
}

export function setText(node: XmlElement, value: string): void {
  node.textContent = value;
  if (value !== value.trim()) node.setAttribute('xml:space', 'preserve');
}

function replaceInParagraph(paragraph: XmlElement, values: Record<string, string>): void {
  const nodes = textNodes(paragraph); const source = nodes.map((node) => node.textContent ?? '').join('');
  // Work backwards so earlier offsets stay valid. The value takes the formatting of the placeholder's first character.
  for (const match of [...source.matchAll(PLACEHOLDER)].reverse()) {
    const value = values[match[0]]; if (value === undefined) continue;
    const start = match.index; const end = start + match[0].length; let offset = 0; let placed = false;
    for (const node of nodes) {
      const text = node.textContent ?? ''; const from = Math.max(start - offset, 0); const to = Math.min(end - offset, text.length);
      if (from < to) {
        const lines = placed ? [''] : value.split('\n'); const next = node.nextSibling; let last = node; let line = text.slice(0, from) + lines[0]!;
        for (const more of lines.slice(1)) {
          setText(last, line); line = more; last = node.ownerDocument!.createElementNS(WORD, 'w:t');
          node.parentNode!.insertBefore(node.ownerDocument!.createElementNS(WORD, 'w:br'), next); node.parentNode!.insertBefore(last, next);
        }
        setText(last, line + text.slice(to)); placed = true;
      }
      offset += text.length;
      if (offset >= end) break;
    }
  }
}

export const SIGNATURE_SLOT_HOST = 'signature-slot.invalid';
const escapeXml = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const run = (text: string, size: number, extra = '') => `<w:r><w:rPr>${extra}<w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
const paragraph = (content: string, extra = '') => `<w:p><w:pPr><w:keepNext/><w:keepLines/>${extra}<w:spacing w:before="0" w:after="40" w:line="240" w:lineRule="auto"/><w:ind w:left="0" w:right="0" w:firstLine="0"/><w:jc w:val="left"/></w:pPr>${content}</w:p>`;
// A link survives PDF conversion as a rectangle, which marks where to stamp the signature later.
// Converters drop links over whitespace, so the text is underscores: white behind a signature, a visible rule for a date.
// Without a size and color, the mark takes the formatting of the line it sits on.
function slot(index: number, kind: 'signature' | 'date', width: number, size?: number, color?: string): string {
  const mark = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  return `${mark('begin')}<w:r><w:instrText xml:space="preserve"> HYPERLINK "https://${SIGNATURE_SLOT_HOST}/${index}/${kind}" </w:instrText></w:r>${mark('separate')}${size ? run('_'.repeat(width), size, `<w:color w:val="${color}"/><w:u w:val="none"/>`) : `<w:r><w:t>${'_'.repeat(width)}</w:t></w:r>`}${mark('end')}`;
}

type PlacedBlock = SignatureBlock & { index: number };

function signatureTable(blocks: PlacedBlock[]): string {
  const rule = '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="555555"/></w:pBdr>';
  const cell = (block: PlacedBlock | undefined) => `<w:tc><w:tcPr><w:tcW w:w="2500" w:type="pct"/></w:tcPr>${block ? [
    paragraph(run('Signed for and on behalf of', 16, '<w:color w:val="666666"/>')),
    paragraph(run(block.party, 21, '<w:b/>')),
    paragraph(slot(block.index, 'signature', 13, 56, 'FFFFFF'), rule),
    paragraph(run('Signature', 14, '<w:color w:val="666666"/>')),
    paragraph(run(`Name: ${block.name}`, 18)),
    paragraph(run(`Title: ${block.title}`, 18)),
    paragraph(run('Date: ', 18) + slot(block.index, 'date', 24, 18, '999999')),
    paragraph(''),
  ].join('') : '<w:p/>'}</w:tc>`;
  const rows: string[] = [];
  for (let index = 0; index < blocks.length; index += 2) rows.push(`<w:tr><w:trPr><w:cantSplit/></w:trPr>${cell(blocks[index])}${cell(blocks[index + 1])}</w:tr>`);
  return `<w:tbl xmlns:w="${WORD}"><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="280" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid>${rows.join('')}</w:tbl>`;
}

/** Swaps signature and date fields for marked lines, keeping the text and formatting around them. Returns the blocks that got a signature line. */
function placeSigningFields(story: XmlDocument, blocks: SignatureBlock[]): Set<number> {
  const signed = new Set<number>();
  for (const target of elements(story, 'p')) {
    // Links in text boxes do not survive conversion reliably, so only a plain line is left there.
    const linkable = !isFallback(target) && !closest(target, 'txbxContent');
    for (let match = SIGNING_FIELD.exec(textNodes(target).map((node) => node.textContent ?? '').join('')); match; match = SIGNING_FIELD.exec(textNodes(target).map((node) => node.textContent ?? '').join(''))) {
      const index = blocks.findIndex((block) => block.side === match![1]);
      if (index < 0 || !linkable) { replaceInParagraph(target, { [match[0]]: BLANK }); continue; }
      let offset = 0;
      const first = textNodes(target).find((node) => { offset += node.textContent!.length; return offset > match!.index; })!;
      const from = match.index - (offset - first.textContent!.length); const before = closest(first, 'r')!;
      replaceInParagraph(target, { [match[0]]: '' });
      // The run is split where the field was, and the marker goes in between.
      const after = before.cloneNode(true) as XmlElement; const position = elements(before, 't').indexOf(first); const copy = elements(after, 't')[position]!; const text = first.textContent!;
      while (first.nextSibling) before.removeChild(first.nextSibling);
      for (const node of Array.from(after.childNodes)) { if (node === copy) break; if ((node as XmlElement).localName !== 'rPr') after.removeChild(node); }
      setText(first, text.slice(0, from)); setText(copy, text.slice(from));
      const kind = match[2] === 'signature' ? 'signature' : 'date'; const parent = before.parentNode!; const next = before.nextSibling;
      const style = elements(before, 'rPr')[0]; const mark = new DOMParser().parseFromString(`<w:p xmlns:w="${WORD}">${slot(index, kind, BLANK.length)}</w:p>`, 'application/xml');
      for (const node of Array.from(mark.documentElement!.childNodes)) {
        const item = story.importNode(node, true); if (style) item.insertBefore(style.cloneNode(true), item.firstChild);
        parent.insertBefore(item, next);
      }
      parent.insertBefore(after, next);
      if (kind === 'signature') signed.add(index);
    }
  }
  return signed;
}

function placeSignatures(story: XmlDocument, blocks: PlacedBlock[]): void {
  const table = blocks.length ? story.importNode(new DOMParser().parseFromString(signatureTable(blocks), 'application/xml').documentElement!, true) : null;
  let placed = !table;
  for (const target of elements(story, 'p').filter((item) => !isFallback(item) && paragraphText(item).includes(SIGNATURES))) {
    replaceInParagraph(target, { [SIGNATURES]: '' });
    // Text boxes cannot hold the block reliably, so those fall through to the end of the document.
    if (placed || closest(target, 'txbxContent')) continue;
    // Keeping the emptied paragraph after the table is required when it is the last item in a cell.
    target.parentNode!.insertBefore(table!, target); placed = true;
  }
  if (placed) return;
  const body = elements(story, 'body')[0]; if (!body) throw new InvalidDocxError('This Word document has no body.');
  const section = Array.from(body.childNodes).filter((node) => (node as XmlElement).localName === 'sectPr').at(-1) ?? null;
  const spacer = () => story.createElementNS(WORD, 'w:p');
  for (const node of [spacer(), table!, spacer()]) body.insertBefore(node, section);
}

/** Fills only the fields that have a value, so the text matches what the parties read. */
export function fillValues(bytes: Uint8Array, values: Record<string, string>): Uint8Array {
  const parts = unpack(bytes);
  for (const name of storyNames(parts)) {
    const story = parse(parts[name]!);
    for (const item of elements(story, 'p')) replaceInParagraph(item, values);
    parts[name] = strToU8(new XMLSerializer().serializeToString(story));
  }
  return zipSync(parts, { level: 6 });
}

/** Fills placeholders and lays out the signature area. The input must have passed readDocx. */
export function fillDocx(bytes: Uint8Array, values: Record<string, string>, blocks: SignatureBlock[]): Uint8Array {
  const parts = unpack(bytes); const fields = { ...values };
  for (const side of ['sender', 'counterparty'] as const) {
    const block = blocks.find((item) => item.side === side);
    fields[`{{${side}.signatory_name}}`] = block?.name ?? BLANK; fields[`{{${side}.signatory_title}}`] = block?.title ?? BLANK;
    fields[`{{${side}.signatory_email}}`] = block?.email ?? BLANK;
  }
  for (const name of storyNames(parts)) {
    const story = parse(parts[name]!);
    for (const item of elements(story, 'p')) replaceInParagraph(item, fields);
    if (name === BODY) {
      // Signers without a line of their own in the document still get a full signature block.
      const signed = placeSigningFields(story, blocks);
      placeSignatures(story, blocks.map((block, index) => ({ ...block, index })).filter((block) => !signed.has(block.index)));
    }
    parts[name] = strToU8(new XMLSerializer().serializeToString(story));
  }
  return zipSync(parts, { level: 6 });
}
