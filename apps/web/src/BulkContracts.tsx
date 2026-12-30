import { useEffect, useState, type FormEvent } from "react";
import { Download, Trash2, X } from "lucide-react";
import { MAX_CONTRACTS_PER_REQUEST, type ContractDeletion, type ContractDeletionResult, type ContractRef } from "@bytecrunch/contracts-domain";
import { api } from "./api";
import { BusyMark, Dialog, IconButton } from "./components";

export const contractKey = ({ kind, id }: ContractRef) => `${kind}:${id}`;
const count = (value: number) => `${value} ${value === 1 ? "contract" : "contracts"}`;
const messageOf = (cause: unknown, fallback: string) => cause instanceof Error ? cause.message : fallback;

export function BulkBar({ selected, canDelete, onClear, onDeleted, onError }: {
  selected: ContractRef[]; canDelete: boolean; onClear: () => void; onDeleted: (contracts: ContractRef[]) => void; onError: (message: string | undefined) => void;
}) {
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const tooMany = selected.length > MAX_CONTRACTS_PER_REQUEST;
  async function exportSelected() {
    setExporting(true); onError(undefined);
    try { await api.exportContracts(selected); } catch (cause) { onError(messageOf(cause, "The export failed.")); } finally { setExporting(false); }
  }
  // The dialog stays outside the bar: the bar has its own stacking level, and goes away once everything selected is deleted.
  return <>
    {selected.length > 0 && <div className="bulk-bar" role="region" aria-label="Selected contracts">
      <strong aria-live="polite">{count(selected.length)} selected</strong>
      {tooMany && <small>Choose up to {MAX_CONTRACTS_PER_REQUEST} at a time.</small>}
      <button type="button" className="button button-secondary button-small" disabled={exporting || tooMany} onClick={() => void exportSelected()}>{exporting ? <><BusyMark /> Exporting…</> : <><Download /> Export</>}</button>
      {canDelete && <button type="button" className="button button-secondary button-small" disabled={exporting || tooMany} onClick={() => setDeleting(true)}><Trash2 /> Delete…</button>}
      <button type="button" className="text-button" disabled={exporting} onClick={onClear}>Clear selection</button>
    </div>}
    {deleting && <DeleteContractsDialog contracts={selected} onClose={() => setDeleting(false)} onDeleted={onDeleted} />}
  </>;
}

function KeptList({ items }: { items: ContractDeletionResult[] }) {
  return <ul className="kept-contracts">{items.map((item) => <li key={contractKey(item)}><strong>{item.title ?? "Unknown contract"}</strong><span>{item.reason}</span></li>)}</ul>;
}

function DeleteContractsDialog({ contracts, onClose, onDeleted }: { contracts: ContractRef[]; onClose: () => void; onDeleted: (contracts: ContractRef[]) => void }) {
  // Fixed when the dialog opens: the page's own selection shrinks as contracts are deleted.
  const [chosen] = useState(contracts);
  const [plan, setPlan] = useState<ContractDeletionResult[]>();
  const [outcome, setOutcome] = useState<ContractDeletionResult[]>();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState<"export" | "delete">();
  const [error, setError] = useState<string>();
  useEffect(() => {
    api.checkContractDeletion(chosen).then(setPlan, (cause: unknown) => setError(messageOf(cause, "Could not check these contracts.")));
  }, [chosen]);
  const deletable = plan?.filter((item) => !item.reason) ?? [];
  const kept = (outcome ?? plan)?.filter((item) => item.reason) ?? [];
  const refs = deletable.map(({ kind, id }) => ({ kind, id }));

  async function run(action: "export" | "delete", work: () => Promise<void>) {
    setBusy(action); setError(undefined);
    try { await work(); } catch (cause) { setError(messageOf(cause, "Action failed.")); } finally { setBusy(undefined); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void run("delete", async () => {
      const results = await api.deleteContracts(refs); setOutcome(results);
      onDeleted(results.filter((item) => !item.reason).map(({ kind, id }) => ({ kind, id })));
    });
  }
  const deletedCount = outcome?.filter((item) => !item.reason).length ?? 0;

  return (
    <Dialog labelledBy="delete-contracts-heading" onClose={onClose} busy={Boolean(busy)}>
      <header>
        <div><span className="bc-eyebrow bc-text-orange">// DELETE</span><h2 id="delete-contracts-heading">{outcome ? `${count(deletedCount)} deleted` : "Delete contracts"}</h2></div>
        <IconButton label="Close delete dialog" disabled={Boolean(busy)} onClick={onClose}><X /></IconButton>
      </header>
      <form onSubmit={submit}>
        {!plan && !error && <div className="member-loading"><BusyMark /> Checking what can be deleted…</div>}
        {plan && !outcome && (deletable.length ? <>
          <p><strong>{count(deletable.length)}</strong> will be deleted for good, with their files, comments and signing records. This cannot be undone.</p>
          <ul className="kept-contracts">{deletable.map((item) => <li key={contractKey(item)}><strong>{item.title}</strong></li>)}</ul>
          <p>The other party can no longer open them here, and their verification links stop working. The title, the counterparty, the date and your name stay in the deletion log.</p>
        </> : <p>None of these contracts can be deleted now.</p>)}
        {kept.length > 0 && <><p><strong>{count(kept.length)}</strong> {outcome ? "stayed" : "will stay"}:</p><KeptList items={kept} /></>}
        {plan && !outcome && deletable.length > 0 && <label>Type DELETE to confirm<input required pattern="DELETE" autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} /></label>}
        {error && <div className="inline-error" role="alert">{error}</div>}
        <footer>
          {outcome || (plan && !deletable.length) ? <button type="button" className="button button-secondary" onClick={onClose}>Close</button> : <>
            <button type="button" className="button button-secondary" disabled={Boolean(busy)} onClick={onClose}>Cancel</button>
            <button type="button" className="button button-secondary" disabled={Boolean(busy) || !deletable.length} onClick={() => void run("export", () => api.exportContracts(refs))}>{busy === "export" ? <><BusyMark /> Exporting…</> : <><Download /> Export these first</>}</button>
            <button className="button button-danger" disabled={Boolean(busy) || !deletable.length || typed !== "DELETE"}>{busy === "delete" ? <><BusyMark /> Deleting…</> : <><Trash2 /> Delete {deletable.length || ""}</>}</button>
          </>}
        </footer>
      </form>
    </Dialog>
  );
}

/** For administrators: which contracts were deleted, and by whom. */
export function DeletionLog({ onError }: { onError: (message: string | undefined) => void }) {
  const [deletions, setDeletions] = useState<ContractDeletion[]>();
  useEffect(() => { api.contractDeletions().then(setDeletions, (cause: unknown) => onError(messageOf(cause, "Could not load the deletion log."))); }, []);
  return (
    <section className="settings-form">
      <span className="bc-eyebrow">// RECORDS</span>
      <h2>Deleted contracts</h2>
      {deletions?.length ? <>
        <p>The most recent deletions. The contracts themselves cannot be brought back from here.</p>
        {deletions.map((item) => <div className="installation-row" key={item.id}>
          <span><strong>{item.title}</strong><small>{[item.counterparty, item.kind === "external" ? "signed elsewhere" : item.status?.replaceAll("_", " ")].filter(Boolean).join(" · ")}</small></span>
          <span><small>{item.deletedBy}</small><time dateTime={item.deletedAt}>{new Date(item.deletedAt).toLocaleString()}</time></span>
        </div>)}
      </> : deletions && <p>No contracts have been deleted.</p>}
    </section>
  );
}
