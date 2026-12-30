import { serve } from '@hono/node-server';
import { createApp, migrateTenantAgreements } from './app.js';
import { config } from './config.js';
import { startHourlyChecks } from './hourly-checks.js';
import { MemoryRepository, PostgresRepository } from './repository.js';
import { startEmailWorker } from './email-queue.js';
import { startNotificationWorker } from './notifications.js';
import { startFileRemovalWorker } from './contract-deletion.js';
import { startWebhookWorker } from './webhooks.js';

const repository = config.DATABASE_URL ? new PostgresRepository(config.DATABASE_URL) : new MemoryRepository();
await repository.init();
const migratedAgreements = await migrateTenantAgreements(repository, 'bytecrunch');
if (migratedAgreements) console.log(`Migrated ${migratedAgreements} agreement${migratedAgreements === 1 ? '' : 's'} to resolved party variables.`);
startNotificationWorker(repository);
startEmailWorker(repository);
startHourlyChecks(repository);
startWebhookWorker(repository);
startFileRemovalWorker(repository);

serve({ fetch: createApp(repository).fetch, port: config.PORT }, (info) => {
  console.log(`Bytecrunch Contracts API listening on http://localhost:${info.port} (${repository.kind} storage)`);
});
