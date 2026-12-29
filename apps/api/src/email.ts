import nodemailer from 'nodemailer';
import type { StoredEmailSettings } from '@bytecrunch/contracts-domain';
import { config } from './config.js';
import { decryptSecrets } from './integration-plugins.js';
import type { Repository } from './repository.js';

const TIMEOUTS = { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 };

function savedTransport(settings: StoredEmailSettings) {
  const password = settings.passwordCiphertext ? decryptSecrets(settings.passwordCiphertext).password : undefined;
  return nodemailer.createTransport({
    host: settings.host, port: settings.port, ...TIMEOUTS,
    secure: settings.security === 'tls', requireTLS: settings.security === 'starttls', ignoreTLS: settings.security === 'none',
    ...(settings.username ? { auth: { user: settings.username, pass: password ?? '' } } : {}),
  });
}

/** Settings saved in the app win over the server's SMTP variables. */
async function mailer(repository: Repository) {
  const { settings, email } = await repository.getInstallation();
  const brand = { name: settings.productName, accent: settings.accentColor };
  if (email) return { ...brand, from: email.from, transport: savedTransport(email) };
  if (config.SMTP_HOST) return { ...brand, from: config.SMTP_FROM, transport: nodemailer.createTransport({ host: config.SMTP_HOST, port: config.SMTP_PORT, secure: false, ...TIMEOUTS }) };
  // Only local development may print links and codes, which are credentials, to the log.
  if (config.NODE_ENV !== 'development' && config.NODE_ENV !== 'test') throw new Error('Email is not set up yet. An installation owner can add it under Installation.');
  return { ...brand, from: config.SMTP_FROM, transport: undefined };
}

export async function sendTestEmail(repository: Repository, to: string): Promise<void> {
  const mail = await mailer(repository);
  if (!mail.transport) throw new Error('No email server is configured.');
  await mail.transport.sendMail({ from: mail.from, to, subject: `${mail.name}: email is working`, text: `This is a test message from ${mail.name}. Email is set up correctly.` });
}

export async function sendInvitationEmail(repository: Repository, input: { email: string; name: string; agreementTitle: string; inviterName: string; invitationUrl: string }): Promise<void> {
  const mail = await mailer(repository);
  if (!mail.transport) { console.log(`Invitation for ${input.email}: ${input.invitationUrl}`); return; }
  await mail.transport.sendMail({
    from: config.SMTP_FROM,
    to: input.email,
    subject: `${input.inviterName} invited you to review ${input.agreementTitle}`,
    text: `${input.name},\n\n${input.inviterName} invited you to review and, if authorised, sign “${input.agreementTitle}”.\n\nOpen the secure invitation:\n${input.invitationUrl}\n\nThis link expires in 7 days.`,
    html: `<div style="background:#0a0a0a;color:#e3e3e3;font-family:Arial,sans-serif;padding:40px"><div style="border-top:3px solid ${mail.accent};padding-top:24px;max-width:600px"><p style="font-family:monospace;letter-spacing:.18em;color:${mail.accent};font-size:11px">// ${escapeHtml(mail.name.toUpperCase())}</p><h1 style="font-weight:300;color:white">You’re invited to review an agreement.</h1><p>${escapeHtml(input.name)},</p><p>${escapeHtml(input.inviterName)} invited you to review and, if authorised, sign <strong>${escapeHtml(input.agreementTitle)}</strong>.</p><p style="margin:32px 0"><a href="${input.invitationUrl}" style="background:${mail.accent};color:white;padding:14px 20px;text-decoration:none">Review agreement →</a></p><p style="color:#9ca3af;font-size:13px">This one-time link expires in 7 days.</p></div></div>`,
  });
}

export async function sendNotificationEmail(repository: Repository, input: { email: string; subject: string; body: string; actionUrl: string }): Promise<void> {
  const mail = await mailer(repository);
  if (!mail.transport) { console.log(`Notification for ${input.email}: ${input.subject} — ${input.actionUrl}`); return; }
  await mail.transport.sendMail({ from: mail.from, to: input.email, subject: input.subject,
    text: `${input.body}\n\nOpen agreement:\n${input.actionUrl}`,
    html: `<div style="background:#0a0a0a;color:#e3e3e3;font-family:Arial,sans-serif;padding:40px"><div style="border-top:3px solid ${mail.accent};padding-top:24px;max-width:600px"><p style="font-family:monospace;letter-spacing:.18em;color:${mail.accent};font-size:11px">// ${escapeHtml(mail.name.toUpperCase())}</p><h1 style="font-weight:300;color:white">${escapeHtml(input.subject)}</h1><p>${escapeHtml(input.body)}</p><p style="margin:32px 0"><a href="${input.actionUrl}" style="background:${mail.accent};color:white;padding:14px 20px;text-decoration:none">Open agreement →</a></p></div></div>`,
  });
}

export async function sendAccessEmail(repository: Repository, input: { email: string; name: string; agreementTitle: string; accessUrl: string }): Promise<void> {
  const mail = await mailer(repository);
  if (!mail.transport) { console.log(`Return access for ${input.email}: ${input.accessUrl}`); return; }
  await mail.transport.sendMail({
    from: mail.from, to: input.email, subject: `Return to ${input.agreementTitle}`,
    text: `${input.name},\n\nUse this fresh secure link to continue “${input.agreementTitle}”.\n\n${input.accessUrl}\n\nThis link expires in 15 minutes and can only be used once.`,
    html: `<div style="background:#0a0a0a;color:#e3e3e3;font-family:Arial,sans-serif;padding:40px"><div style="border-top:3px solid ${mail.accent};padding-top:24px;max-width:600px"><p style="font-family:monospace;letter-spacing:.18em;color:${mail.accent};font-size:11px">// ${escapeHtml(mail.name.toUpperCase())}</p><h1 style="font-weight:300;color:white">Continue your agreement.</h1><p>${escapeHtml(input.name)}, use this fresh secure link to return to <strong>${escapeHtml(input.agreementTitle)}</strong>.</p><p style="margin:32px 0"><a href="${input.accessUrl}" style="background:${mail.accent};color:white;padding:14px 20px;text-decoration:none">Continue agreement →</a></p><p style="color:#9ca3af;font-size:13px">This link expires in 15 minutes and can only be used once.</p></div></div>`,
  });
}

export async function sendRecipientLoginCode(repository: Repository, input: { email: string; name: string; code: string }): Promise<void> {
  const mail = await mailer(repository);
  if (!mail.transport) { console.log(`Recipient sign-in code for ${input.email}: ${input.code}`); return; }
  await mail.transport.sendMail({ from: mail.from, to: input.email, subject: `${input.code} is your ${mail.name} code`,
    text: `${input.name}, your ${mail.name} sign-in code is ${input.code}. It expires in 10 minutes and can be attempted five times.`,
    html: `<div style="font-family:Arial,sans-serif;background:#0e0e0e;color:#f4f1ea;padding:32px"><p style="color:${mail.accent};font-family:monospace">// SECURE SIGN IN</p><h1 style="font-size:28px">Your agreement inbox</h1><p>Hi ${escapeHtml(input.name)}, enter this one-time code to view agreements assigned to you:</p><div style="margin:28px 0;padding:18px;border:1px solid #343434;font:32px monospace;letter-spacing:10px;text-align:center">${input.code}</div><p style="color:#aaa">The code expires in 10 minutes and can be attempted five times. If you did not request it, you can ignore this email.</p></div>`,
  });
}

export async function sendMemberInvitationEmail(repository: Repository, input: { email: string; inviterName: string; entityName: string; invitationUrl: string }): Promise<void> {
  const mail = await mailer(repository);
  if (!mail.transport) { console.log(`Entity invitation for ${input.email}: ${input.invitationUrl}`); return; }
  await mail.transport.sendMail({
    from: mail.from, to: input.email, subject: `${input.inviterName} invited you to join ${input.entityName}`,
    text: `${input.inviterName} invited you to work on contracts for ${input.entityName}.\n\nReview and accept the invitation:\n${input.invitationUrl}\n\nSign in with the invited email address. This invitation expires in 7 days.`,
    html: `<div style="background:#0a0a0a;color:#e3e3e3;font-family:Arial,sans-serif;padding:40px"><div style="border-top:3px solid ${mail.accent};padding-top:24px;max-width:600px"><p style="font-family:monospace;letter-spacing:.18em;color:${mail.accent};font-size:11px">// ${escapeHtml(mail.name.toUpperCase())}</p><h1 style="font-weight:300;color:white">Join ${escapeHtml(input.entityName)}.</h1><p>${escapeHtml(input.inviterName)} invited you to work on contracts for this customer entity.</p><p style="margin:32px 0"><a href="${input.invitationUrl}" style="background:${mail.accent};color:white;padding:14px 20px;text-decoration:none">Review invitation →</a></p><p style="color:#9ca3af;font-size:13px">Sign in with ${escapeHtml(input.email)}. This invitation expires in 7 days.</p></div></div>`,
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]!);
}
