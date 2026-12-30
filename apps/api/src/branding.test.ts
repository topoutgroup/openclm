import { PDFPage } from 'pdf-lib';
import sharp from 'sharp';
import { DEFAULT_PRIMARY_COLOR, InstallationSettingsSchema, effectiveBrand, effectiveLogo } from '@bytecrunch/contracts-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { agreementBrand } from './artifacts.js';
import { brandLogo } from './brand-logo.js';
import { config } from './config.js';
import { deliverNotificationOutbox, notifyParticipants } from './notifications.js';
import { renderAgreementPdf, renderCompletionCertificatePdf } from './pdf.js';
import { MemoryRepository } from './repository.js';

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn(async (_message: Record<string, string> & { attachments: Array<{ cid: string; content: Buffer }> }) => ({})) }));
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

  it('may be read by the identity provider’s sign-in page, but never with a session', async () => {
    const { app } = await setup();
    const read = async (origin: string) => (await app.request('/public/installation', { headers: { origin } })).headers;
    const other = await read('https://sign-in.example');
    expect(other.get('access-control-allow-origin')).toBe('*'); expect(other.get('access-control-allow-credentials')).toBeNull();
    const own = await read(config.WEB_URL);
    expect(own.get('access-control-allow-origin')).toBe(config.WEB_URL); expect(own.get('access-control-allow-credentials')).toBe('true');
    expect((await app.request('/v1/installation', { headers: { origin: 'https://sign-in.example' } })).headers.get('access-control-allow-origin')).not.toBe('*');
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

const image = async (format: 'png' | 'webp' | 'jpeg', color: string, background = '#00000000') => {
  const shape = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="60"><rect width="300" height="60" fill="${background.slice(0, 7)}" fill-opacity="${background.length > 7 ? 0 : 1}"/><circle cx="30" cy="30" r="25" fill="${color}"/></svg>`);
  return `data:image/${format};base64,${(await sharp(shape).toFormat(format).toBuffer()).toString('base64')}`;
};
const svg = (body: string) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 10">${body}</svg>`).toString('base64')}`;

describe('brand logo', () => {
  const settings = InstallationSettingsSchema.parse(brand);
  it('never puts the installation’s logo next to a company’s own name', () => {
    expect(effectiveLogo(settings)).toEqual({ dataUrl: PNG, kind: 'lockup' });
    expect(effectiveLogo({ ...settings, logoDataUrl: null })).toEqual({ dataUrl: PNG, kind: 'symbol' });
    expect(effectiveLogo(settings, companyBranding)).toBeNull();
    expect(effectiveLogo(settings, { ...companyBranding, displayName: null })).toEqual({ dataUrl: PNG, kind: 'lockup' });
    expect(effectiveLogo(settings, { ...companyBranding, logoDataUrl: 'own' })).toEqual({ dataUrl: 'own', kind: 'symbol' });
    expect(effectiveLogo(settings, { ...companyBranding, logoDataUrl: 'own', markDataUrl: 'wide' })).toEqual({ dataUrl: 'wide', kind: 'lockup' });
  });

  it('becomes a small PNG whatever was uploaded', async () => {
    for (const logoDataUrl of [await image('png', '#0f766e'), await image('webp', '#0f766e'), await image('jpeg', '#0f766e', '#ffffff'), svg('<circle cx="5" cy="5" r="4" fill="#0f766e"/>')]) {
      const logo = (await brandLogo({ ...settings, logoDataUrl }))!;
      expect(logo.png.subarray(1, 4).toString()).toBe('PNG'); expect(logo.width).toBeLessThanOrEqual(480); expect(logo.height).toBeLessThanOrEqual(120);
    }
    // A small vector is drawn at full size, not enlarged from 30 pixels.
    expect((await brandLogo({ ...settings, logoDataUrl: svg('<circle cx="5" cy="5" r="4" fill="#0f766e"/>') }))!.height).toBe(120);
  });

  it('gets a contrasting background only where it would vanish', async () => {
    const plates = async (logoDataUrl: string) => { const { plateOnDark, plateOnLight } = (await brandLogo({ ...settings, logoDataUrl }))!; return { plateOnDark, plateOnLight }; };
    expect(await plates(await image('png', '#101010'))).toEqual({ plateOnDark: true, plateOnLight: false });
    expect(await plates(await image('png', '#ffffff'))).toEqual({ plateOnDark: false, plateOnLight: true });
    expect(await plates(await image('png', '#0f766e'))).toEqual({ plateOnDark: false, plateOnLight: false });
    expect(await plates(await image('jpeg', '#101010', '#ffffff'))).toEqual({ plateOnDark: false, plateOnLight: false });
  });

  it('gives way to the name when it cannot be drawn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const logoDataUrl of ['data:image/png;base64,AAAA', svg('<text x="0" y="8">Acme</text>'), svg('')]) expect(await brandLogo({ ...settings, logoDataUrl })).toBeNull();
    warn.mockRestore();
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
    expect(notice.attachments).toEqual([]);
  });

  it('carries the logo inside the message', async () => {
    const { app, invite } = await setup(); config.SMTP_HOST = 'env.example';
    const wide = await image('webp', '#101010');
    await app.request('/v1/entity/branding', json({ ...companyBranding, displayName: 'North & "West"', markDataUrl: wide }, 'PUT'));
    await invite();
    const invitation = sendMail.mock.calls.map(([message]) => message).find((message) => message.to === 'signer@example.com')!;
    expect(invitation.attachments).toHaveLength(1);
    expect(invitation.html).toContain(`src="cid:${invitation.attachments[0]!.cid}" alt="North &amp; &quot;West&quot;"`);
    expect(invitation.html).toContain('background:#ffffff');
    expect(invitation.html).not.toContain('// NORTH'); expect(invitation.html).not.toContain('data:image');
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

  it('show the logo, the same bytes every time, and the name when the logo is unusable', async () => {
    const { repository, app, invite } = await setup(); const { tenantId, id } = await invite();
    const text = vi.spyOn(PDFPage.prototype, 'drawText'); const images = vi.spyOn(PDFPage.prototype, 'drawImage'); const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const certificate = async (branding: object) => {
      await app.request('/v1/entity/branding', json({ ...companyBranding, ...branding }, 'PUT'));
      const agreement = (await repository.getAgreement(tenantId, id))!; const owner = await agreementBrand(repository, agreement); text.mockClear(); images.mockClear();
      const bytes = await renderCompletionCertificatePdf(agreement, 'a'.repeat(64), 'seal', owner);
      return { bytes, again: await renderCompletionCertificatePdf(agreement, 'a'.repeat(64), 'seal', owner), images: images.mock.calls.length, named: text.mock.calls.some(([value]) => value === 'NORTHWIND') };
    };
    const lockup = await certificate({ markDataUrl: await image('webp', '#0f766e') });
    expect(lockup).toMatchObject({ images: 2, named: false }); expect(Buffer.from(lockup.bytes).equals(Buffer.from(lockup.again))).toBe(true);
    expect(await certificate({ logoDataUrl: await image('png', '#ffffff') })).toMatchObject({ images: 2, named: true });
    expect(await certificate({ markDataUrl: 'data:image/png;base64,AAAA' })).toMatchObject({ images: 0, named: true });
    for (const spy of [text, images, warn]) spy.mockRestore();
  });
});
