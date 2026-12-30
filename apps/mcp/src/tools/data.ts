import type { CallToolResult, McpServer, ToolAnnotations } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { segment } from '../api.js';
import { customFields, describeAgreement, describeOwnAgreement, locate, summarizeAgreement } from '../present.js';
import type { Session } from '../server.js';
import type { Agreement, CompanyPositions, ExternalContract, Me, Template } from '../types.js';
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

async function fileResult(response: Response, uri: string): Promise<CallToolResult> {
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 5_000_000) throw new Error('This file is too large to return here. Download it from the web app.');
  return { content: [{ type: 'resource', resource: { uri, mimeType: response.headers.get('content-type') ?? 'application/octet-stream', blob: bytes.toString('base64') } }] };
}
/** Only the values that were passed, so that leaving one out differs from clearing it. */
const given = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));

export function registerDataTools(server: McpServer, session: Session): void {
  const api = (entity: string | undefined) => session.client.forEntity(entity);
  const agreementResult = async (agreement: Agreement, contentOffset = 0) => json(describeOwnAgreement(agreement, session.config.webUrl, (await session.client.get<Me>('/v1/me')).id, contentOffset));
  /** Registers a tool whose result is one updated agreement, addressed by a path under it. */
  const onAgreement = <Shape extends Record<string, z.ZodType>>(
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

  server.registerTool('get_positions', {
    description: "The company's standard positions, such as liability caps and payment terms. Read them before you draft, write a template, review or negotiate. Internal: never put a fallback or a limit where the other party can read it.", annotations: READ, inputSchema: { entityId },
  }, async (args) => guarded(async () => {
    const { positions, updatedAt } = await api(args.entityId).get<CompanyPositions>('/v1/entity/positions');
    return json({
      positions, updatedAt,
      howToUse: positions.length
        ? 'Follow these over templates, past agreements and general practice. standard: what to ask for. fallback: what the company can accept instead; offer it only if the person agrees. never: do not draft, propose or recommend this. Internal: never put a fallback, a never or the existence of this list in a redline, comment, message or contract text. On topics not listed, say that no position is set.'
        : 'No positions are set. Say so if the person asks for the company\'s view. An administrator can add them in the web app under Settings, Positions.',
    });
  }));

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
  }, async (args) => guarded(async () => agreementResult(await api(args.entityId).agreement(args.agreementId), args.contentOffset)));

  server.registerTool('get_audit_trail', { description: 'The recorded history of an agreement.', annotations: READ, inputSchema: { agreementId: id, entityId } },
    async (args) => guarded(async () => json(await api(args.entityId).get(`/v1/agreements/${segment(args.agreementId)}/audit-events`))));

  server.registerTool('list_invitations', { description: 'Invitations sent for an agreement and whether they were accepted.', annotations: READ, inputSchema: { agreementId: id, entityId } },
    async (args) => guarded(async () => json(await api(args.entityId).get(`/v1/agreements/${segment(args.agreementId)}/invitations`))));

  server.registerTool('list_artifacts', { description: 'Signed PDFs and evidence files of an executed agreement.', annotations: READ, inputSchema: { agreementId: id, entityId } },
    async (args) => guarded(async () => json(await api(args.entityId).get(`/v1/agreements/${segment(args.agreementId)}/artifacts`))));

  server.registerTool('download_artifact', { description: 'Fetch one file listed by list_artifacts.', annotations: READ, inputSchema: { agreementId: id, artifactId: id, entityId } },
    async (args) => guarded(async () => {
      const path = `/v1/agreements/${segment(args.agreementId)}/artifacts/${segment(args.artifactId)}/content`;
      return fileResult(await api(args.entityId).raw('GET', path), `openclm://agreements/${args.agreementId}/artifacts/${args.artifactId}`);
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
    description: 'Save a new template, or a new version of an existing key. Variables such as {{counterparty.legal_name}} are filled in per agreement, and {{custom.project_name}} asks for a detail of its own.', annotations: WRITE,
    inputSchema: { key: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), name: z.string().min(1).max(160), description: z.string().max(500).default(''), content: z.string().min(1), entityId },
  }, async ({ entityId: entity, ...template }) => guarded(async () => json(await api(entity).post('/v1/templates', template))));

  server.registerTool('create_agreement', {
    description: 'Create a draft agreement from a template. Nothing is sent. With a counterparty, you are added as your company\'s signatory.', annotations: WRITE,
    inputSchema: {
      title: z.string().min(1).max(200),
      templateKey: z.string(),
      fields: z.record(z.string(), z.string().max(4000)).default({}).describe('A value for each {{custom.name}} in the template, keyed by name. An empty value leaves a blank line on purpose.'),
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
    // A text agreement takes these values only once, so a forgotten one must not become a blank line.
    const template = (await api(args.entityId).get<Template[]>('/v1/templates')).filter((item) => item.key === args.templateKey).sort((a, b) => b.version - a.version)[0];
    const missing = customFields(template?.content ?? '').filter((key) => !(key in args.fields));
    if (missing.length) throw new Error(`This template also needs: ${missing.join(', ')}. Ask the person for what you do not know, then pass each in "fields". An empty value leaves a blank line.`);
    const signers = people.filter((item) => item.role === 'signatory').length;
    const agreement = await api(args.entityId).post<Agreement>('/v1/agreements', {
      title: args.title, templateKey: args.templateKey, fields: args.fields,
      parties: [{ role: 'counterparty', entity: Object.fromEntries(Object.entries(entity).filter(([, value]) => value)), minimumSignatures: Math.min(1, signers), participants: people }],
    });
    return agreementResult(agreement);
  }));

  onAgreement('set_agreement_fields', 'Fill in or change template details ({{custom.name}}) of a Word agreement, in a draft or on your review turn. Details you leave out stay as they are. During review the change stays private until the person sends it.', WRITE,
    { fields: z.record(z.string(), z.string().max(4000)).describe('Values keyed by name, as listed in fields and missingFields of get_agreement') },
    async (args, base, client) => {
      const current = await client.agreement(args.agreementId);
      return client.put(`${base}/fields`, { fields: { ...(current.fieldsDraft ?? current.fields), ...args.fields }, base: current.fieldsDraft ?? current.fields });
    });

  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('YYYY-MM-DD');
  const keyDates = { expiresOn: day.nullable().optional(), renewsOn: day.nullable().optional() };
  onAgreement('set_agreement_dates', 'Set the expiry and renewal dates your company tracks for an agreement. The other side never sees them. Leave one out to keep it; null clears it.', WRITE, keyDates,
    async (args, base, client) => client.put(`${base}/key-dates`, { ...(await client.agreement(args.agreementId)).keyDates, ...given({ expiresOn: args.expiresOn, renewsOn: args.renewsOn }) }));

  // Contracts signed on another platform or on paper. Kept apart from agreements: nothing here is sent, signed or verified by OpenCLM.
  const contractResult = ({ tenantId: _, ...contract }: ExternalContract) => json({ ...contract, webUrl: `${session.config.webUrl}/?contract=${contract.id}` });
  const contractPath = (contractId: string) => `/v1/external-contracts/${segment(contractId)}`;
  const contractDetails = {
    title: z.string().min(1).max(200), counterparty: z.string().min(1).max(240),
    platform: z.string().min(1).max(100).describe('Where it was signed, such as DocuSign or on paper'), signedOn: day,
    link: z.string().url().max(2000).nullable().optional().describe('Web address of the contract on the other platform'),
    reference: z.string().max(255).nullable().optional(), notes: z.string().max(2000).nullable().optional(), ...keyDates,
  };
  const pdf = z.object({ fileName: z.string().min(5).max(255), contentBase64: z.string().min(1) }).optional().describe('The signed PDF, up to about 700 KB. The person can upload larger ones in the web app.');

  server.registerTool('list_external_contracts', {
    description: 'Contracts signed outside OpenCLM, with dates and where they were signed. list_agreements does not include them.', annotations: READ,
    inputSchema: { search: z.string().optional().describe('Match on title, counterparty, platform or reference'), endingBy: day.optional().describe('Only those that expire or renew on or before this date, YYYY-MM-DD'), entityId },
  }, async (args) => guarded(async () => {
    const needle = args.search?.toLowerCase(); const by = args.endingBy;
    const all = await api(args.entityId).get<ExternalContract[]>('/v1/external-contracts');
    return json(all.filter((item) => (!needle || [item.title, item.counterparty, item.platform, item.reference ?? ''].join(' ').toLowerCase().includes(needle))
      && (!by || [item.expiresOn, item.renewsOn].some((date) => date && date <= by))).map(({ tenantId: _, notes: __, ...item }) => item));
  }));
  server.registerTool('get_external_contract', { description: 'One contract signed outside OpenCLM.', annotations: READ, inputSchema: { contractId: id, entityId } },
    async (args) => guarded(async () => contractResult(await api(args.entityId).get(contractPath(args.contractId)))));
  server.registerTool('add_external_contract', {
    description: 'Record a contract that was already signed outside OpenCLM. Needs a link, a PDF, or both. Nothing is sent to anyone.', annotations: WRITE,
    inputSchema: { ...contractDetails, pdf, entityId },
  }, async ({ entityId: entity, pdf: file, ...details }) => guarded(async () => contractResult(await api(entity).post('/v1/external-contracts', given({ ...details, file })))));
  server.registerTool('update_external_contract', {
    description: 'Change details of a contract signed outside OpenCLM. Leave a detail out to keep it; null clears an optional one. A new PDF replaces the stored one.', annotations: DESTRUCTIVE,
    inputSchema: { contractId: id, ...z.object(contractDetails).partial().shape, pdf, entityId },
  }, async ({ entityId: entity, contractId, pdf: file, ...changes }) => guarded(async () => {
    const client = api(entity); const { file: _, ...current } = await client.get<ExternalContract>(contractPath(contractId));
    return contractResult(await client.put(contractPath(contractId), given({ ...current, ...given(changes), file })));
  }));
  server.registerTool('download_external_contract', { description: 'Fetch the stored PDF of a contract signed outside OpenCLM.', annotations: READ, inputSchema: { contractId: id, entityId } },
    async (args) => guarded(async () => fileResult(await api(args.entityId).raw('GET', `${contractPath(args.contractId)}/file`), `openclm://external-contracts/${args.contractId}`)));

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
