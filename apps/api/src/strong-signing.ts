import { randomUUID } from 'node:crypto';
import { generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, AuthenticatorTransportFuture } from '@simplewebauthn/server';
import { PasskeyChallengeSchema, type Agreement, type Participant, type PasskeyChallenge, type PasskeyCredential, type PasskeyProof } from '@bytecrunch/contracts-domain';
import type { AuthUser } from './auth.js';
import { config } from './config.js';
import type { Repository } from './repository.js';

export function webauthnOrigin(): string { return new URL(config.WEBAUTHN_ORIGIN ?? config.WEB_URL).origin; }
export function webauthnRPID(): string { return config.WEBAUTHN_RP_ID ?? new URL(config.WEB_URL).hostname; }

type Prompt = { purpose: 'member_confirmation' | 'signing'; accountId: string | null; signing?: PasskeyChallenge['signing'] };

export async function newPasskeyChallenge(repository: Repository, input: { purpose: PasskeyChallenge['purpose']; accountId: string | null; challenge: string; signing?: PasskeyChallenge['signing'] }): Promise<string> {
  const challenge = PasskeyChallengeSchema.parse({ id: `passkey_challenge_${randomUUID()}`, status: 'pending', attempts: 0, expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(), createdAt: new Date().toISOString(), ...input });
  await repository.createPasskeyChallenge(challenge);
  return challenge.id;
}

export async function createPasskeyPrompt(repository: Repository, credentials: PasskeyCredential[], prompt: Prompt) {
  const options = await generateAuthenticationOptions({ rpID: webauthnRPID(), userVerification: 'required', allowCredentials: credentials.map((item) => ({ id: item.id, transports: item.transports as AuthenticatorTransportFuture[] })) });
  return { requestId: await newPasskeyChallenge(repository, { ...prompt, challenge: options.challenge }), options };
}

/** Accepts one answer to one prompt, from one of `credentials`, for exactly what the prompt was for. */
export async function acceptPasskeyProof(repository: Repository, proof: PasskeyProof | undefined, credentials: PasskeyCredential[], prompt: Prompt): Promise<boolean> {
  const challenge = proof && await repository.getPasskeyChallenge(proof.requestId); const credential = proof && credentials.find((item) => item.id === proof.response.id);
  if (!proof || !challenge || !credential || challenge.status !== 'pending' || challenge.purpose !== prompt.purpose || challenge.accountId !== prompt.accountId) return false;
  const bound = challenge.signing; const wanted = prompt.signing ?? null;
  if (bound?.agreementId !== wanted?.agreementId || bound?.participantId !== wanted?.participantId || bound?.revision !== wanted?.revision || bound?.contentSha256 !== wanted?.contentSha256) return false;
  // Used up before it is checked, so one answer cannot be tried twice.
  const live = new Date(challenge.expiresAt).getTime() > Date.now(); challenge.status = live ? 'accepted' : 'expired'; await repository.savePasskeyChallenge(challenge);
  if (!live) return false;
  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({ response: proof.response as unknown as AuthenticationResponseJSON, expectedChallenge: challenge.challenge, expectedOrigin: webauthnOrigin(), expectedRPID: webauthnRPID(), credential: { id: credential.id, publicKey: Buffer.from(credential.publicKey, 'base64url'), counter: credential.counter, transports: credential.transports as AuthenticatorTransportFuture[] }, requireUserVerification: true });
    if (!verified) return false;
    await repository.savePasskeyCredential({ ...credential, counter: authenticationInfo.newCounter, deviceType: authenticationInfo.credentialDeviceType, backedUp: authenticationInfo.credentialBackedUp, lastUsedAt: new Date().toISOString() });
    return true;
  } catch { return false; }
}

/** The passkeys that count for this company: added from a workspace, by the platform sign-in or this company's own. */
export async function memberPasskeys(repository: Repository, accountIds: string[], entityId: string): Promise<PasskeyCredential[]> {
  const all = await Promise.all([...new Set(accountIds)].map((id) => repository.listPasskeyCredentials(id)));
  return all.flat().filter((item) => item.addedFrom === 'workspace' && (item.companySsoEntityId === null || item.companySsoEntityId === entityId));
}

type Signer = { agreement: Agreement; participant: Participant } & ({ user: AuthUser; accountId?: undefined } | { user?: undefined; accountId: string | undefined });

/**
 * Members only: the company that owns the agreement decides for its own people. Someone who
 * opened an emailed link is matched by address too, so a member cannot sign that way instead.
 */
async function signerAccounts(repository: Repository, { agreement, participant, user, accountId }: Signer): Promise<string[]> {
  if (!(await repository.getCustomerEntity(agreement.tenantId))?.requireStrongSigning) return [];
  if (user) return [user.id];
  const members = (await repository.listEntityMembers(agreement.tenantId)).filter((item) => item.status === 'active');
  const accounts = await Promise.all(members.map((item) => repository.getAccount(item.accountId)));
  return accounts.flatMap((account) => account && (account.id === accountId || account.id === participant.personId || account.email.toLowerCase() === participant.email.toLowerCase()) ? [account.id] : []);
}

const signingPrompt = ({ agreement, participant }: Signer): Prompt => ({ purpose: 'signing', accountId: null, signing: { agreementId: agreement.id, participantId: participant.id, revision: agreement.revision, contentSha256: agreement.contentSha256 } });

/** Tells the signing screen what to ask for. */
export async function createSigningPrompt(repository: Repository, signer: Signer) {
  const accounts = await signerAccounts(repository, signer);
  if (accounts.length === 0 || signer.user?.strongSignIn) return { required: false, hasPasskey: false, prompt: null };
  const credentials = await memberPasskeys(repository, accounts, signer.agreement.tenantId);
  return { required: true, hasPasskey: credentials.length > 0, prompt: credentials.length ? await createPasskeyPrompt(repository, credentials, signingPrompt(signer)) : null };
}

export async function confirmSigner(repository: Repository, signer: Signer & { proof: PasskeyProof | undefined }): Promise<{ passkey: boolean; refusal?: { error: string; message: string } }> {
  const accounts = await signerAccounts(repository, signer);
  if (accounts.length === 0 || signer.user?.strongSignIn) return { passkey: false };
  const credentials = await memberPasskeys(repository, accounts, signer.agreement.tenantId);
  if (await acceptPasskeyProof(repository, signer.proof, credentials, signingPrompt(signer))) return { passkey: true };
  return { passkey: false, refusal: { error: 'strong_signing_required', message: credentials.length
    ? 'Your company requires a passkey to sign. Confirm with your passkey and try again.'
    : 'Your company requires a passkey or two-factor sign-in to sign. Sign in to your workspace and add a passkey under Settings, Signing.' } };
}
