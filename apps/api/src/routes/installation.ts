import { randomUUID } from 'node:crypto';
import type { Hono, MiddlewareHandler } from 'hono';
import {
  AddInstallationOwnerSchema,
  InstallationViewSchema,
  PublicInstallationSchema,
  UpdateInstallationSettingsSchema,
  type InstallationAuditEvent,
  type InstallationSettings,
  type InstallationView,
} from '@bytecrunch/contracts-domain';
import { currentUser, type AuthUser } from '../auth.js';
import { isInstallationOwner, serverOwnerEmails } from '../installation.js';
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
  });
}

// The sign-in page needs the product name before anyone has a session.
export function registerPublicInstallationRoute(app: Hono, repository: Repository): void {
  app.get('/public/installation', async (context) => context.json(PublicInstallationSchema.parse((await repository.getInstallation()).settings)));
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
    const settings = UpdateInstallationSettingsSchema.parse(await context.req.json()); const user = currentUser(context);
    await repository.changeInstallation((current) => {
      const changes = (Object.keys(settings) as Array<keyof InstallationSettings>).filter((field) => current.settings[field] !== settings[field])
        .map((field) => ({ field, before: current.settings[field], after: settings[field] }));
      return changes.length ? { record: { ...current, settings }, event: auditEvent(user, 'settings.updated', changes) } : undefined;
    });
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
