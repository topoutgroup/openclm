import { startAuthentication, startRegistration, WebAuthnError, type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import type { PasskeyProof } from '@bytecrunch/contracts-domain';
import { api, type PasskeyOverview, type PasskeyPrompt } from './api';

function explain(cause: unknown): Error {
  if (cause instanceof WebAuthnError && cause.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') return new Error('This device already has a passkey for your account.');
  if (cause instanceof Error && cause.name === 'NotAllowedError') return new Error('The passkey prompt was closed or timed out. Try again.');
  return cause instanceof Error ? cause : new Error('The passkey could not be used.');
}

export async function answerPasskeyPrompt({ requestId, options }: PasskeyPrompt): Promise<PasskeyProof> {
  try { return { requestId, response: { ...await startAuthentication({ optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON }) } }; }
  catch (cause) { throw explain(cause); }
}

/** Proves who is asking before a security change. Undefined when nothing more is needed or possible. */
export async function confirmItsMe(): Promise<PasskeyProof | undefined> {
  const { prompt } = await api.passkeyConfirmation();
  return prompt ? answerPasskeyPrompt(prompt) : undefined;
}

export async function addPasskey(): Promise<PasskeyOverview> {
  const { requestId, options } = await api.passkeyOptions(await confirmItsMe());
  let response;
  try { response = await startRegistration({ optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON }); }
  catch (cause) { throw explain(cause); }
  return api.addPasskey(requestId, response);
}
