import { createHash } from 'node:crypto';
import { MAX_WORD_DOCUMENT_BYTES, customFieldsIn, type Agreement, type AgreementDocument, type CreateTemplateSchema, type Template, type UploadWordDocument, type WordDocument } from '@bytecrunch/contracts-domain';
import type { z } from 'zod';
import { artifactStorage } from './artifact-storage.js';
import { readArtifactContent } from './artifacts.js';
import { convertDocxToPdf } from './document-converter.js';
import { BLANK, fillDocx, readDocx } from './docx.js';
import { orderedSignatories, prepareDocumentPdf } from './pdf.js';
import type { Repository } from './repository.js';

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
  return { sha256: await putDocument(repository, tenantId, bytes), fileName: upload.fileName.replace(/[\u0000-\u001f"\\/]/g, '-'), sizeBytes: bytes.length, text };
}

export async function readWordDocument(repository: Repository, tenantId: string, document: WordDocument): Promise<Uint8Array> {
  const stored = await repository.getDocument(tenantId, document.sha256);
  if (!stored) throw new Error('The Word document could not be found.');
  return artifactStorage().get({ ...stored, expectedSha256: document.sha256 });
}

export async function createTemplate(repository: Repository, tenantId: string, input: z.output<typeof CreateTemplateSchema>): Promise<Template> {
  const { document: upload, content, ...details } = input;
  if (!upload) return repository.createTemplate(tenantId, { ...details, content: content! });
  const { text, ...document } = await storeWordDocument(repository, tenantId, upload);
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
  const key = createHash('sha256').update(JSON.stringify([agreement.id, agreement.revision, agreement.title, document.sha256, values, blocks])).digest('hex');
  const existing = rendered.get(key);
  if (existing) { rendered.delete(key); rendered.set(key, existing); return existing; }
  const result = (async () => {
    const filled = fillDocx(await readWordDocument(repository, agreement.tenantId, document), values, blocks);
    const { settings } = await repository.getInstallation();
    return prepareDocumentPdf(await convertDocxToPdf(filled), agreement, blocks.map((block) => block.id), settings.productName);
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
  return renderDocumentPdf(repository, viewerSide === 'sender' ? { ...agreement, document: agreement.documentDraft ?? agreement.document, fields: agreement.fieldsDraft ?? agreement.fields } : agreement);
}
