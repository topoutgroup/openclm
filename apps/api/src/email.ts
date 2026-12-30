import nodemailer from 'nodemailer';
import { effectiveBrand, type StoredEmailSettings } from '@bytecrunch/contracts-domain';
import { brandLogo, logoSize, type BrandLogo } from './brand-logo.js';
import { config } from './config.js';
import { decryptSecrets } from './integration-plugins.js';
import type { Repository } from './repository.js';

type Brand = { name: string; accent: string; supportEmail: string | null; logo: BrandLogo | null };

// Sent inside the message: many clients block linked images, and none show SVG reliably.
const LOGO_CID = 'brand-logo@openclm';

const TIMEOUTS = { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 };

function savedTransport(settings: StoredEmailSettings) {
  const password = settings.passwordCiphertext ? decryptSecrets(settings.passwordCiphertext).password : undefined;
  return nodemailer.createTransport({
    host: settings.host, port: settings.port, ...TIMEOUTS,
    secure: settings.security === 'tls', requireTLS: settings.security === 'starttls', ignoreTLS: settings.security === 'none',
    ...(settings.username ? { auth: { user: settings.username, pass: password ?? '' } } : {}),
  });
}

/** The same choice of server as `mailer`, for the sign-in server, which sends its own emails. */
export function smtpSettings(saved: StoredEmailSettings | null) {
  if (saved) return { host: saved.host, port: saved.port, security: saved.security, from: saved.from, username: saved.username, password: saved.passwordCiphertext ? decryptSecrets(saved.passwordCiphertext).password ?? '' : '' };
  if (config.SMTP_HOST) return { host: config.SMTP_HOST, port: config.SMTP_PORT, security: 'none' as const, from: config.SMTP_FROM, username: '', password: '' };
  return null;
}

/** Settings saved in the app win over the server's SMTP variables. Email sent for a company carries that company's brand. */
async function mailer(repository: Repository, entityId?: string | null) {
  const { settings, email } = await repository.getInstallation();
  const entity = entityId ? await repository.getCustomerEntity(entityId) : null;
  const { name, accentColor } = effectiveBrand(settings, entity?.branding);
  const logo = await brandLogo(settings, entity?.branding);
  const attachments = logo ? [{ filename: 'logo.png', content: logo.png, contentType: 'image/png', cid: LOGO_CID, contentDisposition: 'inline' as const }] : [];
  const brand: Brand & { attachments: typeof attachments } = { name, accent: accentColor, supportEmail: settings.supportEmail, logo, attachments };
  if (email) return { ...brand, from: email.from, transport: savedTransport(email) };
  if (config.SMTP_HOST) return { ...brand, from: config.SMTP_FROM, transport: nodemailer.createTransport({ host: config.SMTP_HOST, port: config.SMTP_PORT, secure: false, ...TIMEOUTS }) };
  // Only local development may print links and codes, which are credentials, to the log.
  if (config.NODE_ENV !== 'development' && config.NODE_ENV !== 'test') throw new Error('Email is not set up yet. An installation owner can add it under Installation.');
  return { ...brand, from: config.SMTP_FROM, transport: undefined };
}

/** Fails when no email could be sent at all, so that the person who asks for one can be told at once. */
export async function assertEmailReady(repository: Repository): Promise<void> { await mailer(repository); }

export async function sendTestEmail(repository: Repository, to: string): Promise<void> {
  const mail = await mailer(repository);
  if (!mail.transport) throw new Error('No email server is configured.');
  await mail.transport.sendMail({
    from: mail.from, to, subject: `${mail.name}: email is working`, text: `This is a test message from ${mail.name}. Email is set up correctly.`,
    attachments: mail.attachments, html: render(mail, { heading: 'Email is working.', body: `<p>This is a test message from ${escapeHtml(mail.name)}. Email is set up correctly.</p>` }),
  });
}

function header(brand: Brand): string {
  const name = `<p style="font-family:monospace;letter-spacing:.18em;color:${brand.accent};font-size:11px">// ${escapeHtml(brand.name.toUpperCase())}</p>`;
  if (!brand.logo) return name;
  const { width, height } = brand.logo.kind === 'lockup' ? logoSize(brand.logo, 200, 44) : logoSize(brand.logo, 40, 40);
  const plate = brand.logo.plateOnDark ? 'background:#ffffff;padding:8px 12px;border-radius:4px;' : '';
  const image = `<p style="margin:0 0 16px"><img src="cid:${LOGO_CID}" alt="${escapeHtml(brand.name)}" width="${width}" height="${height}" style="${plate}border:0;color:#e3e3e3;font-size:16px"></p>`;
  return brand.logo.kind === 'lockup' ? image : image + name;
}

/** The shared frame. `body` and `note` are HTML, so callers escape what they insert. */
function render(brand: Brand, input: { heading: string; body: string; action?: { label: string; url: string }; note?: string }): string {
  const support = brand.supportEmail ? `<p style="color:#9ca3af;font-size:13px">Need help? <a href="mailto:${escapeHtml(brand.supportEmail)}" style="color:#e3e3e3">${escapeHtml(brand.supportEmail)}</a></p>` : '';
  return `<div style="background:#0a0a0a;color:#e3e3e3;font-family:Arial,sans-serif;padding:40px"><div style="border-top:3px solid ${brand.accent};padding-top:24px;max-width:600px">${header(brand)}<h1 style="font-weight:300;color:white">${escapeHtml(input.heading)}</h1>${input.body}${input.action ? `<p style="margin:32px 0"><a href="${escapeHtml(input.action.url)}" style="background:${brand.accent};color:white;padding:14px 20px;text-decoration:none">${escapeHtml(input.action.label)} →</a></p>` : ''}${input.note ? `<p style="color:#9ca3af;font-size:13px">${input.note}</p>` : ''}${support}</div></div>`;
}

const supportLine = (brand: Brand) => (brand.supportEmail ? `\n\nNeed help? ${brand.supportEmail}` : '');

export async function sendInvitationEmail(repository: Repository, input: { entityId: string; email: string; name: string; agreementTitle: string; inviterName: string; invitationUrl: string; reminder?: string }): Promise<void> {
  const mail = await mailer(repository, input.entityId);
  if (!mail.transport) { console.log(`Invitation for ${input.email}: ${input.invitationUrl}`); return; }
  await mail.transport.sendMail({
    from: mail.from, attachments: mail.attachments, to: input.email, subject: input.reminder ? `Reminder: ${input.agreementTitle} is waiting for your signature` : `${input.inviterName} invited you to review ${input.agreementTitle}`,
    text: `${input.name},\n\n${input.inviterName} invited you to review and, if authorised, sign “${input.agreementTitle}”.${input.reminder ? ' It is waiting for your signature. This new link replaces the earlier one.' : ''}\n\nOpen the secure invitation:\n${input.invitationUrl}\n\nThis link expires in 7 days.${supportLine(mail)}`,
    html: render(mail, {
      heading: input.reminder ? 'An agreement is waiting for your signature.' : 'You’re invited to review an agreement.',
      body: `<p>${escapeHtml(input.name)},</p><p>${escapeHtml(input.inviterName)} invited you to review and, if authorised, sign <strong>${escapeHtml(input.agreementTitle)}</strong>.</p>${input.reminder ? '<p>This new link replaces the earlier one.</p>' : ''}`,
      action: { label: 'Review agreement', url: input.invitationUrl }, note: 'This one-time link expires in 7 days.',
    }),
  });
}

export async function sendNotificationEmail(repository: Repository, input: { entityId: string | null; email: string; subject: string; body: string; actionUrl: string }): Promise<void> {
  const mail = await mailer(repository, input.entityId);
  if (!mail.transport) { console.log(`Notification for ${input.email}: ${input.subject} — ${input.actionUrl}`); return; }
  await mail.transport.sendMail({
    from: mail.from, attachments: mail.attachments, to: input.email, subject: input.subject,
    text: `${input.body}\n\nOpen agreement:\n${input.actionUrl}${supportLine(mail)}`,
    html: render(mail, { heading: input.subject, body: `<p>${escapeHtml(input.body)}</p>`, action: { label: 'Open agreement', url: input.actionUrl } }),
  });
}

/** Tells someone that how they prove who they are has changed, in case it was not them. */
export async function sendSecurityEmail(repository: Repository, input: { entityId: string; email: string; subject: string; body: string }): Promise<void> {
  const mail = await mailer(repository, input.entityId);
  if (!mail.transport) { console.log(`Security notice for ${input.email}: ${input.subject}`); return; }
  await mail.transport.sendMail({ from: mail.from, attachments: mail.attachments, to: input.email, subject: input.subject, text: `${input.body}${supportLine(mail)}`, html: render(mail, { heading: input.subject, body: `<p>${escapeHtml(input.body)}</p>` }) });
}

export async function sendAccessEmail(repository: Repository, input: { entityId: string; email: string; name: string; agreementTitle: string; accessUrl: string }): Promise<void> {
  const mail = await mailer(repository, input.entityId);
  if (!mail.transport) { console.log(`Return access for ${input.email}: ${input.accessUrl}`); return; }
  await mail.transport.sendMail({
    from: mail.from, attachments: mail.attachments, to: input.email, subject: `Return to ${input.agreementTitle}`,
    text: `${input.name},\n\nUse this fresh secure link to continue “${input.agreementTitle}”.\n\n${input.accessUrl}\n\nThis link expires in 15 minutes and can only be used once.${supportLine(mail)}`,
    html: render(mail, {
      heading: 'Continue your agreement.',
      body: `<p>${escapeHtml(input.name)}, use this fresh secure link to return to <strong>${escapeHtml(input.agreementTitle)}</strong>.</p>`,
      action: { label: 'Continue agreement', url: input.accessUrl }, note: 'This link expires in 15 minutes and can only be used once.',
    }),
  });
}

// The inbox spans companies, so its code always carries the product brand.
export async function sendRecipientLoginCode(repository: Repository, input: { email: string; name: string; code: string }): Promise<void> {
  const mail = await mailer(repository);
  if (!mail.transport) { console.log(`Recipient sign-in code for ${input.email}: ${input.code}`); return; }
  await mail.transport.sendMail({
    from: mail.from, attachments: mail.attachments, to: input.email, subject: `${input.code} is your ${mail.name} code`,
    text: `${input.name}, your ${mail.name} sign-in code is ${input.code}. It expires in 10 minutes and can be attempted five times.${supportLine(mail)}`,
    html: render(mail, {
      heading: 'Your agreement inbox',
      body: `<p>Hi ${escapeHtml(input.name)}, enter this one-time code to view agreements assigned to you:</p><div style="margin:28px 0;padding:18px;border:1px solid #343434;font:32px monospace;letter-spacing:10px;text-align:center">${input.code}</div>`,
      note: 'The code expires in 10 minutes and can be attempted five times. If you did not request it, you can ignore this email.',
    }),
  });
}

export async function sendMemberInvitationEmail(repository: Repository, input: { entityId: string; email: string; inviterName: string; entityName: string; invitationUrl: string }): Promise<void> {
  const mail = await mailer(repository, input.entityId);
  if (!mail.transport) { console.log(`Entity invitation for ${input.email}: ${input.invitationUrl}`); return; }
  await mail.transport.sendMail({
    from: mail.from, attachments: mail.attachments, to: input.email, subject: `${input.inviterName} invited you to join ${input.entityName}`,
    text: `${input.inviterName} invited you to work on contracts for ${input.entityName}.\n\nReview and accept the invitation:\n${input.invitationUrl}\n\nSign in with the invited email address. This invitation expires in 7 days.${supportLine(mail)}`,
    html: render(mail, {
      heading: `Join ${input.entityName}.`,
      body: `<p>${escapeHtml(input.inviterName)} invited you to work on contracts for ${escapeHtml(input.entityName)}.</p>`,
      action: { label: 'Review invitation', url: input.invitationUrl }, note: `Sign in with ${escapeHtml(input.email)}. This invitation expires in 7 days.`,
    }),
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]!);
}
