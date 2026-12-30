import { useEffect, useState, type FormEvent } from 'react';
import { Check, Plus, RotateCcw, Save, Trash2, Webhook, X } from 'lucide-react';
import type { PublicWebhookEndpoint, UpdateWebhook, WebhookDelivery } from '@bytecrunch/contracts-domain';
import { api } from './api';
import { BusyMark, Dialog, IconButton } from './components';

type EventName = UpdateWebhook['events'][number];
// Only the events the server sends today. The API also accepts names reserved for later.
const events: Array<[EventName, string]> = [
  ['agreement.created', 'Agreement created'],
  ['agreement.sent_for_review', 'Sent for review'],
  ['agreement.suggestion.resolved', 'Suggested change accepted or rejected'],
  ['agreement.ready_for_signature', 'Ready for signature'],
  ['agreement.partially_signed', 'Signed by one party'],
  ['agreement.executed', 'Fully signed'],
  ['agreement.signature_invalidated', 'Reopened after signing started'],
  ['agreement.voided', 'Cancelled by your company'],
  ['agreement.declined', 'Declined by the other side'],
];
const eventLabel = (type: string) => type === 'webhook.test' ? 'Test event' : events.find(([name]) => name === type)?.[1] ?? type;
const statusLabels: Record<WebhookDelivery['status'], string> = { pending: 'Waiting to send', sending: 'Sending', delivered: 'Delivered', failed: 'Failed, will retry', dead_letter: 'Not delivered' };

type Draft = { id?: string; url: string; events: string[]; enabled: boolean };

export function WebhookManager({ onError }: { onError: (message: string | undefined) => void }) {
  const [endpoints, setEndpoints] = useState<PublicWebhookEndpoint[]>();
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [draft, setDraft] = useState<Draft>();
  const [formError, setFormError] = useState<string>();
  const [revealed, setRevealed] = useState<{ url: string; signingSecret: string }>();
  const [busy, setBusy] = useState<string>();

  const message = (cause: unknown) => cause instanceof Error ? cause.message : 'Could not update webhooks.';
  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key); onError(undefined);
    try { await action(); } catch (cause) { onError(message(cause)); } finally { setBusy(undefined); }
  };
  const loadDeliveries = async () => setDeliveries(await api.webhookDeliveries());
  useEffect(() => { void run('load', async () => { setEndpoints(await api.webhooks()); await loadDeliveries(); }); }, []);
  const waiting = deliveries.some((item) => item.status === 'pending' || item.status === 'sending');
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => { loadDeliveries().catch(() => undefined); }, 4000);
    return () => window.clearInterval(timer);
  }, [waiting]);

  const replace = (value: PublicWebhookEndpoint) => setEndpoints((items) => items?.map((item) => item.id === value.id ? value : item));
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setBusy('save'); setFormError(undefined);
    const input = { url: draft.url.trim(), events: draft.events as EventName[] };
    try {
      if (draft.id) replace(await api.updateWebhook(draft.id, { ...input, enabled: draft.enabled }));
      else {
        const { signingSecret, ...created } = await api.createWebhook(input);
        setEndpoints((items) => [created, ...(items ?? [])]); setRevealed({ url: created.url, signingSecret });
      }
      setDraft(undefined);
    } catch (cause) { setFormError(message(cause)); } finally { setBusy(undefined); }
  };
  const toggle = (item: PublicWebhookEndpoint) => run(`toggle-${item.id}`, async () => replace(await api.updateWebhook(item.id, { url: item.url, events: item.events as EventName[], enabled: !item.enabled })));
  const test = (item: PublicWebhookEndpoint) => run(`test-${item.id}`, async () => { await api.testWebhook(item.id); await loadDeliveries(); });
  const rotate = (item: PublicWebhookEndpoint) => {
    if (!window.confirm(`Create a new signing secret for ${item.url}? Events are signed with the new secret straight away, so update the receiving system next.`)) return;
    void run(`rotate-${item.id}`, async () => { const { signingSecret, ...updated } = await api.rotateWebhookSecret(item.id); replace(updated); setRevealed({ url: updated.url, signingSecret }); });
  };
  const remove = (item: PublicWebhookEndpoint) => {
    if (!window.confirm(`Remove the webhook for ${item.url}? It stops receiving events, including any waiting to be retried.`)) return;
    void run(`remove-${item.id}`, async () => { await api.removeWebhook(item.id); setEndpoints((items) => items?.filter((other) => other.id !== item.id)); });
  };
  const replay = (item: WebhookDelivery) => run(`replay-${item.id}`, async () => { await api.replayWebhookDelivery(item.id); await loadDeliveries(); });

  return <section id="webhooks" className="plugin-manager">
    <div className="plugin-manager-heading"><div><span className="bc-eyebrow bc-text-blue">// WEBHOOKS</span><h2>Tell another system when agreements move.</h2><p>We send a signed request to your address when something happens to an agreement, and retry if it fails.</p></div><button className="button button-accent" onClick={() => { setFormError(undefined); setDraft({ url: '', events: ['agreement.executed'], enabled: true }); }}><Plus /> Add webhook</button></div>
    <div className="plugin-catalog">{!endpoints ? <article className="plugin-card"><p>{busy === 'load' ? 'Loading webhooks…' : 'Webhooks could not be loaded.'}</p></article> : endpoints.length === 0 ? <article className="plugin-card"><div className="plugin-icon"><Webhook /></div><h3>No webhooks yet</h3><p>Add one when another system needs to know that an agreement was sent, signed or reopened.</p></article> : endpoints.map((item) => <article className="plugin-card" key={item.id}>
      <div className="plugin-icon"><Webhook /></div>
      <span className={`plugin-status ${item.enabled ? 'enabled' : ''}`}>{item.enabled ? 'active' : 'paused'}</span>
      <h3 className="webhook-url">{item.url}</h3>
      <p>{item.events.map(eventLabel).join(', ')}</p>
      {!item.hasOwnSecret && <small>Signed with the server’s shared secret. Create a new secret to give this webhook its own.</small>}
      <div className="plugin-actions webhook-actions">
        <button className="button button-secondary button-small" disabled={Boolean(busy)} onClick={() => { setFormError(undefined); setDraft({ ...item }); }}>Edit</button>
        <button className="button button-secondary button-small" disabled={Boolean(busy) || !item.enabled} onClick={() => void test(item)}>{busy === `test-${item.id}` ? <><BusyMark /> Sending…</> : 'Send test'}</button>
        <button className="button button-secondary button-small" disabled={Boolean(busy)} onClick={() => void toggle(item)}>{item.enabled ? 'Pause' : 'Turn on'}</button>
        <button className="button button-secondary button-small" disabled={Boolean(busy)} onClick={() => rotate(item)}>New secret</button>
        <IconButton label={`Remove webhook ${item.url}`} disabled={Boolean(busy)} onClick={() => remove(item)}><Trash2 /></IconButton>
      </div>
    </article>)}</div>

    <div className="installation-history">
      <div className="section-title"><div><span className="bc-eyebrow">// DELIVERIES</span><h2>Recent deliveries</h2></div></div>
      {deliveries.length === 0 ? <p>Nothing has been sent yet.</p> : deliveries.map((item) => <div className="installation-row" key={item.id}>
        <span><strong>{eventLabel(item.eventType)}</strong><small>{item.url}</small><small>{statusLabels[item.status]}{item.responseStatus ? ` · HTTP ${item.responseStatus}` : ''}{item.lastError && item.status !== 'delivered' ? ` · ${item.lastError}` : ''}</small></span>
        <div className="webhook-delivery-side"><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>{(item.status === 'failed' || item.status === 'dead_letter') && <button className="button button-secondary button-small" disabled={Boolean(busy)} onClick={() => void replay(item)}><RotateCcw /> Send again</button>}</div>
      </div>)}
    </div>

    {draft && <Dialog labelledBy="webhook-heading" onClose={() => setDraft(undefined)} busy={busy === 'save'}>
      <header><div><span className="bc-eyebrow bc-text-blue">// WEBHOOK</span><h2 id="webhook-heading">{draft.id ? 'Edit webhook' : 'Add webhook'}</h2></div><IconButton label="Close webhook form" onClick={() => setDraft(undefined)}><X /></IconButton></header>
      <form onSubmit={(event) => void save(event)}>
        <label>Address<input required type="url" placeholder="https://example.com/webhooks/contracts" value={draft.url} onChange={(event) => setDraft({ ...draft, url: event.target.value })} /><small>A public HTTPS address in the system that receives the events.</small></label>
        <fieldset className="webhook-events"><legend>Send when an agreement is</legend>{events.map(([name, label]) => <label key={name}><input type="checkbox" checked={draft.events.includes(name)} onChange={(event) => setDraft({ ...draft, events: event.target.checked ? [...draft.events, name] : draft.events.filter((other) => other !== name) })} /><span>{label}<code>{name}</code></span></label>)}</fieldset>
        {formError && <div className="inline-error" role="alert">{formError}</div>}
        <footer><button type="button" className="button button-secondary" onClick={() => setDraft(undefined)}>Cancel</button><button className="button button-accent" disabled={busy === 'save' || draft.events.length === 0}>{busy === 'save' ? <><BusyMark /> Saving…</> : <><Save /> {draft.id ? 'Save webhook' : 'Add webhook'}</>}</button></footer>
      </form>
    </Dialog>}
    {revealed && <Dialog labelledBy="webhook-secret-heading" onClose={() => setRevealed(undefined)}>
      <header><div><span className="bc-eyebrow bc-text-orange">// SAVE THIS NOW</span><h2 id="webhook-secret-heading">Signing secret</h2></div><IconButton label="Close signing secret" onClick={() => setRevealed(undefined)}><X /></IconButton></header>
      <div className="modal-body"><div className="inline-note"><strong>This secret is shown once.</strong><span>Store it in the system behind {revealed.url}. Use it to check that events really come from here.</span></div>
      <label>Signing secret<textarea readOnly rows={2} value={revealed.signingSecret} onFocus={(event) => event.currentTarget.select()} /></label>
      <p className="webhook-verify">To check an event, compute HMAC-SHA256 of <code>{'{x-bytecrunch-timestamp}.{request body}'}</code> with this secret. It must equal the <code>x-bytecrunch-signature</code> header after <code>v1=</code>.</p>
      <footer><button className="button button-accent" onClick={() => setRevealed(undefined)}><Check /> I have stored it</button></footer></div>
    </Dialog>}
  </section>;
}
