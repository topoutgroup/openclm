import type { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import type { CallToolResult, McpServer, ToolAnnotations } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { segment } from '../api.js';
import { describeAgreement, describeInternals, ownSigner, summarizeAgreement } from '../present.js';
import { APP_URI, type Session } from '../server.js';
import type { Agreement, Me, Template } from '../types.js';
import { entityId, guarded, id } from './shared.js';

const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
/** These reach the other side or bind a company. */
const CONSEQUENTIAL: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

export function registerViewTools(server: McpServer, session: Session, register: typeof registerAppTool): void {
  const api = (entity: string | undefined) => session.client.forEntity(entity);

  /** `structuredContent` feeds both the view and the model; `_meta` reaches the view only. */
  const view = (data: Record<string, unknown>, text: string, meta?: Record<string, unknown>): CallToolResult => ({
    content: [{ type: 'text', text }], structuredContent: data, ...(meta ? { _meta: meta } : {}),
  });

  async function agreementView(agreement: Agreement, entity: string | undefined, notice?: string): Promise<CallToolResult> {
    const client = api(entity);
    const [me, audit] = await Promise.all([
      session.client.get<Me>('/v1/me'),
      client.get<unknown[]>(`/v1/agreements/${segment(agreement.id)}/audit-events`).catch(() => []),
    ]);
    const detail = { ...describeAgreement(agreement, session.config.webUrl, 0, me.id), ...describeInternals(agreement, me.id) };
    const data = {
      view: 'agreement', side: 'staff', actions: session.config.viewActions, entityId: entity ?? null, notice: notice ?? null,
      // The view needs the whole document and the redline positions.
      agreement: { ...detail, content: agreement.content, nextContentOffset: undefined, anchors: Object.fromEntries(agreement.suggestions.map((item) => [item.id, item.anchor])), reviewRound: agreement.reviewRound },
      you: { id: me.id, name: me.name, participantId: agreement.createdByParticipantId },
      audit,
    };
    const open = detail.openRedlines;
    return view(data, `Showing "${agreement.title}" (${agreement.status}, ${open} open redline${open === 1 ? '' : 's'}). Use get_agreement to read its text.`, session.config.viewActions
      ? { 'openclm/ticket': session.tickets.issue(session.subject, entity ?? '', agreement) }
      : undefined);
  }

  register(server, 'show_agreements', {
    title: 'Agreements', description: 'Open an interactive list of agreements by status.', annotations: READ,
    inputSchema: { status: z.string().optional(), entityId }, _meta: { ui: { resourceUri: APP_URI } },
  }, (async (args: { status?: string; entityId?: string }) => guarded(async () => {
    const agreements = (await api(args.entityId).get<Agreement[]>('/v1/agreements')).map(summarizeAgreement).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return view({ view: 'agreements', entityId: args.entityId ?? null, status: args.status ?? null, agreements }, `Showing ${agreements.length} agreements. Use list_agreements to read them.`);
  })) as never);

  register(server, 'review_agreement', {
    title: 'Review agreement',
    description: 'Open one agreement to read redlines, accept or reject them, comment, send it to the other side, open signature and sign.',
    annotations: READ, inputSchema: { agreementId: id, entityId }, _meta: { ui: { resourceUri: APP_URI } },
  }, (async (args: { agreementId: string; entityId?: string }) => guarded(async () => agreementView(await api(args.entityId).agreement(args.agreementId), args.entityId))) as never);

  register(server, 'show_templates', {
    title: 'Templates', description: 'Open the template library, to read templates and start an agreement from one.', annotations: READ,
    inputSchema: { entityId }, _meta: { ui: { resourceUri: APP_URI } },
  }, (async (args: { entityId?: string }) => guarded(async () => {
    const templates = await api(args.entityId).get<Template[]>('/v1/templates');
    const latest = [...new Map([...templates].sort((a, b) => a.version - b.version).map((item) => [item.key, item])).values()];
    return view({ view: 'templates', entityId: args.entityId ?? null, templates: latest }, `Showing ${latest.length} templates.`);
  })) as never);

  /**
   * Actions for the view's buttons only. `visibility: ['app']` hides them from the model, and the
   * ticket check still refuses a host that ignores that.
   */
  function action<Shape extends Record<string, z.ZodType>>(
    name: string, description: string, shape: Shape,
    run: (args: Record<string, any>, agreement: Agreement, base: string, client: Session['client']) => Promise<string>,
  ): void {
    if (!session.config.viewActions) return;
    register(server, name, {
      description, annotations: CONSEQUENTIAL,
      inputSchema: { agreementId: id, ticket: z.string(), entityId, ...shape },
      _meta: { ui: { resourceUri: APP_URI, visibility: ['app'] } },
    }, (async (args: Record<string, any>) => guarded(async () => {
      const client = api(args.entityId);
      const agreement = await client.agreement(args.agreementId);
      session.tickets.verify(args.ticket, session.subject, args.entityId ?? '', agreement);
      const notice = await run(args, agreement, `/v1/agreements/${segment(agreement.id)}`, client);
      return agreementView(await client.agreement(agreement.id), args.entityId, notice);
    })) as never);
  }

  action('send_review', 'Send your redlines and comments to the counterparty.', { message: z.string().max(2000).default('') },
    async (args, agreement, base, client) => {
      // A draft has no review turn yet, so the first send opens one.
      if (agreement.status === 'draft') {
        await client.post(`${base}/review`);
        return 'Review opened for the other side. Invite their people under People & signing so they can see it.';
      }
      await client.post(`${base}/send-review`, { message: args.message });
      return 'Sent to the other side for review.';
    });

  // Decisions and replies on redlines already exchanged show up for the other side at once, so they are button-only too.
  action('resolve_redline', 'Accept or reject a redline.', { redlineId: id, resolution: z.enum(['accepted', 'rejected']) },
    async (args, _agreement, base, client) => { await client.post(`${base}/suggestions/${segment(args.redlineId)}/resolve`, { resolution: args.resolution }); return `Redline ${args.resolution}.`; });

  action('reply_to_redline', 'Reply in a redline thread.', { redlineId: id, body: z.string().min(1).max(4000) },
    async (args, _agreement, base, client) => { await client.post(`${base}/suggestions/${segment(args.redlineId)}/messages`, { body: args.body }); return 'Reply posted.'; });

  action('resolve_comment', 'Mark a comment as dealt with.', { commentId: id },
    async (args, _agreement, base, client) => { await client.post(`${base}/comments/${segment(args.commentId)}/resolve`); return 'Comment resolved.'; });

  action('invite_participant', 'Email someone a link to review or sign.', { participantId: id },
    async (args, agreement, base, client) => {
      // The response carries the recipient's private link. It is dropped here on purpose.
      await client.post(`${base}/participants/${segment(args.participantId)}/invite`);
      const invitee = agreement.participants.find((item) => item.id === args.participantId);
      return `Invitation emailed to ${invitee?.email ?? 'the participant'}.`;
    });

  action('open_signature', 'Lock the text so your side can sign before anyone else is asked.', {},
    async (_args, _agreement, base, client) => { await client.post(`${base}/prepare-for-signature`); return 'The text is locked and open for signature.'; });

  action('request_signatures', 'Ask the other signatories to sign.', {},
    async (_args, _agreement, base, client) => { await client.post(`${base}/send-for-signature`); return 'Signature requests sent.'; });

  action('accept_party_details', 'Accept company details the counterparty proposed.', { partyId: id },
    async (args, _agreement, base, client) => { await client.post(`${base}/parties/${segment(args.partyId)}/accept-entity`); return 'Company details updated.'; });

  action('sign_agreement', 'Sign as your company\'s signatory.', { typedName: z.string().min(2).max(160), intentConfirmed: z.boolean() },
    async (args, agreement, base, client) => {
      if (args.intentConfirmed !== true) throw new Error('Confirm that you intend to sign.');
      const signer = ownSigner(agreement, (await session.client.get<Me>('/v1/me')).id);
      if (!signer) throw new Error('You are not chosen to sign this agreement for your company. Someone who can edit it can add you in the web app.');
      await client.post(`${base}/sign`, { participantId: signer.id, intentConfirmed: true, contentSha256: agreement.contentSha256, signature: { method: 'typed', typedName: args.typedName, imageDataUrl: null } });
      return 'Signed.';
    });
}
