import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { applyEdits, documentLayout, readRevisedDocx, withoutPrivateParts, type TextEdit } from './docx-redlines.js';
import { readDocx } from './docx.js';
import { diffLines } from './text-diff.js';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (text: string, style = '') => `<w:r>${style && `<w:rPr>${style}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (...runs: string[]) => `<w:p>${runs.join('')}</w:p>`;
function docx(body: string, extra: Record<string, string> = {}): Uint8Array {
  const parts = { '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>', 'word/document.xml': `<w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`, 'word/media/logo.png': 'logo-bytes', ...extra };
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, strToU8(value)])));
}
const xml = (bytes: Uint8Array, name = 'word/document.xml') => strFromU8(unzipSync(bytes)[name]!);
const splice = (text: string, edits: TextEdit[]) => [...edits].sort((a, b) => b.start - a.start).reduce((value, edit) => value.slice(0, edit.start) + edit.text + value.slice(edit.end), text);
const revisedText = (bytes: Uint8Array) => readRevisedDocx(bytes).map((story) => story.lines.map((line) => line.text).join('\n')).join('\n\n');
/** The edit that replaces `from`, which must appear once, with `to`. */
const change = (text: string, from: string, to: string): TextEdit => { const start = text.indexOf(from); expect(text.split(from)).toHaveLength(2); return { start, end: start + from.length, text: to }; };

const original = docx([
  p(run('Payment', '<w:b/>')),
  p(run('Payment is due within '), run('30', '<w:b/>'), run(' days of the invoice.')),
  p(run('Late payment bears interest.')),
  p(run('The term is one year.')),
].join(''));
const { text } = documentLayout(original);

describe('Word redlines', () => {
  it.each<[string, () => TextEdit[]]>([
    ['a word with its own formatting', () => [change(text, '30', '45')]],
    ['a passage across runs', () => [change(text, 'within 30 days', 'within two weeks')]],
    ['an insertion', () => [{ start: text.indexOf(' of the'), end: text.indexOf(' of the'), text: ' after receipt' }]],
    ['a new paragraph', () => [change(text, 'bears interest.', 'bears interest.\nPartial payment is allowed.')]],
    ['a removed paragraph', () => [change(text, '\nLate payment bears interest.', '')]],
    ['a paragraph split in two', () => [change(text, 'due within', 'due.\nPay within')]],
    ['two paragraphs joined', () => [change(text, 'interest.\nThe', 'interest. The')]],
    ['several changes at once', () => [change(text, '30', '45'), change(text, 'bears interest', 'bears no interest'), change(text, 'one year', 'two years')]],
    ['a split in a paragraph whose end is removed as well', () => [change(text, 'bears', 'bears\nno'), change(text, 'interest.\nThe term', 'interest. The term')]],
  ])('accepts, tracks and draws %s', (_name, make) => {
    const edits = make(); const expected = splice(text, edits);
    const accepted = applyEdits(original, edits, 'accept');
    expect(readDocx(accepted)).toBe(expected); expect(xml(accepted)).not.toMatch(/<w:(ins|del)\b/); expect(unzipSync(accepted)['word/media/logo.png']).toEqual(strToU8('logo-bytes'));

    const tracked = applyEdits(original, edits, 'track'); expect(xml(tracked)).toMatch(/<w:(ins|del)\b/); expect(revisedText(tracked)).toBe(expected);
    const drawn = xml(applyEdits(original, edits, 'show')); expect(drawn).not.toMatch(/<w:(ins|del)\b/); expect(drawn).toMatch(/<w:(strike|u)\b/);

    const { stories } = documentLayout(original); const found = diffLines(text, stories[0]!.lines, readRevisedDocx(tracked)[0]!.lines, []);
    expect(splice(text, found)).toBe(expected);
  });

  it('keeps the formatting of the words it replaces', () => {
    expect(xml(applyEdits(original, [change(text, '30', '45')], 'accept'))).toMatch(/<w:rPr><w:b\/><\/w:rPr><w:t[^>]*>45</);
  });

  it('names the author of a tracked change', () => {
    expect(xml(applyEdits(original, [{ ...change(text, '30', '45'), author: { name: 'Bea "B" & Co', date: '2026-12-30T10:00:00.000Z' } }], 'track'))).toContain('w:author="Bea &quot;B&quot; &amp; Co"');
  });

  it('does not merge table cells', () => {
    const cell = (value: string) => `<w:tc>${p(run(value))}</w:tc>`; const table = docx(`${p(run('Prices'))}<w:tbl><w:tr>${cell('Design')}${cell('$100')}</w:tr></w:tbl>${p(run('End'))}`);
    const layout = documentLayout(table).text; expect(readDocx(applyEdits(table, [change(layout, '$100', '$200')], 'accept'))).toBe(layout.replace('$100', '$200'));
    expect(() => applyEdits(table, [change(layout, 'Design\n$100', 'Both')], 'accept')).toThrow(/table cells/);
  });

  it('finds edits that were not tracked', () => {
    const edited = docx([p(run('Payment')), p(run('Payment is due within 90 days of the invoice.')), p(run('Late payment bears interest.')), p(run('The term is one year.'))].join(''));
    const { stories } = documentLayout(original);
    expect(diffLines(text, stories[0]!.lines, readRevisedDocx(edited)[0]!.lines, [])).toEqual([change(text, '30', '90')]);
  });

  it('removes author names and comments from the file it hands out', () => {
    const clean = unzipSync(withoutPrivateParts(docx(p(run('Terms')), { 'docProps/core.xml': '<a>Secret Author</a>', 'word/comments.xml': `<w:comments ${W}/>` })));
    expect(Object.keys(clean)).not.toContain('word/comments.xml'); expect(JSON.stringify(Object.values(clean).map((part) => strFromU8(part)))).not.toContain('Secret Author');
  });
});
