import type { InstallationRecord, SigningSettings } from '@bytecrunch/contracts-domain';
import type { AuthUser } from './auth.js';
import { config } from './config.js';

export function serverOwnerEmails(): string[] {
  const emails = config.INSTALLATION_OWNER_EMAILS.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (config.AUTH_MODE === 'dev') emails.push(config.DEV_USER_EMAIL.toLowerCase());
  return [...new Set(emails)];
}

export function serverSigningSettings(): SigningSettings {
  return { sealName: config.PDF_SEAL_NAME, sealLocation: config.PDF_SEAL_LOCATION, sealContact: config.PDF_SEAL_CONTACT, retentionDays: config.ARTIFACT_RETENTION_DAYS };
}

/** What is saved in the app wins over the server's own values. */
export function signingSettings(installation: InstallationRecord): SigningSettings {
  return installation.signing ?? serverSigningSettings();
}

export function isInstallationOwner(user: AuthUser, installation: InstallationRecord): boolean {
  if (!user.platformIdentity || !user.emailVerified) return false;
  const email = user.email.toLowerCase();
  return serverOwnerEmails().includes(email) || installation.owners.some((owner) => owner.email === email);
}
