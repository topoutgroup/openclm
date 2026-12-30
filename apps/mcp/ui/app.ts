import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import type { CallToolResult } from '@modelcontextprotocol/client';

type Data = Record<string, any>;
type Child = Node | string | false | null | undefined;

const app = new App({ name: 'openclm', version: '0.1.0' }, {});
const root = document.getElementById('root')!;

let data: Data | undefined;
let ticket: string | undefined;
let tab = 'document';
let filter: string | null = null;
let selected: string | null = null;
let selection: { start: number; end: number } | null = null;
let composer: HTMLElement | null = null;
let failure: string | null = null;
let busy = false;

/** Builds elements from text nodes only, so agreement text written by others can never become markup. */
function h(tag: string, props: Data = {}, ...children: Child[]): HTMLElement {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false || value === null) continue;
    if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (key === 'class') element.className = value;
    else element.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children) if (child !== false && child !== null && child !== undefined) element.append(child);
  return element;
}

const label = (value: string) => value.replaceAll('_', ' ').replaceAll('.', ' ');
const when = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const pill = (status: string) => h('span', { class: `pill ${status}` }, label(status));
const textOf = (result: CallToolResult) => result.content.map((item) => (item.type === 'text' ? item.text : '')).join(' ');

function receive(result: CallToolResult): void {
  if (result.isError) { failure = textOf(result); render(); return; }
  const next = result.structuredContent as Data | undefined;
  if (!next?.view) return;
  if (next.view !== data?.view || next.agreement?.id !== data?.agreement?.id) { tab = 'document'; selected = null; filter = next.status ?? null; }
  data = next;
  // Standard MCP Apps hosts pass `_meta` to the view. ChatGPT also exposes it on window.openai.
  const extra = (window as unknown as { openai?: { toolResponseMetadata?: Data } }).openai?.toolResponseMetadata;
  ticket = [result._meta as Data | undefined, extra, extra?.mcp_tool_result?._meta, extra?.call_tool_result?._meta]
    .map((meta) => meta?.['openclm/ticket']).find(Boolean);
  selection = null; failure = null;
  render();
}

async function call(name: string, args: Data = {}): Promise<CallToolResult | undefined> {
  if (busy) return undefined;
  busy = true; failure = null; root.setAttribute('aria-busy', 'true');
  for (const button of root.querySelectorAll('button')) button.disabled = true;
  try {
    const result = await app.callServerTool({ name, arguments: { ...args, ...(data?.entityId ? { entityId: data.entityId } : {}) } });
    if (result.isError) failure = textOf(result);
    return result;
  } catch (error) {
    failure = error instanceof Error ? error.message : 'The request failed.';
    return undefined;
  } finally {
    busy = false; root.removeAttribute('aria-busy');
  }
}

const open = async (agreementId: string) => {
  const result = await call('review_agreement', { agreementId });
  if (result && !result.isError) receive(result); else render();
};
const reload = () => open(data!.agreement.id);

/** A change that stays private to this side: run it, then show the new state. */
async function edit(name: string, args: Data): Promise<void> {
  const result = await call(name, { agreementId: data!.agreement.id, ...args });
  if (result && !result.isError) { await reload(); void app.updateModelContext({ content: [{ type: 'text', text: `In the OpenCLM view the person ran ${name} on agreement ${data!.agreement.id}.` }] }).catch(() => {}); }
  else render();
}

/** A step that reaches someone else or binds the company. The server checks the ticket. */
async function act(name: string, args: Data = {}): Promise<void> {
  const result = await call(name, { agreementId: data!.agreement.id, ticket, ...args });
  if (!result || result.isError) { render(); return; }
  receive(result);
  void app.updateModelContext({ content: [{ type: 'text', text: `The person confirmed in the OpenCLM view: ${data?.notice} (agreement ${data?.agreement?.id}).` }] }).catch(() => {});
}

/** Two clicks: the first arms the button and says what will happen. */
function confirmButton(text: string, confirmText: string, run: () => void, disabled = false, style = 'primary'): HTMLElement {
  let armed = false;
  const button = h('button', { class: style, disabled: disabled || !ticket }, text) as HTMLButtonElement;
  button.addEventListener('click', () => {
    if (armed) { run(); return; }
    armed = true; button.textContent = confirmText; button.className = 'confirm';
    setTimeout(() => { armed = false; button.textContent = text; button.className = style; }, 6000);
  });
  return button;
}

/** With `confirmText`, the text reaches the other side, so it takes the two-click button. */
function textForm(placeholder: string, action: string, submit: (value: string) => void, confirmText?: string): HTMLElement {
  const input = h('textarea', { placeholder, 'aria-label': placeholder }) as HTMLTextAreaElement;
  const run = () => { if (input.value.trim()) submit(input.value.trim()); };
  return h('div', {}, input, h('div', { class: 'row' }, confirmText ? confirmButton(action, confirmText, run, false, '') : h('button', { onclick: run }, action)));
}

// ---- Agreement list -------------------------------------------------------

function agreementsView(): Child[] {
  const all: Data[] = data!.agreements;
  const statuses = [...new Set(all.map((item) => item.status as string))];
  const shown = all.filter((item) => !filter || item.status === filter);
  const chip = (value: string | null, text: string) => h('button', { 'aria-pressed': String(filter === value), onclick: () => { filter = value; render(); } }, text);
  return [
    h('h1', {}, 'Agreements'),
    h('div', { class: 'row tabs' }, chip(null, `All ${all.length}`), ...statuses.map((status) => chip(status, `${label(status)} ${all.filter((item) => item.status === status).length}`))),
    h('div', { class: 'list' }, ...shown.map((item) => h('button', { class: 'item', onclick: () => open(item.id) },
      h('div', { class: 'row spread' }, h('strong', {}, item.title), pill(item.status)),
      h('div', { class: 'muted' }, [item.counterparty, item.openRedlines ? `${item.openRedlines} open redlines` : '', item.signatories ? `${item.signed}/${item.signatories} signed` : '', when(item.updatedAt)].filter(Boolean).join(' · '))))),
    shown.length === 0 && h('p', { class: 'muted' }, 'No agreements here yet.'),
  ];
}

// ---- Agreement ------------------------------------------------------------

const isClient = () => data!.side === 'client';
const yourTurn = (agreement: Data) => agreement.status === 'in_review' && (isClient()
  ? agreement.reviewAssignedTo !== 'sender'
  : agreement.reviewAssignedTo === 'sender' || !data!.you.participantId);

function documentTab(agreement: Data): Child[] {
  const content: string = agreement.content;
  const changes = (agreement.redlines as Data[])
    .filter((item) => item.status === 'open' && agreement.anchors[item.id]?.revision === agreement.revision)
    .map((item) => ({ item, ...agreement.anchors[item.id] as { start: number; end: number } }))
    .sort((a, b) => a.start - b.start);
  const body = h('div', { class: 'document' });
  const plain = (start: number, end: number) => { if (end > start) body.append(h('span', { 'data-start': start }, content.slice(start, end))); };
  const pick = (id: string) => () => { selected = id; tab = 'changes'; render(); };
  let cursor = 0;
  for (const change of changes) {
    if (change.start < cursor) continue;
    plain(cursor, change.start);
    if (change.end > change.start) body.append(h('del', { 'data-start': change.start, onclick: pick(change.item.id) }, content.slice(change.start, change.end)));
    if (change.item.replacementText) body.append(h('ins', { onclick: pick(change.item.id) }, change.item.replacementText));
    cursor = change.end;
  }
  plain(cursor, content.length);

  const slot = h('div', {});
  composer = slot;
  const capture = () => {
    const range = window.getSelection();
    if (!range || range.isCollapsed || range.rangeCount === 0) return;
    const { startContainer, startOffset, endContainer, endOffset } = range.getRangeAt(0);
    const position = (node: Node, offset: number) => {
      const holder = (node.nodeType === Node.TEXT_NODE ? node.parentElement : node as Element)?.closest('[data-start]');
      return holder && body.contains(holder) && node.nodeType === Node.TEXT_NODE ? Number(holder.getAttribute('data-start')) + offset : null;
    };
    const start = position(startContainer, startOffset);
    const end = position(endContainer, endOffset);
    if (start === null || end === null || end <= start) return;
    selection = { start, end };
    showComposer(content);
  };
  body.addEventListener('mouseup', capture);
  body.addEventListener('touchend', () => setTimeout(capture, 0));
  return [
    h('p', { class: 'muted' }, yourTurn(agreement) ? 'Select text to suggest a change. It stays private until you send it.' : 'Tracked changes are highlighted.'),
    body,
    slot,
  ];
}

function showComposer(content: string): void {
  if (!composer || !selection || !yourTurn(data!.agreement)) return;
  const original = content.slice(selection.start, selection.end);
  let occurrence = 0;
  for (let at = content.indexOf(original); at !== -1 && at <= selection.start; at = content.indexOf(original, at + 1)) occurrence++;
  const replacement = h('textarea', { 'aria-label': 'Replacement text' }) as HTMLTextAreaElement;
  replacement.value = original;
  const comment = h('input', { type: 'text', placeholder: 'Why (optional)', 'aria-label': 'Reason' }) as HTMLInputElement;
  composer.replaceChildren(h('div', { class: 'composer' },
    h('strong', {}, 'Suggest a change'), h('p', { class: 'muted' }, 'Edit the text below. Clear it to delete the passage.'), replacement, comment,
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: () => { if (replacement.value !== original) void edit('add_redline', { originalText: original, replacementText: replacement.value, comment: comment.value, occurrence }); } }, 'Add redline'),
      h('button', { onclick: () => { selection = null; composer!.replaceChildren(); } }, 'Cancel'))));
}

function changesTab(agreement: Data): Child[] {
  const turn = yourTurn(agreement);
  const replies = (items: Data[]) => items.map((reply) => h('p', {}, h('strong', {}, `${reply.author}: `), reply.body));
  const redlines = (agreement.redlines as Data[]).map((item) => {
    // OpenCLM decides by review round: this turn's redlines are your drafts, earlier ones are up for a decision.
    const draft = !!data!.you.participantId && item.reviewRound === agreement.reviewRound;
    const mine = item.author === data!.you.id;
    return h('div', { class: `card${selected === item.id ? ' selected' : ''}` },
      h('div', { class: 'row spread' }, h('span', { class: 'muted' }, mine ? 'Your redline' : draft ? 'Your colleague’s redline' : 'Their redline'), pill(item.status)),
      item.originalText && h('p', {}, h('del', {}, item.originalText)),
      item.replacementText && h('p', {}, h('ins', {}, item.replacementText)),
      item.comment && h('p', { class: 'muted' }, item.comment),
      ...replies(item.replies),
      item.status === 'open' && turn && h('div', {},
        h('div', { class: 'row' },
          !draft && confirmButton('Accept', 'Confirm: accept', () => act('resolve_redline', { redlineId: item.id, resolution: 'accepted' })),
          !draft && confirmButton('Reject', 'Confirm: reject', () => act('resolve_redline', { redlineId: item.id, resolution: 'rejected' }), false, ''),
          draft && mine && h('button', { onclick: () => edit('delete_redline', { redlineId: item.id }) }, 'Remove')),
        textForm('Reply', 'Post reply', (body) => act('reply_to_redline', { redlineId: item.id, body }), 'Confirm: the other side can see this')));
  });
  const comments = (agreement.comments as Data[]).map((item) => h('div', { class: 'card' },
    h('div', { class: 'row spread' }, h('strong', {}, item.author), pill(item.status)),
    h('p', {}, item.body), ...replies(item.replies),
    item.status === 'open' && turn && !isClient() && confirmButton('Resolve', 'Confirm: resolve', () => act('resolve_comment', { commentId: item.id }), false, '')));
  return [
    h('h2', {}, 'Redlines'), ...(redlines.length ? redlines : [h('p', { class: 'muted' }, 'No redlines.')]),
    h('h2', {}, 'Comments'), ...(comments.length ? comments : [h('p', { class: 'muted' }, 'No comments.')]),
    turn && textForm('Comment on the whole agreement', 'Add comment', (body) => edit('add_comment', { body })),
  ];
}

function peopleTab(agreement: Data): Child[] {
  const you = (agreement.participants as Data[]).find((item) => item.isYou);
  const openForSignature = ['out_for_signature', 'partially_signed'].includes(agreement.status);
  const reviewing = ['draft', 'in_review'].includes(agreement.status);
  const out: Child[] = [];
  for (const party of agreement.parties as Data[]) {
    if (party.proposedDetails) out.push(h('div', { class: 'card' },
      h('strong', {}, `${party.legalName} proposed new company details`),
      ...Object.entries(party.proposedDetails).filter(([, value]) => value).map(([key, value]) => h('p', {}, `${key}: ${String(value)}`)),
      confirmButton('Accept details', 'Confirm: update company details', () => act('accept_party_details', { partyId: party.id }))));
  }
  out.push(h('h2', {}, 'People'), h('table', {}, ...(agreement.participants as Data[]).map((item) => {
    const party = (agreement.parties as Data[]).find((entry) => entry.id === item.partyId);
    return h('tr', {},
      h('td', {}, h('strong', {}, item.name), item.isYou && ' (you)', h('div', { class: 'muted' }, [item.email, party?.legalName].filter(Boolean).join(' · '))),
      h('td', {}, item.role, h('div', { class: 'muted' }, item.signedAt ? `signed ${when(item.signedAt)}` : label(item.status))),
      h('td', {}, !item.isYou && party?.role !== 'sender' && item.status !== 'signed' && !['executed', 'voided', 'declined', 'expired'].includes(agreement.status)
        && confirmButton('Invite', `Confirm: email ${item.email}`, () => act('invite_participant', { participantId: item.id }))));
  })));

  const blockers = [
    agreement.openRedlines + agreement.openComments > 0 && 'Resolve every redline and comment before signing can open.',
    ...(agreement.parties as Data[]).filter((party) => party.minimumSignatures !== 0 && !party.detailsConfirmed).map((party) => `Signing waits until ${party.legalName || 'the counterparty'} confirms its company details.`),
  ].filter(Boolean) as string[];
  if (agreement.approval) out.push(h('h2', {}, 'Internal approval'), h('p', {}, ({
    pending: 'Waiting for a decision.', approved: 'Approved.', changes_requested: 'Changes were requested.', outdated: 'The contract changed after approval was requested. Ask again in the web app.',
  } as Record<string, string>)[agreement.approval.state]), ...(agreement.approval.approvers as Data[]).map((item) => h('p', { class: 'muted' },
    `${item.name}: ${item.decision ? label(item.decision) : 'no answer yet'}${item.note ? `. ${item.note}` : ''}`)));
  const undecided = (agreement.redlines as Data[]).some((item) => item.status === 'open' && item.reviewRound < agreement.reviewRound);
  if (reviewing && (agreement.status === 'draft' || yourTurn(agreement))) {
    const message = h('textarea', { placeholder: 'Message to the other side (optional)', 'aria-label': 'Message to the other side' }) as HTMLTextAreaElement;
    out.push(h('h2', {}, agreement.status === 'draft' ? 'Start review' : 'Send back'),
      agreement.status === 'in_review' && message,
      h('div', { class: 'row' },
        confirmButton(agreement.status === 'draft' ? 'Open for their review' : 'Send to counterparty', agreement.status === 'draft' ? 'Confirm: hand to the other side' : 'Confirm: send redlines and comments', () => act('send_review', { message: message.value }), undecided),
        confirmButton('Open for signature', 'Confirm: lock the text for signing', () => act('open_signature'), blockers.length > 0)),
      ...blockers.map((reason) => h('p', { class: 'muted' }, reason)));
  }
  if (openForSignature) {
    out.push(h('h2', {}, 'Signing'));
    if (you && you.role === 'signatory' && you.status !== 'signed') {
      const name = h('input', { type: 'text', autocomplete: 'name' }) as HTMLInputElement;
      name.value = data!.you.name;
      const consent = h('input', { type: 'checkbox' }) as HTMLInputElement;
      const sign = confirmButton('Sign', 'Confirm: sign this agreement', () => act('sign_agreement', { typedName: name.value.trim(), intentConfirmed: true }), true) as HTMLButtonElement;
      const update = () => { sign.disabled = !ticket || !consent.checked || name.value.trim().length < 2; };
      name.addEventListener('input', update); consent.addEventListener('change', update);
      out.push(h('div', { class: 'card' },
        h('label', {}, 'Type your full name', name),
        h('label', { class: 'check' }, consent, h('span', {}, 'I have read this agreement and intend to sign it electronically.')),
        sign));
    }
    out.push(h('div', { class: 'row' }, confirmButton('Request signatures', 'Confirm: notify the other signatories', () => act('request_signatures'))));
  }
  if (agreement.status === 'executed') out.push(h('p', { class: 'notice' }, `Fully signed ${agreement.executedAt ? when(agreement.executedAt) : ''}. ${agreement.verificationCode ? `Verification code: ${agreement.verificationCode}` : ''}`));
  return out;
}

/** The counterparty's side: confirm who they are, answer, then sign. */
function clientPeopleTab(agreement: Data): Child[] {
  const you = data!.you as Data;
  const party = (data!.party ?? {}) as Data;
  const self = (agreement.participants as Data[]).find((item) => item.isYou)!;
  const signatory = self.role === 'signatory';
  const openForSignature = ['out_for_signature', 'partially_signed'].includes(agreement.status);
  const out: Child[] = [h('h2', {}, 'People'), h('table', {}, ...(agreement.participants as Data[]).map((item) => {
    const theirs = (agreement.parties as Data[]).find((entry) => entry.id === item.partyId);
    return h('tr', {},
      h('td', {}, h('strong', {}, item.name), item.isYou && ' (you)', h('div', { class: 'muted' }, [item.email, theirs?.legalName].filter(Boolean).join(' · '))),
      h('td', {}, item.role, h('div', { class: 'muted' }, item.signedAt ? `signed ${when(item.signedAt)}` : label(item.status))));
  }))];
  const field = (text: string, value: string | null | undefined, type = 'text') => {
    const input = h('input', { type }) as HTMLInputElement;
    input.value = value ?? '';
    return { input, element: h('label', {}, text, input) };
  };
  if (signatory && !you.onboarded && self.status !== 'signed' && agreement.status !== 'executed') {
    const name = field('Your full name', you.name);
    const title = field('Your job title', you.title);
    const legalName = field('Company legal name', party.legalName);
    const address = field(`Business address${(agreement.requiredCompanyFields as string[]).includes('businessAddress') ? '' : ' (optional)'}`, party.businessAddress);
    const registration = field('Registration number (optional)', party.registrationNumber);
    const jurisdiction = field('Jurisdiction (optional)', party.jurisdiction);
    const capacity = h('select', {}, ...['authorized_representative', 'director', 'officer', 'personally', 'other'].map((value) => h('option', { value }, label(value)))) as HTMLSelectElement;
    const authority = h('input', { type: 'checkbox' }) as HTMLInputElement;
    const save = confirmButton('Confirm details', 'Confirm: these details are correct', () => act('confirm_details', {
      name: name.input.value.trim(), title: title.input.value.trim(), capacity: capacity.value, authorityConfirmed: true, legalName: legalName.input.value.trim(),
      ...(address.input.value.trim() ? { businessAddress: address.input.value.trim() } : {}),
      ...(registration.input.value.trim() ? { registrationNumber: registration.input.value.trim() } : {}),
      ...(jurisdiction.input.value.trim() ? { jurisdiction: jurisdiction.input.value.trim() } : {}),
    }), true) as HTMLButtonElement;
    authority.addEventListener('change', () => { save.disabled = !ticket || !authority.checked; });
    out.push(h('h2', {}, 'Your details'), h('div', { class: 'card' }, name.element, title.element, h('label', {}, 'Signing as', capacity),
      legalName.element, address.element, registration.element, jurisdiction.element,
      h('label', { class: 'check' }, authority, h('span', {}, 'I am authorised to agree to this for the company named above.')), save));
  }
  if (party.verificationStatus === 'change_pending') out.push(h('p', { class: 'notice' }, 'The sender has to accept your new company details before signing can open.'));
  if (yourTurn(agreement)) {
    const undecided = (agreement.redlines as Data[]).some((item) => item.status === 'open' && item.reviewRound < agreement.reviewRound);
    const open = agreement.openRedlines + agreement.openComments;
    const message = h('textarea', { placeholder: 'Message to the sender (optional)', 'aria-label': 'Message to the sender' }) as HTMLTextAreaElement;
    out.push(h('h2', {}, 'Answer'), message, h('div', { class: 'row' },
      confirmButton('Send back', 'Confirm: send redlines and comments', () => act('send_back', { message: message.value }), undecided),
      signatory && confirmButton('Accept and open for signature', 'Confirm: accept this text', () => act('approve_for_signature'), open > 0 || !you.onboarded || party.verificationStatus !== 'confirmed', '')),
    undecided && h('p', { class: 'muted' }, 'Accept or reject each of their redlines first.'));
  }
  if (openForSignature) {
    out.push(h('h2', {}, 'Signing'));
    if (signatory && self.status !== 'signed' && you.onboarded) {
      const name = field('Type your full name', you.name);
      const consent = h('input', { type: 'checkbox' }) as HTMLInputElement;
      const sign = confirmButton('Sign', 'Confirm: sign this agreement', () => act('sign_agreement', { typedName: name.input.value.trim(), intentConfirmed: true }), true) as HTMLButtonElement;
      const update = () => { sign.disabled = !ticket || !consent.checked || name.input.value.trim().length < 2; };
      name.input.addEventListener('input', update); consent.addEventListener('change', update);
      out.push(h('div', { class: 'card' }, name.element,
        h('label', { class: 'check' }, consent, h('span', {}, 'I have read this agreement and intend to sign it electronically.')), sign));
    }
    if ((you.permissions as string[]).includes('suggest') && self.status !== 'signed') {
      out.push(h('div', { class: 'row' }, confirmButton('Ask for changes', 'Confirm: reopen and void signatures', () => act('reopen_review'), false, '')));
    }
  }
  if ((you.permissions as string[]).includes('nominate_signatory') && !['executed', 'voided', 'declined', 'expired'].includes(agreement.status)) {
    const name = field('Colleague’s name', '');
    const email = field('Their email', '', 'email');
    out.push(h('h2', {}, 'Add a signatory'), h('div', { class: 'card' }, name.element, email.element,
      confirmButton('Invite to sign', 'Confirm: email them', () => { if (name.input.value.trim() && email.input.value.trim()) act('nominate_signatory', { name: name.input.value.trim(), email: email.input.value.trim() }); }, false, '')));
  }
  if (agreement.status === 'executed') out.push(h('p', { class: 'notice' }, `Fully signed ${agreement.executedAt ? when(agreement.executedAt) : ''}. ${agreement.verificationCode ? `Verification code: ${agreement.verificationCode}` : ''}`));
  return out;
}

function historyTab(): Child[] {
  const events = [...data!.audit as Data[]].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return [events.length
    ? h('table', {}, ...events.map((event) => h('tr', {}, h('td', {}, label(event.type.replace(/^agreement\./, ''))), h('td', {}, pill(event.status)), h('td', { class: 'muted' }, `rev ${event.revision}`), h('td', { class: 'muted' }, when(event.createdAt)))))
    : h('p', { class: 'muted' }, 'No recorded events.')];
}

function agreementView(): Child[] {
  const agreement = data!.agreement;
  const counts = agreement.openRedlines + agreement.openComments;
  const tabs: Array<[string, string]> = [['document', 'Document'], ['changes', counts ? `Changes ${counts}` : 'Changes'], ['people', 'People & signing']];
  if (!isClient()) tabs.push(['history', 'History']);
  const turn = agreement.status !== 'in_review' ? '' : yourTurn(agreement) ? 'Your turn to review' : `Waiting on the ${isClient() ? 'sender' : 'counterparty'}`;
  return [
    h('div', { class: 'row spread' }, h('h1', {}, agreement.title), pill(agreement.status)),
    h('p', { class: 'muted' }, [agreement.counterparty, turn, `revision ${agreement.revision}`].filter(Boolean).join(' · ')),
    h('div', { class: 'row' },
      h('button', { onclick: async () => { const result = await call('show_agreements'); if (result && !result.isError) receive(result); else render(); } }, 'All agreements'),
      h('button', { onclick: reload }, 'Reload'),
      h('button', { onclick: () => void app.openLink({ url: agreement.webUrl }) }, 'Open in web app')),
    data!.notice && h('p', { class: 'notice' }, data!.notice),
    !ticket && h('p', { class: 'notice' }, 'Sending and signing are off in this assistant. Use “Open in web app” to finish.'),
    h('div', { class: 'row tabs' }, ...tabs.map(([key, text]) => h('button', { 'aria-pressed': String(tab === key), onclick: () => { tab = key; render(); } }, text))),
    ...(tab === 'document' ? documentTab(agreement) : tab === 'changes' ? changesTab(agreement) : tab === 'people' ? (isClient() ? clientPeopleTab(agreement) : peopleTab(agreement)) : historyTab()),
  ];
}

// ---- Templates ------------------------------------------------------------

function templatesView(): Child[] {
  const templates: Data[] = data!.templates;
  const chosen = templates.find((item) => item.key === selected);
  if (!chosen) return [
    h('h1', {}, 'Templates'),
    h('div', { class: 'list' }, ...templates.map((item) => h('button', { class: 'item', onclick: () => { selected = item.key; render(); } },
      h('div', { class: 'row spread' }, h('strong', {}, item.name), h('span', { class: 'pill' }, `v${item.version}`)),
      h('div', { class: 'muted' }, item.description)))),
  ];
  const field = (text: string, type = 'text') => {
    const input = h('input', { type }) as HTMLInputElement;
    return { input, element: h('label', {}, text, input) };
  };
  const title = field('Agreement title');
  const company = field('Counterparty legal name');
  const name = field('Their signer’s name');
  const email = field('Their signer’s email', 'email');
  title.input.value = chosen.name;
  const details = [...new Set([...String(chosen.content).matchAll(/\{\{custom\.([a-z0-9_]{1,80})\}\}/g)].map((match) => match[1]!))]
    .map((key) => ({ key, ...field(label(key)) }));
  const create = async () => {
    if (!title.input.value.trim() || !email.input.validity.valid || !email.input.value) { failure = 'Enter a title and a valid signer email.'; render(); return; }
    const result = await call('create_agreement', { title: title.input.value.trim(), templateKey: chosen.key, fields: Object.fromEntries(details.map((item) => [item.key, item.input.value.trim()])), counterparty: {
      ...(company.input.value.trim() ? { legalName: company.input.value.trim() } : {}),
      people: [{ email: email.input.value.trim(), ...(name.input.value.trim() ? { name: name.input.value.trim() } : {}), role: 'signatory', required: true }],
    } });
    if (result && !result.isError) await open((JSON.parse(textOf(result)) as Data).id); else render();
  };
  return [
    h('button', { class: 'link', onclick: () => { selected = null; render(); } }, '← All templates'),
    h('h1', {}, chosen.name), h('p', { class: 'muted' }, chosen.description),
    h('div', { class: 'document' }, chosen.content),
    h('h2', {}, 'New agreement from this template'), title.element, company.element, name.element, email.element, ...details.map((item) => item.element),
    details.length > 0 && h('p', { class: 'muted' }, 'Details you leave empty become blank lines.'),
    h('button', { class: 'primary', onclick: create }, 'Create draft'),
    h('p', { class: 'muted' }, 'Nothing is sent when you create a draft.'),
  ];
}

function render(): void {
  const body = !data ? [h('p', { class: 'muted' }, 'Loading…')] : data.view === 'agreements' ? agreementsView() : data.view === 'templates' ? templatesView() : agreementView();
  root.replaceChildren(...[failure ? h('p', { class: 'error', role: 'alert' }, failure) : null, ...body].filter((item): item is Node | string => Boolean(item)));
}

function applyContext(context: ReturnType<App['getHostContext']>): void {
  if (context?.theme) applyDocumentTheme(context.theme);
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context?.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
}

app.ontoolresult = (result) => receive(result as CallToolResult);
app.onhostcontextchanged = applyContext;
void app.connect().then(() => applyContext(app.getHostContext()));
