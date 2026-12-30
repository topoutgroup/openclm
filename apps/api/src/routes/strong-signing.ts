import type { Context, Hono, MiddlewareHandler } from 'hono';
import { generateRegistrationOptions, verifyRegistrationResponse } from '@simplewebauthn/server';
import type { AuthenticatorTransportFuture, RegistrationResponseJSON } from '@simplewebauthn/server';
import { PasskeyCredentialSchema, PasskeyProofSchema, type PasskeyCredential, type PasskeyProof } from '@bytecrunch/contracts-domain';
import { z } from 'zod';
import { canSetUpAuthenticator, currentUser, type AuthUser } from '../auth.js';
import { sendQueued } from '../email-queue.js';
import { isInstallationOwner } from '../installation.js';
import type { Repository } from '../repository.js';
import { acceptPasskeyProof, createPasskeyPrompt, memberPasskeys, newPasskeyChallenge, webauthnOrigin, webauthnRPID } from '../strong-signing.js';

const ProofBodySchema = z.strictObject({ proof: PasskeyProofSchema.optional() });
const RegistrationSchema = z.object({ requestId: z.string().min(1), response: z.looseObject({ id: z.string().min(1), response: z.looseObject({ transports: z.array(z.string()).optional() }) }) });

export function registerStrongSigningRoutes(app: Hono, repository: Repository): void {
  const confirmation = (user: AuthUser) => ({ purpose: 'member_confirmation' as const, accountId: user.id });
  const mine = (user: AuthUser) => memberPasskeys(repository, [user.id], user.tenantId);
  // A company SSO session answers for that company only, so it manages just the passkeys it added.
  const manageable = async (user: AuthUser) => (await mine(user)).filter((item) => user.platformIdentity || item.companySsoEntityId === user.tenantId);
  const shown = ({ id, name, createdAt, lastUsedAt }: PasskeyCredential) => ({ id, name, createdAt, lastUsedAt });
  const signInAgainPath = async (user: AuthUser) => user.authProvider === 'dev' ? null : user.platformIdentity ? '/auth/login' : `/auth/sso/${encodeURIComponent((await repository.getCustomerEntity(user.tenantId))?.slug ?? '')}`;
  const overview = async (user: AuthUser) => ({ passkeys: (await manageable(user)).map(shown), canConfirm: user.strongSignIn || (await mine(user)).length > 0, strongSignIn: user.strongSignIn, canSetUpAuthenticator: user.platformIdentity && canSetUpAuthenticator(), signInAgainPath: await signInAgainPath(user) });
  const proven = async (user: AuthUser, proof: PasskeyProof | undefined) => user.strongSignIn || acceptPasskeyProof(repository, proof, await mine(user), confirmation(user));
  const refuse = (context: Context) => context.json({ error: 'confirmation_required', message: 'Confirm with your passkey, or sign in again with two factors, to change this.' }, 403);
  const notify = (user: AuthUser, email: string, subject: string, body: string) => sendQueued(repository, { kind: 'security', input: { entityId: user.tenantId, email, subject, body } })
    .catch((error: unknown) => console.error('Could not send a security notice:', error instanceof Error ? error.message : error));

  // A token holder could answer with a key made in software, which proves nothing about the person.
  const browserOnly: MiddlewareHandler = async (context, next) => currentUser(context).viaToken
    ? context.json({ error: 'browser_required', message: 'Passkeys and signing rules can only be managed from the app.' }, 403) : next();
  app.use('/v1/passkeys', browserOnly);
  app.use('/v1/passkeys/*', browserOnly);
  app.use('/v1/entity/signing', browserOnly);
  app.use('/v1/entity-members/:membershipId/reset-passkeys', browserOnly);

  app.get('/v1/passkeys', async (context) => context.json(await overview(currentUser(context))));

  // The prompt to answer before changing a security setting; null when two-factor sign-in already covers it.
  app.post('/v1/passkeys/confirm', async (context) => {
    const user = currentUser(context); const credentials = await mine(user);
    return context.json({ prompt: user.strongSignIn || credentials.length === 0 ? null : await createPasskeyPrompt(repository, credentials, confirmation(user)) });
  });

  app.post('/v1/passkeys/options', async (context) => {
    const user = currentUser(context); const { proof } = ProofBodySchema.parse(await context.req.json()); const credentials = await mine(user);
    // The first passkey rests on the sign-in alone. After that, only someone who holds one can add another.
    if (credentials.length > 0 && !(await proven(user, proof))) return refuse(context);
    // A separate user handle, so this does not replace a passkey the same person keeps for the recipient inbox.
    const options = await generateRegistrationOptions({ rpName: (await repository.getInstallation()).settings.productName, rpID: webauthnRPID(), userID: new TextEncoder().encode(`${user.id}:w`), userName: user.email, userDisplayName: user.name, attestationType: 'none', excludeCredentials: credentials.map((item) => ({ id: item.id, transports: item.transports as AuthenticatorTransportFuture[] })), authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' } });
    return context.json({ requestId: await newPasskeyChallenge(repository, { purpose: 'member_registration', accountId: user.id, challenge: options.challenge }), options });
  });

  app.post('/v1/passkeys', async (context) => {
    const user = currentUser(context); const input = RegistrationSchema.parse(await context.req.json()); const challenge = await repository.getPasskeyChallenge(input.requestId);
    const invalid = () => context.json({ error: 'invalid_passkey_registration', message: 'The passkey could not be added. Start again.' }, 400);
    if (!challenge || challenge.accountId !== user.id || challenge.purpose !== 'member_registration' || challenge.status !== 'pending') return invalid();
    const live = new Date(challenge.expiresAt).getTime() > Date.now(); challenge.status = live ? 'accepted' : 'expired'; await repository.savePasskeyChallenge(challenge);
    if (!live) return invalid();
    const verification = await verifyRegistrationResponse({ response: input.response as unknown as RegistrationResponseJSON, expectedChallenge: challenge.challenge, expectedOrigin: webauthnOrigin(), expectedRPID: webauthnRPID(), requireUserVerification: true }).catch(() => undefined);
    if (!verification?.verified || !verification.registrationInfo || await repository.getPasskeyCredential(verification.registrationInfo.credential.id)) return invalid();
    const info = verification.registrationInfo; const createdAt = new Date().toISOString();
    await repository.savePasskeyCredential(PasskeyCredentialSchema.parse({ id: info.credential.id, accountId: user.id, publicKey: Buffer.from(info.credential.publicKey).toString('base64url'), counter: info.credential.counter, transports: input.response.response.transports ?? [], deviceType: info.credentialDeviceType, backedUp: info.credentialBackedUp, name: `Passkey · ${createdAt.slice(0, 10)}`, createdAt, lastUsedAt: null, addedFrom: 'workspace', companySsoEntityId: user.platformIdentity ? null : user.tenantId }));
    await notify(user, user.email, 'A passkey was added to your account', 'A passkey for signing agreements was just added to your account. If this was not you, change your password and tell your company administrator.');
    return context.json(await overview(user), 201);
  });

  app.post('/v1/passkeys/:id/remove', async (context) => {
    const user = currentUser(context); const { proof } = ProofBodySchema.parse(await context.req.json()); const id = context.req.param('id');
    if (!(await manageable(user)).some((item) => item.id === id)) return context.json({ error: 'not_found', message: 'Passkey not found.' }, 404);
    if (!(await proven(user, proof))) return refuse(context);
    await repository.deletePasskeyCredential(id, user.id);
    await notify(user, user.email, 'A passkey was removed from your account', 'A passkey for signing agreements was just removed from your account. If this was not you, change your password and tell your company administrator.');
    return context.json(await overview(user));
  });

  // Both ways need the administrator's own proof: turning it on shows that it works here before
  // others depend on it, and turning it off cannot be done with a stolen password alone.
  app.put('/v1/entity/signing', async (context) => {
    const user = currentUser(context); const input = z.strictObject({ requireStrongSigning: z.boolean(), proof: PasskeyProofSchema.optional() }).parse(await context.req.json());
    if (!(await proven(user, input.proof))) return refuse(context);
    const entity = await repository.getCustomerEntity(user.tenantId); if (!entity) throw new Error('The active customer entity could not be found.');
    const updated = { ...entity, requireStrongSigning: input.requireStrongSigning }; await repository.saveCustomerEntity(updated);
    return context.json(updated);
  });

  // For someone who lost their device. They add a new passkey the next time they sign in.
  app.post('/v1/entity-members/:membershipId/reset-passkeys', async (context) => {
    const user = currentUser(context); const { proof } = ProofBodySchema.parse(await context.req.json()); const membership = await repository.getEntityMembership(context.req.param('membershipId'));
    if (!membership || membership.entityId !== user.tenantId) return context.json({ error: 'not_found', message: 'Entity member not found.' }, 404);
    const elsewhere = (await repository.listEntityMemberships(membership.accountId)).some((item) => item.entityId !== user.tenantId && item.status === 'active');
    if (elsewhere && !isInstallationOwner(user, await repository.getInstallation())) return context.json({ error: 'forbidden', message: 'This person also belongs to another company, so only an installation owner can reset their passkeys.' }, 403);
    if (!(await proven(user, proof))) return refuse(context);
    const credentials = await memberPasskeys(repository, [membership.accountId], user.tenantId);
    for (const item of credentials) await repository.deletePasskeyCredential(item.id, item.accountId);
    const account = await repository.getAccount(membership.accountId);
    if (account && credentials.length) await notify(user, account.email, 'Your passkeys were reset', 'An administrator removed your passkeys for signing agreements. Sign in and add a new one under Settings, Signing.');
    return context.json({ removed: credentials.length });
  });
}
