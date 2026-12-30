import { randomUUID } from 'node:crypto';
import type { Agreement, Suggestion, UploadWordDocument } from '@bytecrunch/contracts-domain';
import { MAX_WORD_DOCUMENT_BYTES } from '@bytecrunch/contracts-domain';
import { applyEdits, documentLayout, readRevisedDocx, withoutPrivateParts, type LayoutStory, type RevisedStory, type TextEdit } from './docx-redlines.js';
import { InvalidDocxError, fillValues, readDocx } from './docx.js';
import { alignText, documentFields, documentVariables, fillDocument, fillText, readWordDocument, replaceWordDocument, currentRedlines } from './documents.js';
import { ContractChangedError, type Repository } from './repository.js';
import { diffLines } from './text-diff.js';

type Range = { start: number; end: number };
const PLACEHOLDER = /\{\{[a-z0-9_.]+\}\}/gi;

/** An insertion counts as touching what it sits next to. */
export function rangesOverlap(first: Range, second: Range): boolean {
  if (first.start === first.end) return first.start >= second.start && first.start <= second.end;
  if (second.start === second.end) return second.start >= first.start && second.start <= first.end;
  return first.start < second.end && first.end > second.start;
}

const splice = (text: string, edits: Array<Range & { text: string }>): string => [...edits].sort((a, b) => b.start - a.start || b.end - a.end).reduce((value, edit) => value.slice(0, edit.start) + edit.text + value.slice(edit.end), text);
const asEdit = (suggestion: Suggestion): TextEdit => ({ start: suggestion.anchor!.start, end: suggestion.anchor!.end, text: suggestion.replacementText });

function prepare(agreement: Agreement): void {
  if (agreement.documentDraft) throw new Error('Send or discard your direct changes to the document before you suggest changes.');
  const document = agreement.document!; if (fillText(document.text, document.values) === agreement.content) return;
  // Agreements from before redlining do not have the values of their fields stored.
  const values = documentVariables(agreement); if (fillText(document.text, values) !== agreement.content) throw new Error('The text of this agreement does not match its Word document.');
  document.values = Object.fromEntries(Object.entries(values).filter(([field]) => document.text.includes(field)));
}

function cleanReplacement(agreement: Agreement, text: string): string {
  const clean = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
  const added = (clean.match(PLACEHOLDER) ?? []).find((field) => !agreement.content.includes(field));
  if (added) throw new Error(`${added} is not a field in this agreement. A suggested change cannot add one.`);
  return clean;
}

/** The words that a suggestion replaces. A field's value is replaced as a whole, because the file holds only the field. */
export function wordPassage(agreement: Agreement, range: Range, replacementText: string): Range & { originalText: string; replacementText: string } {
  prepare(agreement);
  let { start, end } = range;
  for (const { filled } of documentFields(agreement.document!)) if (start < filled.end && end > filled.start) { start = Math.min(start, filled.start); end = Math.max(end, filled.end); }
  const { content } = agreement;
  return { start, end, originalText: content.slice(start, end), replacementText: cleanReplacement(agreement, content.slice(start, range.start) + replacementText + content.slice(range.end, end)) };
}

type Change = Range & { text: string; parents: Suggestion[]; /** The stored suggestion that makes this change. */ existing?: Suggestion };
const tokens = (text: string) => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];

/** Leaves the words at the edges out that stay the same. */
function trimChange(content: string, change: Change): Change {
  const before = tokens(content.slice(change.start, change.end)); const after = tokens(change.text); let { start, end } = change;
  while (before.length && before[0] === after[0]) { start += before.shift()!.length; after.shift(); }
  while (before.length && before.at(-1) === after.at(-1)) { end -= before.pop()!.length; after.pop(); }
  return { ...change, start, end, text: after.join('') };
}

/** Nearby edits are found as one. This takes a colleague's edit out of it and returns what is left on both sides, or undefined if they cannot be told apart. */
function splitAround(content: string, change: Change, item: Suggestion): Change[] | undefined {
  const { start, end } = item.anchor!; if (start < change.start || end > change.end) return undefined;
  const before = content.slice(change.start, start); const after = content.slice(end, change.end); const added = item.replacementText;
  const places = Array.from({ length: change.text.length + 1 }, (_, at) => at).filter((at) => change.text.startsWith(added, at));
  const at = places.find((place) => change.text.slice(0, place) === before) ?? places.find((place) => change.text.slice(place + added.length) === after) ?? (added.trim() ? places[0] : undefined);
  if (at === undefined) return undefined;
  const rest = [{ start: change.start, end: start, text: change.text.slice(0, at), parents: [] as Suggestion[] }, { start: end, end: change.end, text: change.text.slice(at + added.length), parents: [] as Suggestion[] }].map((part) => trimChange(content, part)).filter((part) => part.start !== part.end || part.text);
  for (const parent of change.parents.filter((parent) => !item.inResponseToSuggestionIds.includes(parent.id))) {
    const part = rest.find((other) => parent.anchor!.start >= other.start && parent.anchor!.end <= other.end); if (!part) return undefined; part.parents.push(parent);
  }
  return rest.some((part) => rangesOverlap(part, item.anchor!)) ? undefined : rest;
}

/** A colleague may have added redlines after this copy was downloaded, and only authors change their own. So those stay, unless this copy changes the same words. */
function keepColleaguesRedlines(content: string, changes: Change[], colleagues: Suggestion[]): Change[] {
  let result = changes;
  for (const item of colleagues) {
    const own: Change = { start: item.anchor!.start, end: item.anchor!.end, text: item.replacementText, parents: [], existing: item }; const touching = result.filter((change) => rangesOverlap(change, own));
    const start = Math.min(own.start, ...touching.map((change) => change.start)); const end = Math.max(own.end, ...touching.map((change) => change.end));
    const outcome = (items: Change[]) => splice(content.slice(start, end), items.map((change) => ({ start: change.start - start, end: change.end - start, text: change.text })));
    const rest = touching.length === 0 || outcome(touching) === outcome([own]) ? [] : touching.length === 1 && !touching[0]!.existing ? splitAround(content, touching[0]!, item) : undefined;
    if (!rest) throw new ContractChangedError(`A colleague already suggested a change to “${(item.originalText || item.replacementText).trim().slice(0, 80)}”. Nothing was saved. Open the document again to see it, and leave those words as they are.`);
    result = [...result.filter((change) => !touching.includes(change)), ...rest, own];
  }
  return result.sort((a, b) => a.start - b.start || a.end - b.end);
}

const newSuggestion = (agreement: Agreement, authorSubjectId: string, range: Range, originalText: string, replacementText: string): Suggestion => ({
  id: `sug_${randomUUID()}`, agreementId: agreement.id, authorSubjectId, originalText, replacementText, comment: '',
  anchor: { ...range, revision: agreement.revision, prefix: agreement.content.slice(Math.max(0, range.start - 40), range.start), suffix: agreement.content.slice(range.end, range.end + 40) },
  messages: [], mentions: [], reviewRound: agreement.reviewRound, inResponseToSuggestionIds: [], counteredBySuggestionId: null, status: 'open', createdAt: new Date().toISOString(), resolvedAt: null,
});

/** Applies edits to the filled document and makes sure that it reads as expected afterwards. */
function applyToFilled(filled: Uint8Array, content: string, edits: TextEdit[]): { bytes: Uint8Array; expected: string } {
  const before = alignText(content, documentLayout(filled).text); if (!before) throw new InvalidDocxError('The text of this agreement does not match its Word document.');
  const bytes = applyEdits(filled, edits.map((edit) => ({ ...edit, start: before.toShort(edit.start), end: before.toShort(edit.end) })), 'accept'); const expected = splice(content, edits);
  if (!alignText(expected, documentLayout(bytes).text)) throw new InvalidDocxError('This change cannot be made in the Word document. Suggest a separate change for each paragraph.');
  return { bytes, expected };
}

async function filledDocument(repository: Repository, agreement: Agreement): Promise<Uint8Array> { return fillValues(await readWordDocument(repository, agreement.tenantId, agreement.document!), documentVariables(agreement)); }

/** Refuses a suggestion that could not be accepted later. */
export async function assertWordSuggestion(repository: Repository, agreement: Agreement, suggestion: Suggestion): Promise<void> {
  prepare(agreement); suggestion.replacementText = cleanReplacement(agreement, suggestion.replacementText);
  applyToFilled(await filledDocument(repository, agreement), agreement.content, [asEdit(suggestion)]);
}

function authorName(agreement: Agreement, suggestion: Suggestion): string {
  const side = agreement.reviewHistory.find((turn) => turn.round === suggestion.reviewRound)?.assignedTo; const participant = agreement.participants.find((item) => (item.personId ?? item.id) === suggestion.authorSubjectId || item.id === suggestion.authorSubjectId);
  const party = agreement.parties.find((item) => participant ? item.id === participant.partyId : item.role === side)?.entity.legalName;
  return [participant?.name, party].filter(Boolean).join(', ') || 'Reviewer';
}

/** The agreement as a Word file, with every open suggestion as a Word tracked change. */
export async function redlinedDocument(repository: Repository, agreement: Agreement): Promise<{ bytes: Uint8Array; fileName: string }> {
  if (!agreement.document) throw new Error('This agreement does not use a Word document.');
  prepare(agreement);
  const filled = withoutPrivateParts(await filledDocument(repository, agreement)); const position = alignText(agreement.content, documentLayout(filled).text)!;
  const edits = currentRedlines(agreement).map((item) => ({ ...asEdit(item), start: position.toShort(item.anchor!.start), end: position.toShort(item.anchor!.end), author: { name: authorName(agreement, item), date: item.createdAt } }));
  return { bytes: applyEdits(filled, edits, 'track'), fileName: agreement.document.fileName.replace(/\.docx$/i, ' - redline.docx') };
}

/** Word renumbers headers and footers when it saves, so these are found by their text first. A part that is missing counts as unchanged. */
function matchStories(text: string, stories: LayoutStory[], revised: RevisedStory[]): Array<{ story: LayoutStory; revised: RevisedStory }> {
  const plain = (story: RevisedStory) => story.lines.map((line) => line.text).join('\n'); const left = new Set(revised); const result: Array<{ story: LayoutStory; revised: RevisedStory }> = [];
  const open = stories.filter((story) => { const match = [...left].find((item) => plain(item) === text.slice(story.start, story.end)); if (match) left.delete(match); return !match; });
  for (const story of open) { const match = [...left].find((item) => item.name === story.name); if (match) result.push({ story, revised: match }); }
  return result;
}

/** Replaces one side's unsent suggestions with the differences between the agreement and an edited copy of it. Only wording is compared. */
export async function suggestFromDocument(repository: Repository, agreement: Agreement, upload: UploadWordDocument, authorId: string): Promise<void> {
  if (!agreement.document) throw new Error('This agreement does not use a Word document.');
  prepare(agreement);
  const bytes = new Uint8Array(Buffer.from(upload.contentBase64, 'base64')); if (bytes.length > MAX_WORD_DOCUMENT_BYTES) throw new Error('Word documents may be up to 15 MB.');
  const revised = readRevisedDocx(bytes); const { content } = agreement;
  const previous = currentRedlines(agreement).filter((item) => item.reviewRound === agreement.reviewRound); const kept = agreement.suggestions.filter((item) => !previous.includes(item)).map((item) => ({ ...item }));
  for (const parent of kept) if (parent.status === 'countered' && previous.some((item) => item.id === parent.counteredBySuggestionId)) { parent.status = 'open'; parent.resolvedAt = null; parent.counteredBySuggestionId = null; }

  // The other side's open suggestions are part of the copy that was edited.
  const incoming = currentRedlines({ ...agreement, suggestions: kept }); const filled = await filledDocument(repository, agreement);
  const { bytes: projected, expected } = applyToFilled(filled, content, incoming.map(asEdit)); const layout = documentLayout(projected); const position = alignText(expected, layout.text)!;
  if (!revised.some((story) => story.name === 'word/document.xml')) throw new Error('This Word document contains no text.');
  let shift = 0;
  const ranges = incoming.map((item) => { const start = item.anchor!.start + shift; shift += item.replacementText.length - item.originalText.length; return { item, start, end: start + item.replacementText.length, growth: item.replacementText.length - item.originalText.length }; });
  const fields = documentFields(agreement.document).filter(({ filled: field }) => !incoming.some((item) => item.anchor!.start < field.end && item.anchor!.end > field.start)).map(({ filled: field }) => {
    const before = ranges.filter(({ item }) => item.anchor!.end <= field.start).reduce((sum, range) => sum + range.growth, 0); return { start: field.start + before, end: field.end + before };
  });
  const placed = fields.map((field) => ({ start: position.toShort(field.start), end: position.toShort(field.end) }));

  type Group = Range & { edits: Array<Range & { text: string }>; parents: Set<(typeof ranges)[number]> };
  let groups: Group[] = matchStories(layout.text, layout.stories, revised).flatMap(({ story, revised: other }) => diffLines(layout.text, story.lines, other.lines, placed)).map((edit) => {
    const placedEdit = { start: position.toLong(edit.start), end: position.toLong(edit.end), text: edit.text }; return { start: placedEdit.start, end: placedEdit.end, edits: [placedEdit], parents: new Set() };
  });
  // A field's value, and a change that is being answered, are each replaced as a whole.
  for (let settled = false; !settled;) {
    settled = true;
    for (const group of groups) {
      const include = (range: Range) => { if (range.start < group.start || range.end > group.end) { group.start = Math.min(group.start, range.start); group.end = Math.max(group.end, range.end); settled = false; } };
      for (const field of fields) if (group.start === group.end ? group.start > field.start && group.start < field.end : group.start < field.end && group.end > field.start) include(field);
      for (const range of ranges) if (rangesOverlap(group, range)) { group.parents.add(range); include(range); }
    }
    const merged: Group[] = [];
    for (const group of groups.sort((a, b) => a.start - b.start || a.end - b.end)) {
      const last = merged.at(-1); if (!last || !rangesOverlap(last, group)) { merged.push(group); continue; }
      last.end = Math.max(last.end, group.end); last.edits.push(...group.edits); for (const parent of group.parents) last.parents.add(parent); settled = false;
    }
    groups = merged;
  }

  const changes: Change[] = [];
  for (const group of groups) {
    const before = ranges.filter((range) => !group.parents.has(range) && range.end <= group.start).reduce((sum, range) => sum + range.growth, 0); const inside = [...group.parents].reduce((sum, range) => sum + range.growth, 0);
    const range = { start: group.start - before, end: group.end - before - inside };
    const text = cleanReplacement(agreement, splice(expected.slice(group.start, group.end), group.edits.map((edit) => ({ start: edit.start - group.start, end: edit.end - group.start, text: edit.text }))));
    // Taking the other side's change out again is a decision, which is made by keeping the original.
    if (text !== content.slice(range.start, range.end)) changes.push({ ...range, text, parents: [...group.parents].map((parent) => parent.item) });
  }

  const created: Suggestion[] = []; const mine = previous.filter((item) => item.authorSubjectId === authorId);
  for (const { existing, parents: answered, text, ...range } of keepColleaguesRedlines(content, changes, previous.filter((item) => !mine.includes(item)))) {
    const parents = existing ? kept.filter((item) => existing.inResponseToSuggestionIds.includes(item.id)) : answered; const suggestion = existing ?? newSuggestion(agreement, authorId, range, content.slice(range.start, range.end), text);
    if (!existing) {
      suggestion.inResponseToSuggestionIds = parents.map((parent) => parent.id);
      const available = mine.filter((item) => !created.some((other) => other.id === item.id));
      const edited = available.find((item) => item.anchor!.start === range.start && item.anchor!.end === range.end && item.replacementText === text) ?? available.find((item) => rangesOverlap(item.anchor!, range));
      if (edited) Object.assign(suggestion, { id: edited.id, comment: edited.comment, messages: edited.messages, mentions: edited.mentions, createdAt: edited.createdAt });
    }
    for (const parent of parents) { parent.status = 'countered'; parent.resolvedAt = new Date().toISOString(); parent.counteredBySuggestionId = suggestion.id; }
    created.push(suggestion);
  }
  applyToFilled(filled, content, created.map(asEdit));
  agreement.suggestions = [...kept, ...created]; agreement.updatedAt = new Date().toISOString();
}

/** Puts fields back where the new wording still has their value, so a later change to a field reaches this passage too. */
function withFields(agreement: Agreement, range: Range, text: string): string {
  let result = ''; let cursor = 0;
  for (const field of documentFields(agreement.document!).filter(({ filled }) => filled.start >= range.start && filled.end <= range.end && filled.end > filled.start)) {
    const at = text.indexOf(field.value, cursor); const end = at + field.value.length; const letter = (value: string | undefined) => /[\p{L}\p{N}_]/u.test(value ?? '');
    if (at < 0 || (letter(text[at - 1]) && letter(field.value[0])) || (letter(text[end]) && letter(field.value.at(-1)))) continue;
    result += text.slice(cursor, at) + field.name; cursor = end;
  }
  return result + text.slice(cursor);
}

/** Writes an accepted suggestion into the Word file and moves the other open suggestions along. */
export async function acceptWordSuggestion(repository: Repository, agreement: Agreement, suggestion: Suggestion): Promise<void> {
  prepare(agreement);
  const document = agreement.document!; const { anchor } = suggestion;
  if (!anchor || anchor.revision !== agreement.revision || agreement.content.slice(anchor.start, anchor.end) !== suggestion.originalText) throw new Error('The original text changed before this suggestion was accepted.');
  const fields = documentFields(document);
  const toFile = (at: number) => { const before = fields.filter(({ filled }) => filled.end <= at && filled.start < at).at(-1); return before ? before.raw.end + at - before.filled.end : at; };
  const edit = { start: toFile(anchor.start), end: toFile(anchor.end), text: withFields(agreement, anchor, suggestion.replacementText) };
  const bytes = applyEdits(await readWordDocument(repository, agreement.tenantId, document), [edit], 'accept'); const text = readDocx(bytes);
  if (!alignText(splice(document.text, [edit]), text)) throw new InvalidDocxError('This change could not be made in the Word document.');
  const others = agreement.suggestions.filter((item) => item !== suggestion && ['open', 'countered'].includes(item.status) && item.anchor?.revision === agreement.revision);
  const expected = splice(agreement.content, [asEdit(suggestion)]); const growth = suggestion.replacementText.length - suggestion.originalText.length;
  await replaceWordDocument(repository, agreement, bytes, text); agreement.revision += 1; fillDocument(agreement);
  const position = alignText(expected, agreement.content);
  for (const item of others) {
    const own = item.anchor!; const move = own.start >= anchor.end ? growth : 0;
    // A change that was answered covers the same words as its answer, so it has no place of its own any more.
    if (!position || rangesOverlap(own, anchor)) continue;
    own.start = position.toShort(own.start + move); own.end = position.toShort(own.end + move); own.revision = agreement.revision;
  }
}
