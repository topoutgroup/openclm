import { randomUUID } from 'node:crypto';
import type { Hono, MiddlewareHandler } from 'hono';
import {
  AddInstallationOwnerSchema,
  InstallationViewSchema,
  PublicInstallationSchema,
  SigningSettingsSchema,
  UpdateEmailSettingsSchema,
  UpdateInstallationSettingsSchema,
  type InstallationAuditEvent,
  type InstallationSettings,
  type InstallationView,
  type SigningSettings,
} from '@bytecrunch/contracts-domain';
import { currentUser, type AuthUser } from '../auth.js';
import { config } from '../config.js';
import { sendTestEmail } from '../email.js';
import { encryptSecrets } from '../integration-plugins.js';
import { isInstallationOwner, serverOwnerEmails, serverSigningSettings, signingSettings } from '../installation.js';
import type { Repository } from '../repository.js';

const HISTORY_LIMIT = 50;

function auditEvent(user: AuthUser, type: InstallationAuditEvent['type'], changes: InstallationAuditEvent['changes']): InstallationAuditEvent {
  return { id: `installation_event_${randomUUID()}`, type, actorAccountId: user.id, actorEmail: user.email.toLowerCase(), changes, createdAt: new Date().toISOString() };
}

async function installationView(repository: Repository): Promise<InstallationView> {
  const [record, history] = await Promise.all([repository.getInstallation(), repository.listInstallationAuditEvents(HISTORY_LIMIT)]);
  const serverOwners = serverOwnerEmails();
  return InstallationViewSchema.parse({
    settings: record.settings,
    owners: [
      ...serverOwners.map((email) => ({ email, source: 'server', addedBy: null, addedAt: null })),
      ...record.owners.filter((owner) => !serverOwners.includes(owner.email)).map((owner) => ({ ...owner, source: 'app' })),
    ],
    history,
    email: record.email ? { host: record.email.host, port: record.email.port, security: record.email.security, username: record.email.username, from: record.email.from, passwordSet: Boolean(record.email.passwordCiphertext) } : null,
    emailFromServer: !record.email && Boolean(config.SMTP_HOST),
    serverEmail: config.SMTP_HOST ? { host: config.SMTP_HOST, port: config.SMTP_PORT, from: config.SMTP_FROM } : null,
    signing: record.signing,
    serverSigning: serverSigningSettings(),
    setupCompletedAt: record.setupCompletedAt,
  });
}

// The sign-in page needs the product name before anyone has a session.
export function registerPublicInstallationRoute(app: Hono, repository: Repository): void {
  app.get('/public/installation', async (context) => {
    // The identity provider's sign-in page, on another address, shows this brand too. It is public, so any
    // page may read it, but never with someone's session.
    if (context.req.header('origin') !== new URL(config.WEB_URL).origin) {
      context.header('access-control-allow-origin', '*'); context.header('access-control-allow-credentials', undefined);
    }
    return context.json(PublicInstallationSchema.parse({ ...(await repository.getInstallation()).settings, environment: config.NODE_ENV }));
  });
}

export function registerInstallationRoutes(app: Hono, repository: Repository): void {
  const ownerOnly: MiddlewareHandler = async (context, next) => {
    if (!isInstallationOwner(currentUser(context), await repository.getInstallation())) return context.json({ error: 'forbidden', message: 'Only an installation owner can manage installation settings.' }, 403);
    return next();
  };
  app.use('/v1/installation', ownerOnly);
  app.use('/v1/installation/*', ownerOnly);

  app.get('/v1/installation', async (context) => context.json(await installationView(repository)));

  app.put('/v1/installation/settings', async (context) => {
    const input = UpdateInstallationSettingsSchema.parse(await context.req.json()); const user = currentUser(context);
    await repository.changeInstallation((current) => {
      const provided = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<InstallationSettings>;
      const settings: InstallationSettings = { ...current.settings, ...provided };
      // Images are noted, not copied, into the history.
      const shown = (field: keyof InstallationSettings, value: string | null) => (field.endsWith('DataUrl') && value ? 'an image' : value);
      const changes = (Object.keys(settings) as Array<keyof InstallationSettings>).filter((field) => current.settings[field] !== settings[field])
        .map((field) => ({ field, before: shown(field, current.settings[field]), after: shown(field, settings[field]) }));
      return changes.length ? { record: { ...current, settings }, event: auditEvent(user, 'settings.updated', changes) } : undefined;
    });
    return context.json(await installationView(repository));
  });

  app.put('/v1/installation/email', async (context) => {
    const { password, ...input } = UpdateEmailSettingsSchema.parse(await context.req.json()); const user = currentUser(context);
    await repository.changeInstallation((current) => {
      // A saved password is only reused for the same server and account, so it cannot be redirected elsewhere,
      // and never carried over to an unprotected connection.
      const unprotected = input.security === 'none' && current.email?.security !== 'none';
      const keep = current.email && current.email.host === input.host && current.email.username === input.username && !unprotected ? current.email.passwordCiphertext : null;
      const passwordCiphertext = password ? encryptSecrets({ password }) : keep;
      if (input.username && !passwordCiphertext) throw new Error('Enter the password for this email account.');
      const text = (value: string | number | undefined) => (value === undefined || value === '' ? null : String(value));
      const changes = (['host', 'port', 'security', 'username', 'from'] as const)
        .filter((field) => current.email?.[field] !== input[field] && (current.email || input[field] !== ''))
        .map((field) => ({ field: `email.${field}`, before: text(current.email?.[field]), after: text(input[field]) }));
      // The history says that the password changed, never what it is.
      if (password || (keep === null && current.email?.passwordCiphertext)) changes.push({ field: 'email.password', before: null, after: password ? 'set' : null });
      return changes.length ? { record: { ...current, email: { ...input, passwordCiphertext } }, event: auditEvent(user, 'email.updated', changes) } : undefined;
    });
    return context.json(await installationView(repository));
  });

  app.delete('/v1/installation/email', async (context) => {
    const user = currentUser(context);
    await repository.changeInstallation((current) => current.email
      ? { record: { ...current, email: null }, event: auditEvent(user, 'email.updated', [{ field: 'email', before: current.email.host, after: null }]) }
      : undefined);
    return context.json(await installationView(repository));
  });

  // Applies to documents sealed and files stored from now on; nothing already stored is touched.
  const saveSigning = async (user: AuthUser, next: SigningSettings | null) => repository.changeInstallation((current) => {
    const before = signingSettings(current); const after = signingSettings({ ...current, signing: next });
    const changes = (Object.keys(after) as Array<keyof SigningSettings>).filter((field) => before[field] !== after[field])
      .map((field) => ({ field: `signing.${field}`, before: String(before[field]) || null, after: String(after[field]) || null }));
    if (!changes.length && Boolean(current.signing) === Boolean(next)) return undefined;
    // Saving the server's own values still matters: it stops following the server.
    if (!changes.length) changes.push({ field: 'signing', before: current.signing ? 'app' : 'server', after: next ? 'app' : 'server' });
    return { record: { ...current, signing: next }, event: auditEvent(user, 'signing.updated', changes) };
  });
  app.put('/v1/installation/signing', async (context) => {
    await saveSigning(currentUser(context), SigningSettingsSchema.parse(await context.req.json()));
    return context.json(await installationView(repository));
  });
  app.delete('/v1/installation/signing', async (context) => {
    await saveSigning(currentUser(context), null);
    return context.json(await installationView(repository));
  });

  // Only ever to the person asking, so this cannot be used to mail anyone else.
  app.post('/v1/installation/email/test', async (context) => {
    const { email } = currentUser(context);
    try { await sendTestEmail(repository, email); } catch (error) {
      return context.json({ error: 'email_failed', message: `Could not send: ${error instanceof Error ? error.message : 'unknown error'}` }, 409);
    }
    return context.json({ sentTo: email });
  });

  app.post('/v1/installation/setup/complete', async (context) => {
    const user = currentUser(context);
    await repository.changeInstallation((current) => current.setupCompletedAt ? undefined
      : { record: { ...current, setupCompletedAt: new Date().toISOString() }, event: auditEvent(user, 'setup.completed', []) });
    return context.json(await installationView(repository));
  });

  app.post('/v1/installation/owners', async (context) => {
    const { email } = AddInstallationOwnerSchema.parse(await context.req.json()); const user = currentUser(context);
    await repository.changeInstallation((current) => {
      if (serverOwnerEmails().includes(email) || current.owners.some((owner) => owner.email === email)) return undefined;
      const event = auditEvent(user, 'owner.added', [{ field: 'owner', before: null, after: email }]);
      return { record: { ...current, owners: [...current.owners, { email, addedBy: event.actorEmail, addedAt: event.createdAt }] }, event };
    });
    return context.json(await installationView(repository), 201);
  });

  app.delete('/v1/installation/owners/:email', async (context) => {
    const email = context.req.param('email').toLowerCase(); const user = currentUser(context);
    if (serverOwnerEmails().includes(email)) return context.json({ error: 'server_owner', message: 'This owner is set on the server. Remove them from INSTALLATION_OWNER_EMAILS instead.' }, 409);
    await repository.changeInstallation((current) => {
      const owners = current.owners.filter((owner) => owner.email !== email);
      if (owners.length === current.owners.length) return undefined;
      if (owners.length + serverOwnerEmails().length === 0) throw new Error('Add another owner before removing the last one.');
      return { record: { ...current, owners }, event: auditEvent(user, 'owner.removed', [{ field: 'owner', before: email, after: null }]) };
    });
    return context.json(await installationView(repository));
  });
}
