import type { AuthUser } from './auth.js';

type SessionIdentity = Pick<AuthUser, 'platformIdentity' | 'tenantId' | 'authIssuer'>;

// Company administrators control their own SSO provider, so everything it says,
// including the email address and issuer, is only trustworthy inside that
// company. These helpers keep such a session there. Sessions from the
// deployment's own identity provider are not limited.

export function sessionCanReachEntity(session: SessionIdentity, entityId: string): boolean {
  return session.platformIdentity || session.tenantId === entityId;
}

// Without the company prefix, a company could set its issuer to the platform's
// (or another company's) and claim that provider's identity records.
export function identityIssuerKey(session: SessionIdentity): string {
  return session.platformIdentity ? session.authIssuer : `company-sso:${session.tenantId}:${session.authIssuer}`;
}
