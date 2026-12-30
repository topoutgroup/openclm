import { createHash } from 'node:crypto';
import { MAX_WORD_DOCUMENT_BYTES, customFieldsIn, type Agreement, type AgreementDocument, type CreateTemplateSchema, type Suggestion, type Template, type UploadWordDocument, type WordDocument } from '@bytecrunch/contracts-domain';
import type { z } from 'zod';
import { artifactStorage } from './artifact-storage.js';
import { agreementBrand, readArtifactContent } from './artifacts.js';
import { convertDocxToPdf } from './document-converter.js';
import { applyEdits, documentLayout } from './docx-redlines.js';
import { BLANK, fillDocx, fillValues, readDocx } from './docx.js';
import { orderedSignatories, prepareDocumentPdf } from './pdf.js';
import { hashAgreementContent, type Repository } from './repository.js';

export const DOCX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const FIELD_LABELS: Record<string, string> = {
  '{{sender.legal_name}}': '[Sender legal name]', '{{sender.business_address}}': '[Sender business address]',
  '{{counterparty.legal_name}}': '[Counterparty legal name]', '{{counterparty.business_address}}': '[Counterparty business address]',
};

async function putDocument(repository: Repository, tenantId: string, bytes: Uint8Array): Promise<string> {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const stored = await artifactStorage().put(`${tenantId}/documents/${sha256}.docx`, bytes, sha256);
  await repository.saveDocument(tenantId, { sha256, ...stored });
  return sha256;
}

export async function storeWordDocument(repository: Repository, tenantId: string, upload: UploadWordDocument): Promise<AgreementDocument> {
  const bytes = new Uint8Array(Buffer.from(upload.contentBase64, 'base64'));
  if (bytes.length > MAX_WORD_DOCUMENT_BYTES) throw new Error('Word documents may be up to 15 MB.');
  const text = readDocx(bytes);
  return { sha256: await putDocument(repository, tenantId, bytes), fileName: upload.fileName.replace(/[\u0000-\u001f"\\/]/g, '-'), sizeBytes: bytes.length, text, values: {} };
}

/** Swaps the agreement's file for a changed version of it. */
export async function replaceWordDocument(repository: Repository, agreement: Agreement, bytes: Uint8Array, text: string): Promise<void> {
  if (bytes.length > MAX_WORD_DOCUMENT_BYTES) throw new Error('Word documents may be up to 15 MB.');
  agreement.document = { ...agreement.document!, sha256: await putDocument(repository, agreement.tenantId, bytes), sizeBytes: bytes.length, text };
}

export async function readWordDocument(repository: Repository, tenantId: string, document: WordDocument): Promise<Uint8Array> {
  const stored = await repository.getDocument(tenantId, document.sha256);
  if (!stored) throw new Error('The Word document could not be found.');
  return artifactStorage().get({ ...stored, expectedSha256: document.sha256 });
}

export async function createTemplate(repository: Repository, tenantId: string, input: z.output<typeof CreateTemplateSchema>): Promise<Template> {
  const { document: upload, content, ...details } = input;
  if (!upload) return repository.createTemplate(tenantId, { ...details, content: content! });
  const { text, values: _, ...document } = await storeWordDocument(repository, tenantId, upload);
  return repository.createTemplate(tenantId, { ...details, content: text, document });
}

export async function copyTemplate(repository: Repository, sourceTenantId: string, source: Template, tenantId: string): Promise<Template> {
  if (source.document) await putDocument(repository, tenantId, await readWordDocument(repository, sourceTenantId, source.document));
  return repository.createTemplate(tenantId, { key: source.key, name: source.name, description: source.description, content: source.content, document: source.document });
}

/** Values for every field that is known now. Unknown party details are left out; an empty custom field is a blank line. */
export function documentVariables(agreement: Agreement): Record<string, string> {
  const sender = agreement.parties.find((party) => party.role === 'sender')?.entity; const counterparty = agreement.parties.find((party) => party.role === 'counterparty')?.entity;
  const values: Record<string, string> = {};
  if (sender?.legalName) values['{{sender.legal_name}}'] = values['{{party_one}}'] = sender.legalName;
  if (sender?.businessAddress) values['{{sender.business_address}}'] = sender.businessAddress;
  if (counterparty?.legalName) values['{{counterparty.legal_name}}'] = values['{{party_two}}'] = counterparty.legalName;
  if (counterparty?.businessAddress && counterparty.verificationStatus === 'confirmed') values['{{counterparty.business_address}}'] = counterparty.businessAddress;
  for (const key of Object.keys(values)) values[key] = values[key]!.replace(/\s+/g, ' ');
  for (const { key } of customFieldsIn(agreement.document?.text ?? agreement.content)) values[`{{custom.${key}}}`] = agreement.fields[key]?.trim().replace(/\r\n?/g, '\n') || BLANK;
  // A value is only ever text: it cannot add a field, such as a second signature line.
  for (const key of Object.keys(values)) values[key] = values[key]!.replace(/[\u0000-\u0009\u000b-\u001f]+/g, ' ').replace(/\{(?=\{)|\}(?=\})/g, '');
  return values;
}

export function fillText(text: string, values: Record<string, string>): string { return text.replace(/\{\{[a-z0-9_.]+\}\}/gi, (field) => values[field] ?? field); }

type Range = { start: number; end: number };

/** Where each field is in the file's text, and where its value is in the text the parties read. */
export function documentFields(document: AgreementDocument): Array<{ name: string; value: string; raw: Range; filled: Range }> {
  let shift = 0;
  return [...document.text.matchAll(/\{\{[a-z0-9_.]+\}\}/gi)].flatMap((match) => {
    const [name] = match; const value = document.values[name]; if (value === undefined) return [];
    const start = match.index + shift; shift += value.length - name.length;
    return [{ name, value, raw: { start: match.index, end: match.index + name.length }, filled: { start, end: start + value.length } }];
  });
}

/** Fills the fields again after a value changed. Suggestions keep their place in the text. */
export function fillDocument(agreement: Agreement): boolean {
  const document = agreement.document!; const all = documentVariables(agreement); const content = fillText(document.text, all);
  const values = Object.fromEntries(Object.entries(all).filter(([field]) => document.text.includes(field)));
  const contentSha256 = hashAgreementContent({ content, document }); const changed = contentSha256 !== agreement.contentSha256;
  if (content !== agreement.content && fillText(document.text, document.values) === agreement.content) {
    const before = documentFields(document); const after = documentFields({ ...document, values });
    const move = (position: number, end: boolean) => {
      const field = before.findIndex(({ filled }) => end ? filled.start < position && position <= filled.end : filled.start <= position && position < filled.end);
      if (field >= 0) return end ? after[field]!.filled.end : after[field]!.filled.start;
      const last = before.filter(({ filled }) => filled.end <= position).length - 1; return last < 0 ? position : position - before[last]!.filled.end + after[last]!.filled.end;
    };
    if (before.length === after.length) for (const { anchor, ...suggestion } of agreement.suggestions) {
      if (!anchor || anchor.revision !== agreement.revision || !['open', 'countered'].includes(suggestion.status)) continue;
      const empty = anchor.start === anchor.end; anchor.start = move(anchor.start, empty); anchor.end = empty ? anchor.start : move(anchor.end, true);
      agreement.suggestions.find((item) => item.id === suggestion.id)!.originalText = content.slice(anchor.start, anchor.end);
    }
  }
  document.values = values; agreement.content = content; agreement.contentSha256 = contentSha256;
  return changed;
}

/** Open suggestions that have a place in the current text, in reading order. */
export function currentRedlines(agreement: Agreement): Suggestion[] {
  return agreement.suggestions.filter((item) => item.status === 'open' && item.anchor?.revision === agreement.revision).sort((a, b) => a.anchor!.start - b.anchor!.start || a.anchor!.end - b.anchor!.end);
}

/** Matches a text to the same text with some whitespace left out, which is how a document's edges are read. */
export function alignText(long: string, short: string): { toShort: (position: number) => number; toLong: (position: number) => number } | undefined {
  const shorts = new Uint32Array(long.length + 1); const longs = new Uint32Array(short.length + 1); let at = 0;
  for (let index = 0; index < long.length; index++) {
    shorts[index] = at;
    if (at < short.length && long[index] === short[at]) { longs[at] = index; at++; longs[at] = index + 1; }
    else if (long[index]!.trim()) return undefined;
  }
  shorts[long.length] = at;
  return at === short.length ? { toShort: (position) => shorts[position]!, toLong: (position) => longs[position]! } : undefined;
}

// Conversion takes a second or more, and the same revision is read by several people.
const rendered = new Map<string, Promise<Uint8Array>>();
const MAX_RENDERED = 40;

/** Renders an agreement's Word document as the PDF that would be signed. */
export function renderDocumentPdf(repository: Repository, agreement: Agreement): Promise<Uint8Array> {
  const { document } = agreement;
  if (!document) throw new Error('This agreement has no Word document.');
  const values = { ...FIELD_LABELS, '{{party_one}}': FIELD_LABELS['{{sender.legal_name}}']!, '{{party_two}}': FIELD_LABELS['{{counterparty.legal_name}}']!, ...documentVariables(agreement) };
  const blocks = orderedSignatories(agreement).map((participant) => ({
    id: participant.id, name: participant.name, email: participant.email, title: participant.title ?? participant.capacity?.replaceAll('_', ' ') ?? 'Authorized signatory',
    party: agreement.parties.find((party) => party.id === participant.partyId)?.entity.legalName ?? '[Legal entity pending]',
    side: agreement.parties.find((party) => party.id === participant.partyId)?.role === 'sender' ? 'sender' as const : 'counterparty' as const,
  }));
  const redlines = currentRedlines(agreement).map((item) => ({ start: item.anchor!.start, end: item.anchor!.end, text: item.replacementText }));
  const key = createHash('sha256').update(JSON.stringify([agreement.id, agreement.revision, agreement.title, document.sha256, values, blocks, redlines])).digest('hex');
  const existing = rendered.get(key);
  if (existing) { rendered.delete(key); rendered.set(key, existing); return existing; }
  const result = (async () => {
    let source = await readWordDocument(repository, agreement.tenantId, document);
    if (redlines.length) {
      // Drawn as colored text, because a converter decides for itself how to show tracked changes.
      source = fillValues(source, documentVariables(agreement)); const position = alignText(agreement.content, documentLayout(source).text);
      if (position) source = applyEdits(source, redlines.map((edit) => ({ ...edit, start: position.toShort(edit.start), end: position.toShort(edit.end) })), 'show');
    }
    const filled = fillDocx(source, values, blocks);
    return prepareDocumentPdf(await convertDocxToPdf(filled), agreement, blocks.map((block) => block.id), await agreementBrand(repository, agreement));
  })();
  rendered.set(key, result); result.catch(() => rendered.delete(key));
  if (rendered.size > MAX_RENDERED) rendered.delete(rendered.keys().next().value!);
  return result;
}

/** The current PDF of a Word agreement: the sealed or frozen file once it exists, otherwise a preview. */
export async function agreementPdf(repository: Repository, agreement: Agreement, viewerSide: 'sender' | 'counterparty'): Promise<Uint8Array> {
  if (!agreement.document) throw new Error('This agreement has no Word document.');
  if (agreement.signingEnvelope && agreement.signingEnvelope.status !== 'invalidated' && !['draft', 'in_review'].includes(agreement.status)) {
    const artifacts = await repository.listAgreementArtifacts(agreement.tenantId, agreement.id);
    const frozen = artifacts.find((item) => agreement.status === 'executed' && item.kind === 'executed_pdf' && item.revision === agreement.revision) ?? artifacts.find((item) => item.id === agreement.signingEnvelope!.signingArtifactId);
    if (frozen) return readArtifactContent(frozen);
  }
  if (viewerSide === 'counterparty' || (!agreement.documentDraft && !agreement.fieldsDraft)) return renderDocumentPdf(repository, agreement);
  const draft = structuredClone(agreement); draft.document = draft.documentDraft ?? draft.document; draft.fields = draft.fieldsDraft ?? draft.fields; fillDocument(draft);
  return renderDocumentPdf(repository, draft);
}
