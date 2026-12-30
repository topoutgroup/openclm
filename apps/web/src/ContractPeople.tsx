import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Check, Save, X } from "lucide-react";
import {
  approvalBlock,
  approvalStateOf,
  canManageContract,
  companySignersOf,
  currentApproval,
  ownerAccountIdOf,
  senderPartyOf,
  type Agreement,
  type Colleague,
  type ContractAccess,
  type ContractRules,
  type CustomerEntity,
  type EntityPermission,
  type ExternalContract,
} from "@bytecrunch/contracts-domain";
import { api, type User } from "./api";
import { BusyMark, Dialog, IconButton } from "./components";

export type Person = { accountId: string; permissions: EntityPermission[] };
export function personOf(user: User): Person {
  return { accountId: user.id, permissions: user.entities.find((item) => item.entityId === user.activeEntityId)?.permissions ?? [] };
}
export const mySignerOn = (agreement: Agreement, accountId: string) =>
  companySignersOf(agreement).find((item) => item.personId === accountId && item.status !== "signed");
/** The approver entry that still needs this person's answer. */
export const myOpenApproval = (agreement: Agreement, accountId: string) =>
  approvalStateOf(agreement) === "pending" && !CLOSED.includes(agreement.status) ? currentApproval(agreement)?.approvers.find((item) => item.accountId === accountId && !item.decision) : undefined;
const CLOSED: Agreement["status"][] = ["executed", "declined", "voided", "expired"];
const day = (value: string) => new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" });

export function useColleagues(): Colleague[] | undefined {
  const [colleagues, setColleagues] = useState<Colleague[]>();
  useEffect(() => { let current = true; api.colleagues().then((items) => { if (current) setColleagues(items); }, () => { if (current) setColleagues([]); }); return () => { current = false; }; }, []);
  return colleagues;
}

/** Choose one or several colleagues. People who can't be chosen stay visible with the reason. */
export function ColleaguePicker({ colleagues, chosen, onChange, single = false, unavailable }: {
  colleagues: Colleague[]; chosen: string[]; onChange: (accountIds: string[]) => void; single?: boolean; unavailable?: (colleague: Colleague) => string | undefined;
}) {
  const [filter, setFilter] = useState("");
  const text = filter.trim().toLowerCase();
  const shown = colleagues.filter((item) => !text || `${item.name} ${item.email}`.toLowerCase().includes(text));
  return (
    <div className="colleague-picker">
      {colleagues.length > 8 && <input type="search" aria-label="Find a colleague" placeholder="Find a colleague" value={filter} onChange={(event) => setFilter(event.target.value)} />}
      <div role="group" aria-label="Colleagues">
        {shown.map((item) => {
          const reason = unavailable?.(item); const checked = chosen.includes(item.accountId);
          return (
            <label key={item.accountId}>
              <input type={single ? "radio" : "checkbox"} name="colleague" checked={checked} disabled={Boolean(reason) && !checked}
                onChange={() => onChange(single ? [item.accountId] : checked ? chosen.filter((id) => id !== item.accountId) : [...chosen, item.accountId])} />
              <span><strong>{item.name}</strong><small>{reason ?? item.email}</small></span>
            </label>
          );
        })}
        {!shown.length && <p>No colleague matches.</p>}
      </div>
    </div>
  );
}

function PeopleDialog({ title, eyebrow, save, disabled, onSave, onClose, children }: { title: string; eyebrow: string; save: string; disabled?: boolean; onSave: () => Promise<void>; onClose: () => void; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(undefined);
    try { await onSave(); onClose(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save this."); setBusy(false); }
  }
  return (
    <Dialog labelledBy="people-heading" onClose={onClose} busy={busy}>
      <header><div><span className="bc-eyebrow bc-text-blue">// {eyebrow}</span><h2 id="people-heading">{title}</h2></div><IconButton label="Close" disabled={busy} onClick={onClose}><X /></IconButton></header>
      <form onSubmit={(event) => void submit(event)}>
        {children}
        {error && <div className="inline-error" role="alert">{error}</div>}
        <footer><button type="button" className="button button-secondary" disabled={busy} onClick={onClose}>Cancel</button><button className="button button-accent" disabled={busy || disabled}>{busy ? <><BusyMark /> Saving…</> : save}</button></footer>
      </form>
    </Dialog>
  );
}

function OwnerDialog({ colleagues, ownerId, access, onSave, onClose }: { colleagues: Colleague[]; ownerId: string | null; access: ContractAccess; onSave: (accountId: string) => Promise<void>; onClose: () => void }) {
  const [chosen, setChosen] = useState<string[]>([]);
  return (
    <PeopleDialog eyebrow="OWNER" title="Hand over this contract" save="Hand over" disabled={!chosen.length} onClose={onClose} onSave={() => onSave(chosen[0]!)}>
      <p>The new owner gets its notifications and decides who can open it.{access.visibility === "restricted" ? " Access to this contract is limited, so you may no longer be able to open it yourself." : ""}</p>
      <ColleaguePicker single colleagues={colleagues} chosen={chosen} onChange={setChosen} unavailable={(item) => item.accountId === ownerId ? "Owns it now" : item.canWrite ? undefined : "Their role cannot work on contracts"} />
    </PeopleDialog>
  );
}

function AccessDialog({ colleagues, access, always, onSave, onClose }: { colleagues: Colleague[]; access: ContractAccess; always: Set<string>; onSave: (access: ContractAccess) => Promise<void>; onClose: () => void }) {
  const [visibility, setVisibility] = useState(access.visibility);
  // Someone who has left the company cannot be saved again.
  const [accountIds, setAccountIds] = useState(access.accountIds.filter((id) => colleagues.some((item) => item.accountId === id)));
  return (
    <PeopleDialog eyebrow="ACCESS" title="Who can open this contract?" save="Save access" onClose={onClose} onSave={() => onSave({ visibility, accountIds: visibility === "restricted" ? accountIds : [] })}>
      <div className="access-choice" role="radiogroup" aria-label="Who can open it">
        <label><input type="radio" name="visibility" checked={visibility === "company"} onChange={() => setVisibility("company")} /><span><strong>Everyone in the company</strong><small>Any member who can read contracts.</small></span></label>
        <label><input type="radio" name="visibility" checked={visibility === "restricted"} onChange={() => setVisibility("restricted")} /><span><strong>Only some people</strong><small>The owner, your signers, people asked to approve it, administrators, and anyone you add below.</small></span></label>
      </div>
      {visibility === "restricted" && <ColleaguePicker colleagues={colleagues.filter((item) => !always.has(item.accountId) && !item.isAdministrator)} chosen={accountIds} onChange={setAccountIds} />}
    </PeopleDialog>
  );
}

function OwnerAndAccess({ contract, ownerId, always, colleagues, person, open = true, onOwner, onAccess }: {
  contract: { access: ContractAccess } & (Agreement | ExternalContract); ownerId: string | null; always: Set<string>; colleagues: Colleague[] | undefined; person: Person; open?: boolean;
  onOwner: (accountId: string) => Promise<void>; onAccess: (access: ContractAccess) => Promise<void>;
}) {
  const [dialog, setDialog] = useState<"owner" | "access">();
  const owner = colleagues?.find((item) => item.accountId === ownerId);
  const extra = colleagues?.filter((item) => contract.access.accountIds.includes(item.accountId)).map((item) => item.name) ?? [];
  const canManage = canManageContract(contract, person);
  return (
    <div className="key-dates">
      <span className="bc-eyebrow">// OWNER & ACCESS</span>
      {colleagues && <p>{owner ? `Owned by ${owner.accountId === person.accountId ? "you" : owner.name}.` : ownerId ? "Its owner is no longer in the company. Administrators get its notifications." : "No owner yet. An administrator can choose one."}{" "}
        {contract.access.visibility === "company" ? "Everyone in the company can open it." : `Access is limited${extra.length ? `. Also open to ${extra.join(", ")}` : ""}.`}</p>}
      {canManage && colleagues && <div className="people-actions">
        {open && <button className="button button-secondary button-small" onClick={() => setDialog("owner")}>Hand over</button>}
        <button className="button button-secondary button-small" onClick={() => setDialog("access")}>Change access</button>
      </div>}
      {dialog === "owner" && colleagues && <OwnerDialog colleagues={colleagues} ownerId={ownerId} access={contract.access} onClose={() => setDialog(undefined)} onSave={onOwner} />}
      {dialog === "access" && colleagues && <AccessDialog colleagues={colleagues} access={contract.access} always={always} onClose={() => setDialog(undefined)} onSave={onAccess} />}
    </div>
  );
}

export function ExternalContractPeople({ contract, person, onSaved }: { contract: ExternalContract; person: Person; onSaved: (contract: ExternalContract) => void }) {
  const colleagues = useColleagues();
  return <OwnerAndAccess contract={contract} ownerId={contract.ownerAccountId} always={new Set(contract.ownerAccountId ? [contract.ownerAccountId] : [])} colleagues={colleagues} person={person}
    onOwner={async (accountId) => onSaved(await api.changeExternalContractOwner(contract.id, accountId))} onAccess={async (access) => onSaved(await api.changeExternalContractAccess(contract.id, access))} />;
}

export type PeopleDialogKind = "signers" | "approval" | "decision";

/** Owner, access, company signers and internal approval of one agreement. The other party sees none of this. */
export function ContractPeoplePanel({ agreement, person, rules, dialog, onDialog, onUpdate }: {
  agreement: Agreement; person: Person; rules: ContractRules; dialog: PeopleDialogKind | undefined; onDialog: (dialog: PeopleDialogKind | undefined) => void; onUpdate: (agreement: Agreement) => void;
}) {
  const colleagues = useColleagues();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const canWrite = person.permissions.includes("agreements.write"); const open = !CLOSED.includes(agreement.status);
  const ownerId = ownerAccountIdOf(agreement); const signers = companySignersOf(agreement); const approval = currentApproval(agreement); const state = approvalStateOf(agreement);
  const always = new Set([ownerId, ...signers.map((item) => item.personId)].filter((id) => id !== null && id !== undefined));
  const mine = myOpenApproval(agreement, person.accountId);
  const block = open ? approvalBlock(agreement, rules) : null;
  async function withdraw() {
    if (!window.confirm("Withdraw this approval request?")) return;
    setBusy(true); setError(undefined);
    try { onUpdate(await api.withdrawApproval(agreement.id)); } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not withdraw the request."); } finally { setBusy(false); }
  }
  return (
    <>
      <div className="key-dates approval-panel">
        <span className="bc-eyebrow">// INTERNAL APPROVAL</span>
        {approval ? <>
          <p>{state === "approved" ? "Approved" : state === "pending" ? "Waiting for approval" : state === "changes_requested" ? "Changes requested" : "The contract changed after this request, so it no longer counts"} · asked by {approval.requestedBy.name} on {day(approval.requestedAt)}</p>
          {approval.message && <p>“{approval.message}”</p>}
          <ul>{approval.approvers.map((item) => <li key={item.accountId} className={item.decision ?? "open"}>
            <strong>{item.name}</strong><span>{item.decision === "approved" ? <><Check /> Approved</> : item.decision ? "Asked for changes" : "No answer yet"}{item.decidedAt ? ` · ${day(item.decidedAt)}` : ""}</span>
            {item.note && <p>{item.note}</p>}
          </li>)}</ul>
        </> : <p>{rules.approvalRequired ? "Your company requires approval before a contract is sent for signature or signed." : "Not requested."}</p>}
        {block && state === "approved" && <p>{block}</p>}
        {error && <div className="inline-error" role="alert">{error}</div>}
        {open && <div className="people-actions">
          {mine && <button className="button button-accent button-small" onClick={() => onDialog("decision")}>Answer request</button>}
          {canWrite && (state !== "pending" && (state !== "approved" || block)) && <button className="button button-secondary button-small" onClick={() => onDialog("approval")}>{approval ? "Ask again" : "Ask for approval"}</button>}
          {canWrite && approval && (approval.requestedBy.accountId === person.accountId || canManageContract(agreement, person)) && <button className="button button-secondary button-small" disabled={busy} onClick={() => void withdraw()}>Withdraw request</button>}
        </div>}
      </div>
      <OwnerAndAccess contract={agreement} ownerId={ownerId} always={always} colleagues={colleagues} person={person}
        onOwner={async (accountId) => onUpdate(await api.changeOwner(agreement.id, accountId, agreement.version))} onAccess={async (access) => onUpdate(await api.changeAccess(agreement.id, access, agreement.version))} />
      {dialog === "signers" && colleagues && <SignersDialog agreement={agreement} colleagues={colleagues} onClose={() => onDialog(undefined)} onSave={async (accountIds) => onUpdate(await api.changeSigners(agreement.id, accountIds, agreement.version))} />}
      {dialog === "approval" && colleagues && <RequestApprovalDialog colleagues={colleagues} rules={rules} accountId={person.accountId} onClose={() => onDialog(undefined)} onSave={async (accountIds, message) => onUpdate(await api.requestApproval(agreement.id, accountIds, message, agreement.version))} />}
      {dialog === "decision" && mine && <DecisionDialog agreement={agreement} onClose={() => onDialog(undefined)} onUpdate={onUpdate} />}
    </>
  );
}

/** Signers can be chosen until the first signature. */
export const canChooseSigners = (agreement: Agreement) => Boolean(senderPartyOf(agreement)) && !CLOSED.includes(agreement.status) && !agreement.participants.some((item) => item.signature || item.status === "signed");

function SignersDialog({ agreement, colleagues, onSave, onClose }: { agreement: Agreement; colleagues: Colleague[]; onSave: (accountIds: string[]) => Promise<void>; onClose: () => void }) {
  const [chosen, setChosen] = useState(companySignersOf(agreement).flatMap((item) => colleagues.some((colleague) => colleague.accountId === item.personId && colleague.canSign) ? [item.personId!] : []));
  return (
    <PeopleDialog eyebrow="SIGNERS" title="Who signs for your company?" save="Save signers" disabled={!chosen.length || chosen.length > 10} onClose={onClose} onSave={() => onSave(chosen)}>
      <p>Everyone you choose must sign.{agreement.status === "out_for_signature" ? " The signing PDF is made again with the new names, and new signers are told right away." : " They are asked when you send the contract for signature."}</p>
      <ColleaguePicker colleagues={colleagues} chosen={chosen} onChange={setChosen} unavailable={(item) => item.canSign ? undefined : "Needs the signatory role"} />
    </PeopleDialog>
  );
}

function RequestApprovalDialog({ colleagues, rules, accountId, onSave, onClose }: { colleagues: Colleague[]; rules: ContractRules; accountId: string; onSave: (accountIds: string[], message: string) => Promise<void>; onClose: () => void }) {
  const listed = (item: Colleague) => rules.approvalRequired && rules.approverAccountIds.includes(item.accountId);
  const others = colleagues.filter((item) => item.accountId !== accountId).sort((a, b) => Number(listed(b)) - Number(listed(a)));
  const approvers = others.filter(listed);
  const [chosen, setChosen] = useState<string[]>(approvers.length === 1 ? [approvers[0]!.accountId] : []);
  const [message, setMessage] = useState("");
  return (
    <PeopleDialog eyebrow="INTERNAL APPROVAL" title="Ask for approval" save="Send request" disabled={!chosen.length} onClose={onClose} onSave={() => onSave(chosen, message)}>
      <p>Everyone you choose must approve before your company sends or signs this contract. A later change to the text cancels the approval.{rules.approvalRequired ? ` Include someone from the approver list: ${approvers.map((item) => item.name).join(", ") || "nobody but you is on it, so ask an administrator to add someone"}.` : ""}</p>
      <ColleaguePicker colleagues={others} chosen={chosen} onChange={setChosen} />
      <label>Message<textarea rows={3} maxLength={2000} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Optional" /></label>
    </PeopleDialog>
  );
}

function DecisionDialog({ agreement, onUpdate, onClose }: { agreement: Agreement; onUpdate: (agreement: Agreement) => void; onClose: () => void }) {
  const [decision, setDecision] = useState<"approved" | "changes_requested">();
  const [note, setNote] = useState("");
  const approval = currentApproval(agreement)!;
  return (
    <PeopleDialog eyebrow="INTERNAL APPROVAL" title={`Approve ${agreement.title}?`} save="Send answer" disabled={!decision || (decision === "changes_requested" && !note.trim())} onClose={onClose}
      onSave={async () => onUpdate(await api.decideApproval(agreement.id, { decision: decision!, note, contentSha256: agreement.contentSha256 }))}>
      <p>{approval.requestedBy.name} asks you to approve revision {agreement.revision} as shown on this page. You can’t change your answer afterwards.</p>
      <div className="access-choice" role="radiogroup" aria-label="Your answer">
        <label><input type="radio" name="decision" checked={decision === "approved"} onChange={() => setDecision("approved")} /><span><strong>Approve</strong><small>Your company may send and sign this text.</small></span></label>
        <label><input type="radio" name="decision" checked={decision === "changes_requested"} onChange={() => setDecision("changes_requested")} /><span><strong>Ask for changes</strong><small>Say below what needs to change.</small></span></label>
      </div>
      <label>Note<textarea rows={3} maxLength={2000} required={decision === "changes_requested"} value={note} onChange={(event) => setNote(event.target.value)} placeholder={decision === "changes_requested" ? "What needs to change?" : "Optional"} /></label>
    </PeopleDialog>
  );
}

export function ContractRulesSettings({ entity, canManage, onSaved, onError }: { entity: CustomerEntity; canManage: boolean; onSaved: (entity: CustomerEntity) => void; onError: (message: string | undefined) => void }) {
  const colleagues = useColleagues();
  const [rules, setRules] = useState<ContractRules>(entity.contractRules);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const change = (values: Partial<ContractRules>) => { setSaved(false); setRules((current) => ({ ...current, ...values })); };
  // People who left the company drop off the list on the next save.
  const approverAccountIds = colleagues ? rules.approverAccountIds.filter((id) => colleagues.some((item) => item.accountId === id)) : rules.approverAccountIds;
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); onError(undefined);
    try { const next = await api.saveContractRules({ ...rules, approverAccountIds }); onSaved(next); setRules(next.contractRules); setSaved(true); }
    catch (cause) { onError(cause instanceof Error ? cause.message : "Could not save the contract rules."); }
    finally { setBusy(false); }
  }
  return (
    <form className="settings-form" onSubmit={(event) => void save(event)}>
      <span className="bc-eyebrow bc-text-orange">// CONTRACT RULES</span>
      <h2>Approval and access</h2>
      {!colleagues ? <p><BusyMark /> Loading…</p> : <>
        <fieldset disabled={!canManage || busy}>
          <div className="access-choice">
            <label><input type="checkbox" checked={rules.approvalRequired} onChange={(event) => change({ approvalRequired: event.target.checked })} /><span><strong>Require approval before signing</strong><small>Someone on the list below must approve the exact text before {entity.legalName} sends a contract for signature or signs it. This also applies to contracts already in progress.</small></span></label>
          </div>
          {(rules.approvalRequired || approverAccountIds.length > 0) && <div className="approver-list">
            <strong>Who can approve</strong>
            <small>Nobody can approve their own request, so choose at least two people.</small>
            <ColleaguePicker colleagues={colleagues} chosen={approverAccountIds} onChange={(ids) => change({ approverAccountIds: ids })} />
          </div>}
          <div className="access-choice" role="radiogroup" aria-label="Who can open new contracts">
            <strong>Who can open new contracts</strong>
            <label><input type="radio" name="default-visibility" checked={rules.newContractVisibility === "company"} onChange={() => change({ newContractVisibility: "company" })} /><span><strong>Everyone in the company</strong><small>The owner can limit a contract later.</small></span></label>
            <label><input type="radio" name="default-visibility" checked={rules.newContractVisibility === "restricted"} onChange={() => change({ newContractVisibility: "restricted" })} /><span><strong>Only the owner, signers, approvers and administrators</strong><small>The owner can add people. Contracts you already have stay as they are.</small></span></label>
          </div>
        </fieldset>
        {canManage ? <footer>
          <button className="button button-accent" disabled={busy || (rules.approvalRequired && !approverAccountIds.length)}>{busy ? <><BusyMark /> Saving…</> : <><Save /> Save contract rules</>}</button>
          <span role="status">{saved ? "Contract rules saved." : ""}</span>
        </footer> : <p>Only a company administrator can change these.</p>}
      </>}
    </form>
  );
}
