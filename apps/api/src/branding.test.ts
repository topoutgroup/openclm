import { PDFPage } from 'pdf-lib';
import { DEFAULT_PRIMARY_COLOR, InstallationSettingsSchema, effectiveBrand } from '@bytecrunch/contracts-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { agreementBrand } from './artifacts.js';
import { config } from './config.js';
import { deliverNotificationOutbox, notifyParticipants } from './notifications.js';
import { renderAgreementPdf, renderCompletionCertificatePdf } from './pdf.js';
import { MemoryRepository } from './repository.js';

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn(async (_message: Record<string, string>) => ({})) }));
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail }) } }));

const original = { ...config };
afterEach(() => { Object.assign(config, original); sendMail.mockClear(); });
const json = (body: unknown, method = 'POST') => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const brand = { productName: 'Acme Sign', logoDataUrl: PNG, iconDataUrl: PNG, accentColor: '#112233', secondaryColor: '#445566', supportEmail: 'help@acme.example', footerText: 'Acme Group', sourceUrl: 'https://code.acme.example/clm' };

async function setup() {
  const repository = new MemoryRepository(); await repository.init(); const app = createApp(repository);
  const invite = async () => {
    const created = await (await app.request('/v1/agreements', json({ title: 'Branded', templateKey: 'mutual-nda', participants: [], metadata: {}, parties: [{ role: 'counterparty', entity: {}, minimumSignatures: 1, participants: [{ email: 'signer@example.com', name: 'Signer', role: 'signatory', required: true }] }] }))).json() as { id: string; tenantId: string; createdByParticipantId: string; participants: Array<{ id: string }> };
    const signer = created.participants.find((item) => item.id !== created.createdByParticipantId)!;
    expect((await app.request(`/v1/agreements/${created.id}/participants/${signer.id}/invite`, { method: 'POST' })).status).toBe(201);
    return created;
  };
  return { repository, app, invite };
}
const companyBranding = { displayName: 'Northwind', primaryColor: '#aa0000', secondaryColor: '#00aa00', logoDataUrl: null, markDataUrl: null };

describe('product brand', () => {
  it('is saved, shown before sign-in and recorded without copying images into the history', async () => {
    const { app } = await setup();
    expect((await app.request('/v1/installation/settings', json(brand, 'PUT'))).status).toBe(200);
    expect(await (await app.request('/public/installation')).json()).toMatchObject(brand);
    const view = await (await app.request('/v1/installation')).json() as { history: Array<{ changes: unknown[] }> };
    expect(JSON.stringify(view.history)).not.toContain('base64');
    expect(view.history[0]!.changes).toHaveLength(Object.keys(brand).length);
    // Leaving a field out keeps it; null clears it.
    await app.request('/v1/installation/settings', json({ productName: 'Acme Sign', footerText: null }, 'PUT'));
    expect(await (await app.request('/public/installation')).json()).toMatchObject({ ...brand, footerText: null });
  });

  it('refuses unsafe links and colours', async () => {
    const { app } = await setup();
    for (const bad of [{ sourceUrl: 'javascript:alert(1)' }, { accentColor: 'red;background:url(x)' }, { supportEmail: 'not an email' }, { iconDataUrl: 'https://tracker.example/x.png' }]) {
      expect((await app.request('/v1/installation/settings', json({ productName: 'Acme', ...bad }, 'PUT'))).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it('yields to what a company has set for itself, one setting at a time', () => {
    const settings = InstallationSettingsSchema.parse(brand);
    expect(effectiveBrand(settings)).toEqual({ name: 'Acme Sign', accentColor: '#112233', secondaryColor: '#445566' });
    expect(effectiveBrand(settings, companyBranding)).toEqual({ name: 'Northwind', accentColor: '#aa0000', secondaryColor: '#00aa00' });
    expect(effectiveBrand(settings, { ...companyBranding, displayName: null, primaryColor: DEFAULT_PRIMARY_COLOR })).toEqual({ name: 'Acme Sign', accentColor: '#112233', secondaryColor: '#00aa00' });
  });
});

describe('branded email', () => {
  it('carries the company brand, the support address and the sender saved in the app', async () => {
    const { repository, app, invite } = await setup(); config.SMTP_HOST = 'env.example';
    await app.request('/v1/installation/settings', json(brand, 'PUT'));
    expect((await app.request('/v1/installation/email', json({ host: 'smtp.acme.example', port: 587, security: 'starttls', username: '', from: 'Acme <contracts@acme.example>' }, 'PUT'))).status).toBe(200);
    await app.request('/v1/entity/branding', json(companyBranding, 'PUT'));
    const created = await invite();
    const invitation = sendMail.mock.calls.map(([message]) => message).find((message) => message.to === 'signer@example.com')!;
    expect(invitation.from).toBe('Acme <contracts@acme.example>');
    expect(invitation.html).toContain('// NORTHWIND');
    expect(invitation.html).toContain('#aa0000');
    expect(invitation.html).toContain('mailto:help@acme.example');
    expect(invitation.text).toContain('help@acme.example');

    const agreement = (await repository.getAgreement(created.tenantId, created.id))!; sendMail.mockClear();
    const signer = agreement.participants.find((item) => item.email === 'signer@example.com')!; signer.personId = 'person_signer';
    await notifyParticipants(repository, agreement, { type: 'review.assigned', actorName: 'Sender', recipientParticipantIds: [signer.id], title: 'Your turn', body: 'Please review.' });
    await deliverNotificationOutbox(repository);
    const notice = sendMail.mock.calls.map(([message]) => message).find((message) => message.subject === 'Your turn')!;
    expect(notice.html).toContain('// NORTHWIND');
  });
});

describe('branded PDFs', () => {
  it('name the owning company and show each signer’s email on the completion record', async () => {
    const { repository, app, invite } = await setup();
    await app.request('/v1/installation/settings', json(brand, 'PUT')); await app.request('/v1/entity/branding', json(companyBranding, 'PUT'));
    const { tenantId, id } = await invite(); const agreement = (await repository.getAgreement(tenantId, id))!;
    for (const participant of agreement.participants) participant.signature = { typedName: participant.name, method: 'typed', signedAt: '2026-12-29T12:00:00.000Z', authenticationMethod: 'invitation', signedContentSha256: agreement.contentSha256 } as typeof participant.signature;
    const owner = await agreementBrand(repository, agreement); const draw = vi.spyOn(PDFPage.prototype, 'drawText');
    const printed = async (render: Promise<Uint8Array>) => { draw.mockClear(); await render; return draw.mock.calls.map(([text]) => text).join(' '); };
    for (const text of [await printed(renderAgreementPdf(agreement, true, owner)), await printed(renderCompletionCertificatePdf(agreement, 'a'.repeat(64), 'seal', owner))]) {
      expect(text).toContain('NORTHWIND');
      expect(text).toContain('signer@example.com');
      expect(text).not.toMatch(/bytecrunch contracts/i);
    }
    draw.mockRestore();
  });
});
