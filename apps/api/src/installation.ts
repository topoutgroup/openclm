import type { InstallationRecord } from '@bytecrunch/contracts-domain';
import type { AuthUser } from './auth.js';
import { config } from './config.js';

export function serverOwnerEmails(): string[] {
  const emails = config.INSTALLATION_OWNER_EMAILS.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (config.AUTH_MODE === 'dev') emails.push(config.DEV_USER_EMAIL.toLowerCase());
  return [...new Set(emails)];
}

export function isInstallationOwner(user: AuthUser, installation: InstallationRecord): boolean {
  if (!user.platformIdentity || !user.emailVerified) return false;
  const email = user.email.toLowerCase();
  return serverOwnerEmails().includes(email) || installation.owners.some((owner) => owner.email === email);
}
