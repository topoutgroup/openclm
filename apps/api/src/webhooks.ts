import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import {
  AgreementAuditEventSchema,
  SignatureEvidenceSchema,
  WebhookDeliverySchema,
  WebhookEndpointSchema,
  type Agreement,
} from "@bytecrunch/contracts-domain";
import { config } from "./config.js";
import { decryptSecrets, encryptSecrets } from "./integration-plugins.js";
import type { Repository, WebhookEndpoint } from "./repository.js";

const now = () => new Date().toISOString();

// Each endpoint has its own secret. With one shared by the whole installation, a company
// that could verify its own events could also forge them for every other company.
export function newWebhookSecret() {
  const signingSecret = `whsec_${randomBytes(32).toString("base64url")}`;
  return { signingSecret, secretCiphertext: encryptSecrets({ signingSecret }) };
}

const signingSecretOf = (endpoint: WebhookEndpoint) =>
  endpoint.secretCiphertext ? decryptSecrets(endpoint.secretCiphertext).signingSecret! : config.WEBHOOK_SIGNING_SECRET;

export const publicWebhook = (endpoint: WebhookEndpoint) =>
  WebhookEndpointSchema.parse({ ...endpoint, enabled: endpoint.enabled !== false, hasOwnSecret: Boolean(endpoint.secretCiphertext) });

function newDelivery(endpoint: WebhookEndpoint, event: { id: string; type: string; createdAt: string }, payload: string) {
  return WebhookDeliverySchema.parse({
    id: `whd_${randomUUID()}`, tenantId: endpoint.tenantId, endpointId: endpoint.id, eventId: event.id, eventType: event.type,
    url: endpoint.url, payload, status: "pending", attempts: 0, nextAttemptAt: event.createdAt,
    responseStatus: null, lastError: null, createdAt: event.createdAt, deliveredAt: null,
  });
}

export async function queueTestEvent(repository: Repository, endpoint: WebhookEndpoint) {
  const event = { id: `evt_${randomUUID()}`, type: "webhook.test", createdAt: now(), tenantId: endpoint.tenantId, data: { message: "This is a test event." } };
  const delivery = newDelivery(endpoint, event, JSON.stringify(event));
  await repository.createWebhookDeliveries([delivery]);
  return delivery;
}

function evidenceId(providerSignatureId: string | null, participantId: string, signedAt: string, contentSha256: string, event: 'active' | 'invalidated'): string {
  return `sigev_${createHash('sha256').update(`${providerSignatureId ?? 'unattributed'}:${participantId}:${signedAt}:${contentSha256}:${event}`).digest('hex')}`;
}

function signatureEvidence(agreement: Agreement) {
  const records = agreement.participants.flatMap((participant) => participant.signature ? [SignatureEvidenceSchema.parse({
    id: evidenceId(participant.signature.providerSignatureId, participant.id, participant.signature.signedAt, participant.signature.signedContentSha256, 'active'),
    tenantId: agreement.tenantId, agreementId: agreement.id, participantId: participant.id, personId: participant.personId,
    partyId: participant.partyId, revision: agreement.revision, contentSha256: participant.signature.signedContentSha256,
    status: 'active', signature: participant.signature, supersedesEvidenceId: null, invalidatedAt: null, invalidatedByParticipantId: null,
    invalidationReason: null, createdAt: participant.signature.signedAt,
  })] : []);
  for (const invalidated of agreement.invalidatedSignatures) {
    const participant = agreement.participants.find((item) => item.id === invalidated.participantId);
    records.push(SignatureEvidenceSchema.parse({
      id: evidenceId(invalidated.signature.providerSignatureId, invalidated.participantId, invalidated.signature.signedAt, invalidated.signature.signedContentSha256, 'invalidated'),
      tenantId: agreement.tenantId, agreementId: agreement.id, participantId: invalidated.participantId,
      personId: participant?.personId ?? null, partyId: participant?.partyId ?? null, revision: agreement.revision,
      contentSha256: invalidated.signature.signedContentSha256, status: 'invalidated', signature: invalidated.signature,
      supersedesEvidenceId: evidenceId(invalidated.signature.providerSignatureId, invalidated.participantId, invalidated.signature.signedAt, invalidated.signature.signedContentSha256, 'active'),
      invalidatedAt: invalidated.invalidatedAt, invalidatedByParticipantId: invalidated.invalidatedByParticipantId,
      invalidationReason: invalidated.reason, createdAt: invalidated.signature.signedAt,
    }));
  }
  return records;
}

const internalNetworks = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
] as const)
  internalNetworks.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["::", 127],
  ["fc00::", 7],
  ["fe80::", 10],
] as const)
  internalNetworks.addSubnet(network, prefix, "ipv6");

// IPv4 addresses written as IPv6 (::ffff:a.b.c.d) match the IPv4 rules.
export function isPrivateAddress(address: string): boolean {
  return internalNetworks.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

export async function assertExternalUrlAllowed(value: string, label = "External endpoint"): Promise<void> {
  if (config.NODE_ENV !== "production") return;
  const url = new URL(value);
  if (url.protocol !== "https:")
    throw new Error(`${label} must use HTTPS in production.`);
  const hostname = url.hostname.toLowerCase();
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  )
    throw new Error(`${label} cannot target local or internal hosts.`);
  const addresses = isIP(hostname)
    ? [{ address: hostname }]
    : await lookup(hostname, { all: true, verbatim: true });
  if (
    addresses.length === 0 ||
    addresses.some((item) => isPrivateAddress(item.address))
  )
    throw new Error(
      `${label} must resolve only to public network addresses.`,
    );
}

export async function assertWebhookUrlAllowed(value: string): Promise<void> {
  return assertExternalUrlAllowed(value, "Webhook endpoint");
}

export async function emitAgreementEvent(
  repository: Repository,
  type: string,
  agreement: Agreement,
  internal: { actorName?: string; detail?: string } = {},
): Promise<void> {
  const eventId = `evt_${randomUUID()}`;
  const createdAt = now();
  const event = {
    id: eventId,
    type,
    createdAt,
    tenantId: agreement.tenantId,
    data: {
      agreementId: agreement.id,
      externalId: agreement.externalId,
      templateKey: agreement.templateKey,
      templateVersion: agreement.templateVersion,
      status: agreement.status,
      contentSha256: agreement.contentSha256,
      executedAt: agreement.executedAt,
      personIds: agreement.participants
        .map((participant) => participant.personId)
        .filter(Boolean),
      integration: agreement.integrationContext,
      metadata: agreement.metadata,
    },
  };
  const payload = JSON.stringify(event);
  const auditEvent = AgreementAuditEventSchema.parse({
      id: eventId,
      tenantId: agreement.tenantId,
      agreementId: agreement.id,
      type,
      revision: agreement.revision,
      status: agreement.status,
      contentSha256: agreement.contentSha256,
      eventSha256: createHash("sha256").update(payload).digest("hex"),
      createdAt,
      ...internal,
  });
  const endpoints = (await repository.listWebhooks(agreement.tenantId)).filter(
    (endpoint) => endpoint.enabled !== false && endpoint.events.includes(type),
  );
  const deliveries = endpoints.map((endpoint) => newDelivery(endpoint, event, payload));
  await repository.commitAgreementEvent(agreement, auditEvent, deliveries, signatureEvidence(agreement));
}

export async function deliverWebhookOutbox(
  repository: Repository,
): Promise<number> {
  const deliveries = await repository.claimPendingWebhookDeliveries(25);
  let delivered = 0;
  for (const item of deliveries) {
    const endpoint = await repository.getWebhook(item.tenantId, item.endpointId);
    if (!endpoint || endpoint.enabled === false) {
      item.status = "dead_letter";
      item.lastError = endpoint ? "This webhook is paused." : "This webhook was removed.";
      await repository.saveWebhookDelivery(item);
      continue;
    }
    // A retry goes to the address as it is now, so correcting a wrong one is enough.
    item.url = endpoint.url;
    try {
      await assertWebhookUrlAllowed(item.url);
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const signature = createHmac("sha256", signingSecretOf(endpoint))
        .update(`${timestamp}.${item.payload}`)
        .digest("hex");
      const response = await fetch(item.url, {
        method: "POST",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          "user-agent": "Bytecrunch-Contracts-Webhook/0.1",
          "x-bytecrunch-delivery": item.id,
          "x-bytecrunch-event": item.eventType,
          "x-bytecrunch-timestamp": timestamp,
          "x-bytecrunch-signature": `v1=${signature}`,
        },
        body: item.payload,
        signal: AbortSignal.timeout(10_000),
      });
      item.responseStatus = response.status;
      if (!response.ok)
        throw new Error(`Endpoint returned HTTP ${response.status}.`);
      item.status = "delivered";
      item.deliveredAt = now();
      item.lastError = null;
      delivered += 1;
    } catch (error) {
      item.status = item.attempts >= config.DELIVERY_MAX_ATTEMPTS ? "dead_letter" : "failed";
      item.lastError =
        error instanceof Error
          ? error.message.slice(0, 1000)
          : "Delivery failed.";
      item.nextAttemptAt = new Date(
        Date.now() + Math.min(60, 2 ** item.attempts) * 60_000,
      ).toISOString();
    }
    await repository.saveWebhookDelivery(item);
  }
  return delivered;
}

export async function replayWebhookDelivery(
  repository: Repository,
  tenantId: string,
  deliveryId: string,
) {
  const delivery = await repository.getWebhookDelivery(tenantId, deliveryId);
  if (!delivery) return undefined;
  delivery.status = "pending";
  delivery.nextAttemptAt = now();
  delivery.lastError = null;
  await repository.saveWebhookDelivery(delivery);
  return delivery;
}

export function startWebhookWorker(repository: Repository): () => void {
  const run = () =>
    void deliverWebhookOutbox(repository).catch((error) =>
      console.error("Webhook outbox delivery failed", error),
    );
  run();
  const timer = setInterval(run, 5_000);
  timer.unref();
  return () => clearInterval(timer);
}
