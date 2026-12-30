import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { config } from './config.js';
import { MemoryRepository } from './repository.js';
import { deliverWebhookOutbox } from './webhooks.js';

const url = 'https://events.example/contracts';
const events = ['agreement.created'];
type Created = { id: string; signingSecret: string };

describe('webhook management', () => {
  let repository: MemoryRepository; let app: ReturnType<typeof createApp>;
  const send = (method: string, path: string, body?: unknown) => app.request(path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const create = async () => await (await send('POST', '/v1/webhooks', { url, events })).json() as Created;
  const mockFetch = () => vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
  const expectSignedWith = (fetchMock: ReturnType<typeof mockFetch>, secret: string) => {
    const request = fetchMock.mock.lastCall![1]!; const headers = request.headers as Record<string, string>;
    expect(headers['x-bytecrunch-signature']).toBe(`v1=${createHmac('sha256', secret).update(`${headers['x-bytecrunch-timestamp']}.${String(request.body)}`).digest('hex')}`);
  };
  beforeEach(async () => { repository = new MemoryRepository(); await repository.init(); app = createApp(repository); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('signs with a secret of its own that is shown once and stored encrypted', async () => {
    const created = await create();
    expect(created.signingSecret).toMatch(/^whsec_/); expect(created.signingSecret).not.toBe(config.WEBHOOK_SIGNING_SECRET);
    const listed = await (await send('GET', '/v1/webhooks')).text();
    expect(listed).not.toContain(created.signingSecret); expect(listed).not.toContain('secretCiphertext');
    expect(JSON.stringify(await repository.listWebhooks('bytecrunch'))).not.toContain(created.signingSecret);
    const fetchMock = mockFetch();
    expect((await send('POST', `/v1/webhooks/${created.id}/test`)).status).toBe(200); await deliverWebhookOutbox(repository);
    expectSignedWith(fetchMock, created.signingSecret);
    const rotated = await (await send('POST', `/v1/webhooks/${created.id}/rotate-secret`)).json() as Created;
    expect(rotated.signingSecret).not.toBe(created.signingSecret);
    await send('POST', `/v1/webhooks/${created.id}/test`); await deliverWebhookOutbox(repository);
    expectSignedWith(fetchMock, rotated.signingSecret);
  });

  it('keeps signing older webhooks with the shared secret until they are rotated', async () => {
    const legacy = await repository.createWebhook('bytecrunch', { url, events });
    delete (legacy as { enabled?: boolean }).enabled; await repository.saveWebhook(legacy);
    expect(await (await send('GET', '/v1/webhooks')).json()).toMatchObject([{ id: legacy.id, enabled: true, hasOwnSecret: false }]);
    const fetchMock = mockFetch();
    await send('POST', `/v1/webhooks/${legacy.id}/test`); await deliverWebhookOutbox(repository);
    expectSignedWith(fetchMock, config.WEBHOOK_SIGNING_SECRET);
  });

  it('sends nothing to a paused or removed webhook, and retries to a corrected address', async () => {
    const { id } = await create(); const fetchMock = mockFetch();
    await send('POST', `/v1/webhooks/${id}/test`);
    expect((await send('PUT', `/v1/webhooks/${id}`, { url, events, enabled: false })).status).toBe(200);
    await deliverWebhookOutbox(repository); expect(fetchMock).not.toHaveBeenCalled();
    const [stopped] = await repository.listWebhookDeliveries('bytecrunch', 1); expect(stopped).toMatchObject({ status: 'dead_letter', lastError: 'This webhook is paused.' });
    expect((await send('POST', `/v1/webhooks/${id}/test`)).status).toBe(409);
    await send('PUT', `/v1/webhooks/${id}`, { url: 'https://new.example/hook', events, enabled: true });
    await send('POST', `/v1/webhook-deliveries/${stopped!.id}/replay`); await deliverWebhookOutbox(repository);
    expect(fetchMock.mock.lastCall![0]).toBe('https://new.example/hook');
    expect((await send('DELETE', `/v1/webhooks/${id}`)).status).toBe(200); fetchMock.mockClear();
    await send('POST', `/v1/webhook-deliveries/${stopped!.id}/replay`); await deliverWebhookOutbox(repository);
    expect(fetchMock).not.toHaveBeenCalled(); expect(await (await send('GET', '/v1/webhooks')).json()).toEqual([]);
  });

  it('does not reach another company’s webhook', async () => {
    const other = await repository.createWebhook('another-company', { url, events });
    for (const [method, path, body] of [['PUT', '', { url, events, enabled: false }], ['DELETE', ''], ['POST', '/rotate-secret'], ['POST', '/test']] as const) {
      expect((await send(method, `/v1/webhooks/${other.id}${path}`, body)).status).toBe(404);
    }
    expect(await repository.getWebhook('another-company', other.id)).toEqual(other);
  });
});
