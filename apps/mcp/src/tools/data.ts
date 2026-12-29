import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { segment } from '../api.js';
import { describeAgreement, locate, summarizeAgreement } from '../present.js';
import type { Session } from '../server.js';
import type { Agreement, Me, Template } from '../types.js';
import { entityId, guarded, id, json } from './shared.js';

const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

const person = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(160).optional(),
  title: z.string().max(160).optional(),
  role: z.enum(['owner', 'reviewer', 'signatory']).default('signatory'),
  required: z.boolean().default(true),
});

export function registerDataTools(server: McpServer, session: Session): void {
  const api = (entity: string | undefined) => session.client.forEntity(entity);
  const agreementResult = (agreement: Agreement) => json(describeAgreement(agreement, session.config.webUrl));
  /** Registers a tool whose result is one updated agreement, addressed by a path under it. */
  const onAgreement = <Shape extends z.ZodRawShape>(
    name: string, description: string, annotations: ToolAnnotations, shape: Shape,
    run: (args: Record<string, any>, base: string, client: Session['client']) => Promise<Agreement>,
  ) => {
    server.registerTool(name, { description, annotations, inputSchema: { agreementId: id, entityId, ...shape } }, (async (args: Record<string, any>) => guarded(async () => {
      const client = api(args.entityId);
      return agreementResult(await run(args, `/v1/agreements/${segment(args.agreementId)}`, client));
    })) as never);
  };

  server.registerTool('whoami', { description: 'The signed-in person and the companies (entities) they can act for.', annotations: READ, inputSchema: {} },
    async () => guarded(async () => {
      const me = await session.client.get<Me>('/v1/me');
      return json({ name: me.name, email: me.email, activeEntityId: me.activeEntityId, entities: me.entities.map((item) => ({ entityId: item.entityId, name: item.entity.legalName, roles: item.roles })) });
    }));

  server.registerTool('my_work', { description: 'Agreements waiting on the signed-in person across companies.', annotations: READ, inputSchema: {} },
    async () => guarded(async () => json(await session.client.get('/v1/my-work'))));

  server.registerTool('list_agreements', {
    description: 'List agreements with status, counterparty, open redline and signature counts.', annotations: READ,
    inputSchema: { status: z.string().optional().describe('draft, in_review, ready_for_signature, out_for_signature, partially_signed, executed, declined, voided or expired'), search: z.string().optional().describe('Match on title or counterparty'), entityId },
  }, async (args) => guarded(async () => {
    const all = (await api(args.entityId).get<Agreement[]>('/v1/agreements')).map(summarizeAgreement);
    const needle = args.search?.toLowerCase();
    return json(all.filter((item) => (!args.status || item.status === args.status) && (!needle || `${item.title} ${item.counterparty}`.toLowerCase().includes(needle))));
  }));

  server.registerTool('get_agreement', {
    description: 'One agreement: text, parties, participants, redlines and comments. Long text is paged with contentOffset.', annotations: READ,
    inputSchema: { agreementId: id, contentOffset: z.number().int().nonnegative().optional(), entityId },
  }, async (args) => guarded(async () => json(describeAgreement(await api(args.entityId).agreement(args.agreementId), session.config.webUrl, args.contentOffset))));

  server.registerTool('get_audit_trail', { description: 'The recorded history of an agreement.', annotations: READ, inputSchema: { agreementId: id, entityId } },
    async (args) => guarded(async () => json(await api(args.entityId).get(`/v1/agreements/${segment(args.agreementId)}/audit-events`))));

  server.registerTool('list_invitations', { description: 'Invitations sent for an agreement and whether they were accepted.', annotations: READ, inputSchema: { agreementId: id, entityId } },
    async (args) => guarded(async () => json(await api(args.entityId).get(`/v1/agreements/${segment(args.agreementId)}/invitations`))));

  server.registerTool('list_artifacts', { description: 'Signed PDFs and evidence files of an executed agreement.', annotations: READ, inputSchema: { agreementId: id, entityId } },
    async (args) => guarded(async () => json(await api(args.entityId).get(`/v1/agreements/${segment(args.agreementId)}/artifacts`))));

  server.registerTool('download_artifact', { description: 'Fetch one file listed by list_artifacts.', annotations: READ, inputSchema: { agreementId: id, artifactId: id, entityId } },
    async (args) => guarded(async () => {
      const path = `/v1/agreements/${segment(args.agreementId)}/artifacts/${segment(args.artifactId)}/content`;
      const response = await api(args.entityId).raw('GET', path);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > 5_000_000) throw new Error('This file is too large to return here. Download it from the web app.');
      return { content: [{ type: 'resource', resource: { uri: `openclm://agreements/${args.agreementId}/artifacts/${args.artifactId}`, mimeType: response.headers.get('content-type') ?? 'application/octet-stream', blob: bytes.toString('base64') } }] };
    }));

  server.registerTool('list_templates', { description: 'Contract templates and their versions.', annotations: READ, inputSchema: { entityId } },
    async (args) => guarded(async () => json((await api(args.entityId).get<Template[]>('/v1/templates')).map(({ content, ...rest }) => ({ ...rest, contentLength: content.length })))));

  server.registerTool('get_template', { description: 'Full text of a template (latest version unless one is given).', annotations: READ, inputSchema: { key: z.string(), version: z.number().int().positive().optional(), entityId } },
    async (args) => guarded(async () => {
      const match = (await api(args.entityId).get<Template[]>('/v1/templates'))
        .filter((item) => item.key === args.key && (!args.version || item.version === args.version))
        .sort((a, b) => b.version - a.version)[0];
      if (!match) throw new Error('No such template.');
      return json(match);
    }));

  server.registerTool('list_notifications', { description: 'Your OpenCLM notifications, newest first.', annotations: READ, inputSchema: { unreadOnly: z.boolean().default(true), entityId } },
    async (args) => guarded(async () => {
      const all = await api(args.entityId).get<Array<{ readAt: string | null }>>('/v1/notifications');
      return json(args.unreadOnly ? all.filter((item) => !item.readAt) : all);
    }));

  server.registerTool('mark_notifications_read', { description: 'Mark all your notifications as read.', annotations: WRITE, inputSchema: { entityId } },
    async (args) => guarded(async () => json(await api(args.entityId).post('/v1/notifications/read-all'))));

  server.registerTool('create_template', {
    description: 'Save a new template, or a new version of an existing key. Variables such as {{counterparty.legal_name}} are filled in per agreement.', annotations: WRITE,
    inputSchema: { key: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), name: z.string().min(1).max(160), description: z.string().max(500).default(''), content: z.string().min(1), entityId },
  }, async ({ entityId: entity, ...template }) => guarded(async () => json(await api(entity).post('/v1/templates', template))));

  server.registerTool('create_agreement', {
    description: 'Create a draft agreement from a template. Nothing is sent. With a counterparty, you are added as your company\'s signatory.', annotations: WRITE,
    inputSchema: {
      title: z.string().min(1).max(200),
      templateKey: z.string(),
      counterparty: z.object({
        legalName: z.string().min(1).max(240).optional(),
        businessAddress: z.string().max(500).optional(),
        jurisdiction: z.string().max(100).optional(),
        registrationNumber: z.string().max(100).optional(),
        people: z.array(person).min(1),
      }),
      entityId,
    },
  }, async (args) => guarded(async () => {
    const { people, ...entity } = args.counterparty;
    const signers = people.filter((item) => item.role === 'signatory').length;
    const agreement = await api(args.entityId).post<Agreement>('/v1/agreements', {
      title: args.title, templateKey: args.templateKey,
      parties: [{ role: 'counterparty', entity: Object.fromEntries(Object.entries(entity).filter(([, value]) => value)), minimumSignatures: Math.min(1, signers), participants: people }],
    });
    return agreementResult(agreement);
  }));

  onAgreement('add_redline', 'Propose replacing a passage. It must be your turn in review. Quote originalText exactly; an empty replacementText deletes it.', WRITE,
    { originalText: z.string().min(1), replacementText: z.string(), comment: z.string().max(2000).default(''), occurrence: z.number().int().positive().optional().describe('Which match, when the passage repeats') },
    async (args, base, client) => {
      const current = await client.agreement(args.agreementId);
      // Only on your own turn is a new redline hidden from the other side until it is sent.
      if (current.status === 'in_review' && current.reviewAssignedTo !== 'sender') throw new Error('It is not your turn to review this agreement.');
      const anchor = locate(current.content, args.originalText, args.occurrence);
      return client.post<Agreement>(`${base}/suggestions`, { authorSubjectId: session.subject, originalText: args.originalText, replacementText: args.replacementText, comment: args.comment, anchor });
    });
  onAgreement('edit_redline', 'Change one of your own unsent redlines.', WRITE,
    { redlineId: id, replacementText: z.string(), comment: z.string().max(2000).default('') },
    (args, base, client) => client.patch(`${base}/suggestions/${segment(args.redlineId)}`, { replacementText: args.replacementText, comment: args.comment }));
  onAgreement('delete_redline', 'Remove one of your own unsent redlines.', DESTRUCTIVE, { redlineId: id },
    (args, base, client) => client.delete(`${base}/suggestions/${segment(args.redlineId)}`));
  onAgreement('add_comment', 'Add a comment on the whole document.', WRITE, { body: z.string().min(1).max(4000) },
    (args, base, client) => client.post(`${base}/comments`, { body: args.body }));
  onAgreement('edit_comment', 'Change one of your own unsent comments.', WRITE, { commentId: id, body: z.string().min(1).max(4000) },
    (args, base, client) => client.patch(`${base}/comments/${segment(args.commentId)}`, { body: args.body }));
  onAgreement('delete_comment', 'Remove one of your own unsent comments.', DESTRUCTIVE, { commentId: id },
    (args, base, client) => client.delete(`${base}/comments/${segment(args.commentId)}`));
  onAgreement('finalize_agreement', 'Rebuild the completion record of an executed agreement if it is missing.', WRITE, {},
    (_args, base, client) => client.post(`${base}/finalize`));
}
