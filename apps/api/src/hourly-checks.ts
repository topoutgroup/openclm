import { queueDateReminders } from './date-reminders.js';
import { queueSignerReminders } from './signer-reminders.js';
import type { Repository } from './repository.js';

/**
 * Work that looks for something due, such as a reminder. Each check runs at start-up and every hour, on every API
 * instance, so it must be safe to run again: give what it queues an id that follows from what it is about.
 */
export const hourlyChecks: ReadonlyArray<{ name: string; run: (repository: Repository) => Promise<unknown> }> = [
  { name: 'Date reminders', run: (repository) => queueDateReminders(repository) },
  { name: 'Signature reminders', run: (repository) => queueSignerReminders(repository) },
];

export function startHourlyChecks(repository: Repository, checks = hourlyChecks): () => void {
  const run = () => { for (const check of checks) void check.run(repository).catch((error: unknown) => console.error(`${check.name} failed`, error)); };
  run(); const timer = setInterval(run, 3_600_000); timer.unref(); return () => clearInterval(timer);
}
