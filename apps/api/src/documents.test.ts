import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import type { Agreement } from '@bytecrunch/contracts-domain';
import { createApp } from './app.js';
import { config } from './config.js';
import { SIGNATURE_SLOT_HOST, fillDocx, readDocx } from './docx.js';
import { MemoryRepository } from './repository.js';
import { inviteByEmail } from './test-support.js';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const p = (...runs: string[]) => `<w:p>${runs.map((text) => `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join('')}</w:p>`;
function docx(body: string, extra: Record<string, string> = {}): Uint8Array {
  const parts = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'word/document.xml': `<w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`,
    'word/media/logo.png': 'logo-bytes', ...extra,
  };
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, strToU8(value)])));
}
const xml = (bytes: Uint8Array, name = 'word/document.xml') => strFromU8(unzipSync(bytes)[name]!);
const texts = (value: string) => [...value.matchAll(/<w:t[ >][^<]*/g)].map((match) => match[0].replace(/^[^>]*>/, '')).join('');

describe('Word document handling', () => {
  it('reads text and finds fields that Word split across runs', () => {
    expect(readDocx(docx(p('Between {{sender.', 'legal_', 'name}} and us')))).toBe('Between {{sender.legal_name}} and us');
  });

  it('fills split fields, headers and special characters, and leaves other parts untouched', () => {
    const source = docx(p('A {{sender.', 'legal_name}} B {{counterparty.legal_name}} C') + p('{{signature_blocks}}') + p('Schedule'), { 'word/header1.xml': `<w:hdr ${W}>${p('{{counterparty.legal_name}}')}</w:hdr>` });
    const filled = fillDocx(source, { '{{sender.legal_name}}': 'One & Co', '{{counterparty.legal_name}}': '<Two>' }, [{ name: 'Signer', title: 'CEO', email: 'ceo@example.com', party: 'One & Co', side: 'sender' }]);
    expect(texts(xml(filled))).toContain('A One &amp; Co B &lt;Two&gt; C');
    expect(texts(xml(filled, 'word/header1.xml'))).toBe('&lt;Two&gt;');
    expect(xml(filled, 'word/media/logo.png')).toBe('logo-bytes');
    expect(xml(filled)).not.toContain('signature_blocks');
    expect(xml(filled).indexOf('<w:tbl')).toBeLessThan(xml(filled).indexOf('Schedule'));
  });

  it('fills custom fields, keeping line breaks and the text around them', () => {
    const source = docx(p('Scope: {{custom.', 'scope}} (end)')); expect(readDocx(source)).toContain('{{custom.scope}}');
    const filled = xml(fillDocx(source, { '{{custom.scope}}': 'Design\nBuild & run' }, []));
    expect(texts(filled)).toBe('Scope: DesignBuild &amp; run (end)'); expect(filled.match(/<w:br\/>/g)).toHaveLength(1);
  });

  it('adds the signature area at the end when the document does not place it', () => {
    const filled = xml(fillDocx(docx(p('Terms')), {}, [{ name: 'Signer', title: 'CEO', email: 'ceo@example.com', party: 'One', side: 'sender' }]));
    expect(filled.indexOf('<w:tbl')).toBeGreaterThan(filled.indexOf('Terms')); expect(filled.indexOf('<w:sectPr')).toBeGreaterThan(filled.indexOf('</w:tbl>'));
  });

  it('signs on the lines the document already has, and adds blocks only for other signers', () => {
    const lines = (side: string) => p(`Signed: {{${side}.sig`, 'nature}} (seal)') + p(`Name: {{${side}.signatory_name}}, {{${side}.signatory_title}}, {{${side}.signatory_email}}`) + p(`Date: {{${side}.signature_date}}`);
    const signers = [{ name: 'Ann', title: 'CEO', email: 'ceo@example.com', party: 'One', side: 'sender' as const }, { name: 'Bob', title: 'CFO', email: 'cfo@example.com', party: 'Two', side: 'counterparty' as const }];
    const source = docx(lines('sender') + lines('counterparty')); readDocx(source);
    const filled = xml(fillDocx(source, {}, signers)); const rule = '_'.repeat(30);
    expect(texts(filled)).toBe(`Signed: ${rule} (seal)Name: Ann, CEO, ceo@example.comDate: ${rule}Signed: ${rule} (seal)Name: Bob, CFO, cfo@example.comDate: ${rule}`);
    expect(filled).not.toContain('<w:tbl'); expect([...filled.matchAll(/signature-slot\.invalid\/(\d\/\w+)/g)].map((match) => match[1])).toEqual(['0/signature', '0/date', '1/signature', '1/date']);
    const second = xml(fillDocx(source, {}, [...signers, { name: 'Cy', title: 'COO', email: 'coo@example.com', party: 'Two', side: 'counterparty' }]));
    expect(second).toContain('<w:tbl'); expect(texts(second)).toContain('Name: Cy'); expect(second).toContain('/2/signature');
    expect(texts(xml(fillDocx(source, {}, [signers[0]!])))).toContain(`Name: ${rule}, ${rule}, ${rule}`);
  });

  it.each([
    ['another file type', strToU8('%PDF-1.7'), /not a \.docx/],
    ['a zip that is not Word', zipSync({ 'a.txt': strToU8('a') }), /not a valid Word document/],
    ['macros', docx(p('Terms'), { 'word/vbaProject.bin': 'x' }), /macros/],
    ['entity declarations', docx(p('Terms'), { 'word/header1.xml': `<!DOCTYPE a [<!ENTITY b "c">]><w:hdr ${W}/>` }), /unsupported XML/],
    ['externally linked content', docx(p('Terms'), { 'word/_rels/document.xml.rels': '<Relationships xmlns="x"><Relationship Id="r1" Type="http://x/image" Target="http://10.0.0.1/a.png" TargetMode="External"/></Relationships>' }), /outside the file/],
    ['tracked changes', docx(`<w:p><w:ins w:id="1" w:author="A"><w:r><w:t>new</w:t></w:r></w:ins></w:p>`), /tracked changes/],
    ['unknown fields', docx(p('{{buyer.name}}')), /Unknown field.*\{\{buyer\.name\}\}/],
    ['signatures in a header', docx(p('Terms'), { 'word/header1.xml': `<w:hdr ${W}>${p('{{signature_blocks}}')}</w:hdr>` }), /into the body/],
    ['a signature line in a footer', docx(p('Terms'), { 'word/footer1.xml': `<w:ftr ${W}>${p('{{sender.signature}}')}</w:ftr>` }), /into the body/],
    ['no text', docx('<w:p/>'), /no text/],
  ])('rejects %s', (_name, bytes, message) => { expect(() => readDocx(bytes)).toThrow(message); });
});

describe('Word agreements', () => {
  const converter = 'http://converter.test';
  let converted: string[]; let available: boolean;
  beforeEach(() => {
    converted = []; available = true; config.DOCUMENT_CONVERTER_URL = converter;
    const realFetch = globalThis.fetch;
    // Stands in for LibreOffice: one page, with the marker links it would keep.
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(input instanceof Request ? input.url : input).origin !== converter) return realFetch(input, init);
      if (!available) throw new Error('connection refused');
      const source = xml(new Uint8Array(await ((init!.body as FormData).get('files') as Blob).arrayBuffer())); converted.push(texts(source));
      const pdf = await PDFDocument.create(); const page = pdf.addPage([600, 800]);
      const links = [...source.matchAll(new RegExp(`https://${SIGNATURE_SLOT_HOST}/\\d+/\\w+`, 'g'))].map(([url], index) => pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 700 - index * 50, 250, 730 - index * 50], A: { S: 'URI', URI: PDFString.of(url) } }));
      page.node.set(PDFName.of('Annots'), pdf.context.obj(links));
      return new Response(Uint8Array.from(await pdf.save()));
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); config.DOCUMENT_CONVERTER_URL = undefined; });

  const upload = (bytes: Uint8Array, fileName = 'Contract.docx') => ({ fileName, contentBase64: Buffer.from(bytes).toString('base64') });
  const original = docx(p('Between {{sender.legal_name}} and {{counterparty.legal_name}}. Term: one year.') + p('{{signature_blocks}}'));

  async function setup() {
    const repository = new MemoryRepository(); await repository.init(); const app = createApp(repository);
    const call = async (method: string, path: string, body?: unknown, cookie?: string) => {
      const response = await app.request(path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { response, status: response.status, body: response.headers.get('content-type')?.includes('json') ? await response.json() as any : undefined };
    };
    const template = await call('POST', '/v1/templates', { key: 'word-msa', name: 'Word MSA', description: '', document: upload(original) });
    const create = () => call('POST', '/v1/agreements', { title: 'Word MSA', templateKey: 'word-msa', parties: [{ role: 'counterparty', entity: { legalName: 'Buyer Ltd' }, participants: [{ email: 'buyer@example.com', name: 'Bea Buyer', role: 'signatory', required: true }] }] });
    return { repository, app, call, template, create };
  }
  async function invite(context: Awaited<ReturnType<typeof setup>>, agreement: Agreement): Promise<string> {
    const { token } = await inviteByEmail(context.app, agreement.id, agreement.participants[0]!.id);
    const exchange = await context.call('POST', '/public/invitations/exchange', { token });
    const cookie = exchange.response.headers.get('set-cookie')!.split(';')[0]!;
    expect((await context.call('POST', '/public/session/onboarding', { name: 'Bea Buyer', title: 'Director', capacity: 'director', authorityConfirmed: true, entity: { legalName: 'Buyer Ltd' } }, cookie)).status).toBe(200);
    return cookie;
  }

  it('stores the uploaded file unchanged and rejects invalid template input', async () => {
    const { app, call, template } = await setup();
    expect(template.status).toBe(201); expect(template.body).toMatchObject({ content: expect.stringContaining('{{sender.legal_name}}'), document: { fileName: 'Contract.docx', sizeBytes: original.length } });
    const file = await app.request(`/v1/templates/${template.body.id}/document`); expect(Buffer.from(await file.arrayBuffer()).equals(Buffer.from(original))).toBe(true);
    expect((await call('POST', '/v1/templates', { key: 'both', name: 'Both', content: 'x', document: upload(original) })).status).toBe(400);
    expect((await call('POST', '/v1/templates', { key: 'neither', name: 'Neither' })).status).toBe(400);
  });

  it('keeps sender edits private until sent, then signs the exact PDF that was reviewed', async () => {
    const context = await setup(); const { repository, app, call } = context;
    const created = (await context.create()).body as Agreement; const id = created.id;
    expect(created.content).toContain('ByteCrunch ApS and Buyer Ltd'); const cookie = await invite(context, created);
    expect((await call('PUT', '/public/session/review-draft', { content: 'changed' }, cookie)).status).toBe(409);
    await call('POST', '/public/session/comments', { body: 'Please extend the term.' }, cookie); expect((await call('POST', '/public/session/return-review', {}, cookie)).status).toBe(200);

    const edited = docx(p('Between {{sender.legal_name}} and {{counterparty.legal_name}}. Term: two years.') + p('{{signature_blocks}}'));
    const saved = await call('PUT', `/v1/agreements/${id}/document`, upload(edited)); expect(saved.status).toBe(200); expect(saved.body.documentDraft.text).toContain('two years'); expect(saved.body.content).toContain('one year');
    expect((await call('POST', `/v1/agreements/${id}/send-for-signature`)).status).toBe(409);
    const hidden = await call('GET', '/public/session', undefined, cookie); expect(JSON.stringify(hidden.body)).not.toContain('two years');
    await app.request('/public/session/preview', { headers: { cookie } }); expect(converted.at(-1)).toContain('one year');
    await app.request(`/v1/agreements/${id}/preview`); expect(converted.at(-1)).toContain('two years');

    const comment = (await repository.getAgreement('bytecrunch', id))!.documentComments[0]!; await call('POST', `/v1/agreements/${id}/comments/${comment.id}/resolve`);
    const sent = await call('POST', `/v1/agreements/${id}/send-review`, {}); expect(sent.body).toMatchObject({ documentDraft: null, revision: saved.body.revision + 1, content: expect.stringContaining('two years') }); expect(sent.body.contentSha256).not.toBe(created.contentSha256);
    const reviewed = Buffer.from(await (await app.request('/public/session/preview', { headers: { cookie } })).arrayBuffer());

    expect((await call('POST', '/public/session/approve-for-signature', undefined, cookie)).status).toBe(200);
    const frozen = (await repository.listAgreementArtifacts('bytecrunch', id)).find((item) => item.kind === 'signing_pdf')!;
    expect(Buffer.from(frozen.contentBase64!, 'base64').equals(reviewed)).toBe(true);
    expect((await call('PUT', `/v1/agreements/${id}/document`, upload(original))).status).toBe(409);
    expect((await call('POST', '/public/session/sign', { intentConfirmed: true }, cookie)).status).toBe(200);
    const signed = await call('POST', `/v1/agreements/${id}/sign`, { participantId: created.createdByParticipantId, intentConfirmed: true }); expect(signed.body.status).toBe('executed');
    const executed = (await repository.listAgreementArtifacts('bytecrunch', id)).find((item) => item.kind === 'executed_pdf')!;
    const pdf = await PDFDocument.load(Buffer.from(executed.contentBase64!, 'base64')); expect(pdf.getPageCount()).toBe(2); expect(pdf.getPage(0).getSize()).toEqual({ width: 600, height: 800 });
  });

  describe('redlines', () => {
    const edit = (bytes: Uint8Array, from: string, to: string) => { const parts = unzipSync(bytes); const source = strFromU8(parts['word/document.xml']!); expect(source).toContain(from); parts['word/document.xml'] = strToU8(source.replace(from, to)); return zipSync(parts); };
    const open = (agreement: Agreement) => agreement.suggestions.filter((item) => item.status === 'open').map((item) => [item.originalText, item.replacementText]);
    async function review() {
      const context = await setup(); const created = (await context.create()).body as Agreement; const cookie = await invite(context, created); const id = created.id;
      const file = async (path: string, session?: string) => { const response = await context.app.request(path, session ? { headers: { cookie: session } } : {}); expect(response.status).toBe(200); return new Uint8Array(await response.arrayBuffer()); };
      return {
        ...context, id, cookie, stored: async () => (await context.repository.getAgreement('bytecrunch', id))!,
        theirs: () => file('/public/session/redlines', cookie), ours: () => file(`/v1/agreements/${id}/redlines`),
        theySave: (bytes: Uint8Array) => context.call('PUT', '/public/session/redlines', upload(bytes), cookie), weSave: (bytes: Uint8Array) => context.call('PUT', `/v1/agreements/${id}/redlines`, upload(bytes)),
        theySend: () => context.call('POST', '/public/session/return-review', {}, cookie), weSend: () => context.call('POST', `/v1/agreements/${id}/send-review`, {}),
        weDecide: (suggestion: string, resolution = 'accepted') => context.call('POST', `/v1/agreements/${id}/suggestions/${suggestion}/resolve`, { resolution }),
        theyDecide: (suggestion: string, resolution = 'accepted') => context.call('POST', `/public/session/suggestions/${suggestion}/resolve`, { resolution }, cookie),
      };
    }

    it('negotiates the wording of a Word file, then signs it without redlines', async () => {
      const { app, call, repository, id, cookie, stored, theirs, ours, theySave, weSave, theySend, weSend, weDecide, theyDecide } = await review();
      expect((await call('GET', `/v1/agreements/${id}/redlines`)).status).toBe(409);
      expect(open((await theySave(await theirs())).body.agreement)).toEqual([]);

      const saved = await theySave(edit(edit(await theirs(), 'one year', 'three years'), 'Between', 'Made between')); expect(saved.status).toBe(200);
      expect(open(saved.body.agreement)).toEqual([['Between ', 'Made between '], ['one year', 'three years']]);
      const first = saved.body.agreement.suggestions.map((item: { id: string }) => item.id);
      // Saving again keeps the same suggestions, so replies and comments on them survive.
      expect((await theySave(await theirs())).body.agreement.suggestions.map((item: { id: string }) => item.id)).toEqual(first);
      expect((await call('GET', `/v1/agreements/${id}`)).body.suggestions).toEqual([]);
      await app.request('/public/session/preview', { headers: { cookie } }); expect(converted.at(-1)).toContain('three years');
      expect((await theySend()).status).toBe(200); expect((await theySave(original)).status).toBe(409);

      const received = await ours(); expect(xml(received)).toMatch(/<w:ins [^>]*w:author="Bea Buyer, Buyer Ltd"/);
      expect((await call('PUT', `/v1/agreements/${id}/document`, upload(original))).status).toBe(409);
      const countered = (await weSave(edit(received, 'three years', 'two years'))).body as Agreement;
      expect(countered.suggestions.map((item) => [item.status, item.replacementText])).toEqual([['open', 'Made between '], ['countered', 'three years'], ['open', 'two years']]);
      expect((await call('POST', `/v1/agreements/${id}/send-for-signature`)).status).toBe(409);
      expect((await weDecide(first[0])).body.content).toContain('Made between ByteCrunch ApS and Buyer Ltd. Term: one year.');
      const file = await app.request(`/v1/agreements/${id}/document`); const current = xml(new Uint8Array(await file.arrayBuffer()));
      expect(texts(current)).toContain('Made between {{sender.legal_name}} and {{counterparty.legal_name}}. Term: one year.'); expect(current).not.toMatch(/<w:(ins|del)\b/);
      expect((await weSend()).status).toBe(200);

      const counter = (await stored()).suggestions.at(-1)!; expect((await theyDecide(counter.id)).status).toBe(200);
      expect((await stored()).content).toContain('Buyer Ltd. Term: two years.');
      const reviewed = Buffer.from(await (await app.request('/public/session/preview', { headers: { cookie } })).arrayBuffer()); expect(converted.at(-1)).not.toContain('one year');
      expect((await call('POST', '/public/session/approve-for-signature', undefined, cookie)).status).toBe(200);
      const frozen = (await repository.listAgreementArtifacts('bytecrunch', id)).find((item) => item.kind === 'signing_pdf')!; expect(Buffer.from(frozen.contentBase64!, 'base64').equals(reviewed)).toBe(true);
    });

    it('keeps a colleague’s redline that an uploaded copy does not have, and refuses to replace it', async () => {
      const { stored, repository, ours, weSave, theySend, call, id } = await review(); await theySend(); const older = await ours();
      const { content, revision } = await stored(); const start = content.indexOf('Term');
      expect((await call('POST', `/v1/agreements/${id}/suggestions`, { authorSubjectId: 'x', originalText: 'Term', replacementText: 'Duration', comment: '', anchor: { start, end: start + 4, revision, prefix: '', suffix: '' } })).status).toBe(201);
      const agreement = await stored(); const colleague = agreement.suggestions[0]!; colleague.authorSubjectId = 'colleague'; await repository.saveAgreement(agreement);

      expect((await weSave(edit(older, 'one year', 'two years'))).status).toBe(200);
      expect(open(await stored())).toEqual([['Term', 'Duration'], ['one year', 'two years']]); expect((await stored()).suggestions[0]).toMatchObject({ id: colleague.id, authorSubjectId: 'colleague' });
      expect((await weSave(edit(older, 'Term', 'Period'))).body).toMatchObject({ error: 'agreement_changed', message: expect.stringContaining('already suggested a change to “Term”') });
      expect((await weSave(edit(await ours(), 'Between', 'Among'))).status).toBe(200);
      expect(open(await stored())).toEqual([['Between', 'Among'], ['Term', 'Duration'], ['one year', 'two years']]);
      expect((await weSave(older)).status).toBe(200); expect(open(await stored())).toEqual([['Term', 'Duration']]);
    });

    it('finds an edit that was not tracked, and keeps a rejected one out of the file', async () => {
      const { stored, theySave, theySend, weDecide } = await review();
      const quiet = docx(p('Between ByteCrunch ApS and Buyer Ltd. Term: one year. Buyer may leave at any time.') + p('{{signature_blocks}}'));
      await theySave(quiet); expect(open(await stored())).toEqual([['', ' Buyer may leave at any time.']]); await theySend();
      const before = (await stored()).document!.sha256; await weDecide((await stored()).suggestions[0]!.id, 'rejected');
      expect(await stored()).toMatchObject({ content: expect.not.stringContaining('may leave'), document: { sha256: before } });
    });

    it('replaces a filled-in field as a whole and leaves other fields in place', async () => {
      const { stored, theySave, theirs, theySend, weDecide, call, id, repository } = await review();
      const agreement = await stored(); agreement.document!.values = {}; await repository.saveAgreement(agreement); // as stored before redlining
      await theySave(edit(edit(await theirs(), 'Buyer Ltd', 'Buyer Holding Ltd'), 'one year', 'two years')); expect(open(await stored())).toEqual([['Buyer Ltd', 'Buyer Holding Ltd'], ['one year', 'two years']]); await theySend();
      const [name, term] = (await stored()).suggestions; await weDecide(term!.id); await weDecide(name!.id);
      expect((await stored()).document!.text).toContain('Between {{sender.legal_name}} and Buyer Holding Ltd. Term: two years.');
      expect((await call('GET', `/v1/agreements/${id}`)).body.content).toContain('Between ByteCrunch ApS and Buyer Holding Ltd. Term: two years.');
    });

    it('refuses new fields, files that are not Word, and suggestions next to unsent direct edits', async () => {
      const { stored, theySave, theirs, theySend, weSave, call, id, app, cookie } = await review();
      expect((await theySave(edit(await theirs(), 'one year', '{{sender.business_address}}'))).body.message).toContain('is not a field');
      expect((await theySave(strToU8('%PDF-1.7'))).body.message).toMatch(/docx/); expect((await stored()).suggestions).toEqual([]);
      expect((await app.request(`/v1/agreements/${id}/redlines`, { headers: { cookie } })).status).toBe(409);
      await theySend(); await call('PUT', `/v1/agreements/${id}/document`, upload(edit(original, 'one year', 'five years')));
      const content = (await stored()).content; const start = content.indexOf('one year');
      expect((await weSave(original)).body.message).toContain('Send or discard your direct changes');
      expect((await call('POST', `/v1/agreements/${id}/suggestions`, { authorSubjectId: 'x', originalText: 'one year', replacementText: 'six years', comment: '', anchor: { start, end: start + 8, revision: 1, prefix: '', suffix: '' } })).status).toBe(409);
    });
  });

  it('fills custom fields per agreement and keeps later changes private until sent', async () => {
    const context = await setup(); const { app, call } = context;
    await call('POST', '/v1/templates', { key: 'custom', name: 'Custom', document: upload(docx(p('Buyer: {{custom.buyer}}') + p('Due: {{custom.due_date}}'))) });
    const create = (fields: Record<string, string>) => call('POST', '/v1/agreements', { title: 'Custom', templateKey: 'custom', fields, parties: [{ role: 'counterparty', entity: { legalName: 'Buyer Ltd' }, participants: [{ email: 'buyer@example.com', name: 'Bea Buyer', role: 'signatory', required: true }] }] });
    expect((await create({ byer: 'Typo' })).body.message).toMatch(/no field named byer/);
    const created = (await create({ buyer: 'City {{sender.signature}}', due_date: ' ' })).body as Agreement; const id = created.id; const blank = '_'.repeat(30);
    expect(created.fields).toEqual({ buyer: 'City {{sender.signature}}' }); expect(created.content).toBe(`Buyer: City {sender.signature}\nDue: ${blank}`);
    const draft = await call('PUT', `/v1/agreements/${id}/fields`, { fields: { buyer: 'City', due_date: 'May 1' } });
    expect(draft.body).toMatchObject({ content: 'Buyer: City\nDue: May 1', revision: created.revision + 1, fieldsDraft: null });

    const cookie = await invite(context, created); expect((await call('PUT', `/v1/agreements/${id}/fields`, { fields: {} })).status).toBe(409);
    await call('POST', '/public/session/return-review', {}, cookie);
    const saved = await call('PUT', `/v1/agreements/${id}/fields`, { fields: { buyer: 'County', due_date: 'May 1' } }); expect(saved.body.content).toContain('City');
    expect(JSON.stringify((await call('GET', '/public/session', undefined, cookie)).body)).not.toContain('County');
    await app.request('/public/session/preview', { headers: { cookie } }); expect(converted.at(-1)).toContain('Buyer: City');
    await app.request(`/v1/agreements/${id}/preview`); expect(converted.at(-1)).toContain('Buyer: County');
    expect((await call('POST', `/v1/agreements/${id}/send-for-signature`)).status).toBe(409);
    const sent = await call('POST', `/v1/agreements/${id}/send-review`, {}); expect(sent.body).toMatchObject({ content: 'Buyer: County\nDue: May 1', fields: { buyer: 'County' }, fieldsDraft: null });
    expect((await call('POST', '/public/session/approve-for-signature', undefined, cookie)).status).toBe(200);
    expect((await call('PUT', `/v1/agreements/${id}/fields`, { fields: {} })).status).toBe(409);
  });

  it('fills custom fields in text agreements when they are created', async () => {
    const { call } = await setup(); await call('POST', '/v1/templates', { key: 'plain', name: 'Plain', content: 'For {{custom.buyer}} by {{custom.due}}' });
    const created = await call('POST', '/v1/agreements', { title: 'Plain', templateKey: 'plain', fields: { buyer: 'A$&B' }, parties: [{ role: 'counterparty', entity: {}, participants: [{ email: 'buyer@example.com', role: 'signatory', required: true }] }] });
    expect(created.body.content).toBe(`For A$&B by ${'_'.repeat(30)}`); expect((await call('PUT', `/v1/agreements/${created.body.id}/fields`, { fields: {} })).status).toBe(409);
  });

  it('leaves the agreement in review when conversion fails', async () => {
    const context = await setup(); const agreement = (await context.create()).body as Agreement; const cookie = await invite(context, agreement); available = false;
    const failed = await context.call('POST', '/public/session/approve-for-signature', undefined, cookie); expect(failed.status).toBe(409); expect(failed.body.message).toMatch(/conversion service is unavailable/);
    expect((await context.repository.getAgreement('bytecrunch', agreement.id))!.status).toBe('in_review');
    available = true; expect((await context.call('POST', '/public/session/approve-for-signature', undefined, cookie)).status).toBe(200);
  });

  it('refuses to create a Word agreement without a converter', async () => {
    const { create } = await setup(); config.DOCUMENT_CONVERTER_URL = undefined; const result = await create();
    expect(result.status).toBe(409); expect(result.body.message).toMatch(/DOCUMENT_CONVERTER_URL/);
  });
});
