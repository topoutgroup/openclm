import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import type { Agreement, ContractRef, ExternalContract } from '@bytecrunch/contracts-domain';
import { agreementBrand, publicArtifact, readArtifactContent } from './artifacts.js';
import type { AuthUser } from './auth.js';
import { readableAgreement, readableExternalContract } from './contract-access.js';
import { agreementPdf, readWordDocument } from './documents.js';
import { readExternalContractFile } from './external-contracts.js';
import { renderAgreementPdf } from './pdf.js';
import type { Repository } from './repository.js';

type Reader = Pick<AuthUser, 'id' | 'tenantId'>;
/** Returns the agreement as this company may see it, without the other party's unsent review work. */
export type PrepareAgreement = (agreement: Agreement) => Agreement;
// The ZIP format used here cannot hold more than 4 GB.
const MAX_BYTES = 3.5 * 1024 ** 3;
const COLUMNS = ['Type', 'Title', 'Counterparty', 'Status', 'Signed on', 'Expires on', 'Renews on', 'Signed with', 'Reference', 'Link', 'Created', 'Last updated', 'ID', 'Folder', 'Problems'] as const;
type Row = Partial<Record<typeof COLUMNS[number], string | null>>;

/** Quotes a value, and keeps a spreadsheet from running text that looks like a formula. */
export function csvCell(value: string | null | undefined): string {
  const text = value ?? '';
  return `"${(/^[\s]*[=+\-@]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
}

const cleanName = (value: string) => value.normalize('NFC').replace(/[\u0000-\u001f\u007f\\/:*?"<>|\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ');
const folderName = (value: string) => Array.from(cleanName(value)).slice(0, 80).join('').replace(/^[\s.]+|[\s.]+$/g, '') || 'Contract';
/** Two files with the same name would replace each other when unpacked, also where capitals do not count. */
function uniqueName(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf('.'); const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let candidate = name;
  for (let count = 2; taken.has(candidate.toLowerCase()); count++) candidate = `${stem} (${count})${extension}`;
  taken.add(candidate.toLowerCase()); return candidate;
}
const json = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);

type Files = AsyncGenerator<{ path: string; bytes: Uint8Array }>;

async function* agreementFiles(repository: Repository, agreement: Agreement, problems: string[]): Files {
  const attempt = async (label: string, read: () => Promise<Uint8Array>) => {
    try { return await read(); } catch (error) { console.error('Could not add a file to an export.', error); problems.push(`${label} could not be added`); return undefined; }
  };
  const artifacts = await repository.listAgreementArtifacts(agreement.tenantId, agreement.id);
  const isCurrent = (item: typeof artifacts[number]) => item.revision === agreement.revision && item.contentSha256 === agreement.contentSha256;
  const main = agreement.status === 'executed' ? artifacts.filter((item) => isCurrent(item) && ['executed_pdf', 'completion_certificate'].includes(item.kind)) : [];
  const taken = new Set<string>();
  if (!main.some((item) => item.kind === 'executed_pdf')) {
    if (agreement.status === 'executed') problems.push('The signed PDF has not been made yet');
    const bytes = await attempt('The PDF', async () => agreement.document ? agreementPdf(repository, agreement, 'sender') : renderAgreementPdf(agreement, false, await agreementBrand(repository, agreement)));
    if (bytes) yield { path: uniqueName(`${folderName(agreement.title)} - not the signed copy.pdf`, taken), bytes };
  }
  const document = agreement.documentDraft ?? agreement.document;
  if (document) {
    const bytes = await attempt('The Word document', () => readWordDocument(repository, agreement.tenantId, document));
    if (bytes) yield { path: uniqueName(cleanName(document.fileName), taken), bytes };
  }
  for (const artifact of artifacts) {
    const bytes = await attempt(artifact.fileName, () => readArtifactContent(artifact));
    if (bytes) yield { path: uniqueName(main.includes(artifact) ? cleanName(artifact.fileName) : `evidence/${cleanName(artifact.fileName)}`, taken), bytes };
  }
  const { ownerAccountId: _owner, access: _access, approvals: _approvals, ...record } = agreement as Agreement & Record<'ownerAccountId' | 'access' | 'approvals', unknown>;
  yield { path: 'internal/agreement.json', bytes: json(record) };
  yield { path: 'internal/audit-trail.json', bytes: json({ events: await repository.listAgreementAuditEvents(agreement.tenantId, agreement.id), signatureEvidence: await repository.listSignatureEvidence(agreement.tenantId, agreement.id), files: artifacts.map(publicArtifact) }) };
}

async function* externalFiles(repository: Repository, contract: ExternalContract, problems: string[]): Files {
  if (contract.file) {
    const bytes = await readExternalContractFile(repository, contract).catch((error: unknown) => { console.error('Could not add a file to an export.', error); return undefined; });
    if (bytes) yield { path: cleanName(contract.file.fileName), bytes }; else problems.push('The PDF could not be added');
  }
  const { ownerAccountId: _owner, access: _access, ...record } = contract as ExternalContract & Record<'ownerAccountId' | 'access', unknown>;
  yield { path: 'internal/contract.json', bytes: json(record) };
}

const agreementRow = (item: Agreement): Row => ({
  Type: 'Agreement', Title: item.title, Counterparty: item.parties.find((party) => party.role === 'counterparty')?.entity.legalName ?? null, Status: item.status.replaceAll('_', ' '),
  'Signed on': item.executedAt?.slice(0, 10) ?? null, 'Expires on': item.keyDates?.expiresOn ?? null, 'Renews on': item.keyDates?.renewsOn ?? null, Reference: item.externalId, Created: item.createdAt, 'Last updated': item.updatedAt, ID: item.id,
});
const externalRow = (item: ExternalContract): Row => ({
  Type: 'Signed elsewhere', Title: item.title, Counterparty: item.counterparty, Status: 'signed elsewhere', 'Signed on': item.signedOn, 'Expires on': item.expiresOn, 'Renews on': item.renewsOn,
  'Signed with': item.platform, Reference: item.reference, Link: item.link, Created: item.createdAt, 'Last updated': item.updatedAt, ID: item.id,
});

async function* exportEntries(repository: Repository, user: Reader, contracts: ContractRef[], prepare: PrepareAgreement, maxBytes: number): Files {
  const rows: Row[] = []; const folders = new Set<string>(); let total = 0;
  for (const { kind, id } of contracts) {
    const agreement = kind === 'agreement' ? await readableAgreement(repository, user, id) : undefined; const external = kind === 'external' ? await readableExternalContract(repository, user, id) : undefined;
    if (!agreement && !external) { rows.push({ ID: id, Problems: 'Not found, or you do not have access to it' }); continue; }
    const problems: string[] = []; const prepared = agreement && prepare(agreement);
    const row = prepared ? agreementRow(prepared) : externalRow(external!); const folder = uniqueName(folderName(row.Title!), folders);
    for await (const file of prepared ? agreementFiles(repository, prepared, problems) : externalFiles(repository, external!, problems)) {
      if (total + file.bytes.length > maxBytes) { problems.push('Left out because the export is too large. Export it separately'); break; }
      total += file.bytes.length; yield { path: `${folder}/${file.path}`, bytes: file.bytes };
    }
    rows.push({ ...row, Folder: folder, Problems: problems.join('; ') });
  }
  // The mark at the start makes Excel read the file as UTF-8.
  yield { path: 'contracts.csv', bytes: new TextEncoder().encode(`\ufeff${[COLUMNS.map(csvCell), ...rows.map((row) => COLUMNS.map((column) => csvCell(row[column])))].map((cells) => cells.join(',')).join('\r\n')}\r\n`) };
}

/** A ZIP of the chosen contracts, made while it downloads so that large exports do not fill the memory. */
export function exportContracts(repository: Repository, user: Reader, contracts: ContractRef[], prepare: PrepareAgreement, maxBytes = MAX_BYTES): ReadableStream<Uint8Array> {
  const entries = exportEntries(repository, user, contracts, prepare, maxBytes); let zip: Zip; let wrote = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      zip = new Zip((error, chunk, final) => {
        if (error) { controller.error(error); return; }
        if (chunk.length) { controller.enqueue(chunk); wrote = true; }
        if (final) controller.close();
      });
    },
    async pull() {
      wrote = false;
      while (!wrote) {
        const { value, done } = await entries.next();
        if (done) { zip.end(); return; }
        const file = /\.(json|csv)$/.test(value.path) ? new ZipDeflate(value.path, { level: 6 }) : new ZipPassThrough(value.path);
        zip.add(file); file.push(value.bytes, true);
      }
    },
    async cancel() { await entries.return(undefined); },
  });
}
