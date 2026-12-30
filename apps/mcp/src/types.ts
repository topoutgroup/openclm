/** The parts of the OpenCLM API responses this server reads. Unknown fields pass through untouched. */
export interface Participant {
  id: string; personId: string | null; email: string; name: string; role: 'owner' | 'reviewer' | 'signatory';
  required: boolean; status: string; signedAt: string | null; partyId: string | null; title: string | null;
}
export interface Party {
  id: string; role: 'sender' | 'counterparty'; status: string; minimumSignatures: number;
  entity: { legalName: string; verificationStatus?: string; businessAddress?: string | null; proposedDetails?: Record<string, unknown> | null };
}
export interface Message { id: string; authorName: string; body: string; createdAt: string }
export interface Suggestion {
  id: string; authorSubjectId: string; originalText: string; replacementText: string; comment: string; status: string;
  anchor: { start: number; end: number; revision: number } | null; messages: Message[]; reviewRound: number;
  inResponseToSuggestionIds: string[];
}
export interface DocumentComment { id: string; authorId: string; authorName: string; body: string; status: string; messages: Message[]; reviewRound: number }
export interface Agreement {
  id: string; title: string; templateKey: string; templateVersion: number; status: string; revision: number;
  content: string; contentSha256: string; participants: Participant[]; parties: Party[]; suggestions: Suggestion[];
  documentComments: DocumentComment[]; reviewRound: number; reviewAssignedTo: 'sender' | 'counterparty' | null;
  createdByParticipantId: string | null; createdAt: string; updatedAt: string; executedAt: string | null;
  verificationCode: string | null; keyDates: { expiresOn: string | null; renewsOn: string | null } | null;
  /** Set when the agreement uses a Word file. Drafts are the sender's unsent changes. */
  document?: { fileName: string; text: string } | null; documentDraft?: { fileName: string; text: string } | null;
  fields?: Record<string, string>; fieldsDraft?: Record<string, string> | null;
  /** The sender's internal arrangements. Never sent to the other side. */
  ownerAccountId?: string | null; access?: { visibility: 'company' | 'restricted'; accountIds: string[] }; approvals?: Approval[];
}
export interface Approval {
  contentSha256: string; requestedBy: { name: string }; requestedAt: string; withdrawnAt: string | null;
  approvers: Array<{ name: string; decision: 'approved' | 'changes_requested' | null; note: string; decidedAt: string | null }>;
}
export interface CompanyPositions {
  positions: Array<{ topic: string; standard: string; fallback: string | null; never: string | null }>;
  updatedBy: string | null; updatedAt: string | null;
}
export interface ExternalContract {
  id: string; tenantId: string; title: string; counterparty: string; platform: string; signedOn: string; link: string | null; reference: string | null;
  notes: string | null; expiresOn: string | null; renewsOn: string | null; file: { fileName: string; sha256: string; sizeBytes: number } | null;
  addedBy: string; createdAt: string; updatedBy: string; updatedAt: string;
}
export interface Template { id: string; key: string; name: string; version: number; description: string; content: string; createdAt: string }
export interface Me {
  id: string; email: string; name: string; activeEntityId: string | null;
  entities: Array<{ entityId: string; roles: string[]; entity: { legalName: string } }>;
}
