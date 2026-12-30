import { lazy, Suspense, useState, type FormEvent } from "react";
import { Download, ExternalLink, FileCheck2, Save, Trash2, X } from "lucide-react";
import { MAX_CONTRACT_PDF_BYTES, type ExternalContract, type KeyDates } from "@bytecrunch/contracts-domain";
import { api, toUpload } from "./api";
import { ExternalContractPeople, type Person } from "./ContractPeople";
import { BusyMark, Dialog, IconButton } from "./components";
import { KeyDateInputs, isoDay, keyDateLabel, keyDatesOf, showDate } from "./KeyDates";

const DocumentPreview = lazy(() => import("./DocumentPreview"));
const PLATFORMS = ["DocuSign", "Adobe Acrobat Sign", "Dropbox Sign", "PandaDoc", "Signed on paper"];

export function SignedElsewhereBadge() {
  return <span className="status-badge blue"><i />Signed elsewhere</span>;
}

/** Adds a contract signed outside the app, or edits one. */
export function ExternalContractDialog({ contract, onClose, onSaved }: { contract?: ExternalContract; onClose: () => void; onSaved: (contract: ExternalContract) => void }) {
  const [form, setForm] = useState({
    title: contract?.title ?? "", counterparty: contract?.counterparty ?? "", platform: contract?.platform ?? "", signedOn: contract?.signedOn ?? "",
    link: contract?.link ?? "", reference: contract?.reference ?? "", notes: contract?.notes ?? "",
  });
  const [dates, setDates] = useState<KeyDates>({ expiresOn: contract?.expiresOn ?? null, renewsOn: contract?.renewsOn ?? null });
  const [file, setFile] = useState<File>();
  const [removeFile, setRemoveFile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const set = (field: keyof typeof form) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [field]: event.target.value }));
  const stored = contract?.file && !removeFile ? contract.file : undefined;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    try {
      if (!form.link.trim() && !file && !stored) throw new Error("Add the signed PDF, a link to it, or both.");
      if (file && !/\.pdf$/i.test(file.name)) throw new Error("Choose the signed contract as a PDF.");
      if (file && file.size > MAX_CONTRACT_PDF_BYTES) throw new Error("Signed contracts may be up to 15 MB.");
      if (dates.expiresOn && dates.expiresOn < form.signedOn) throw new Error("The expiry date cannot be before the signing date.");
      setBusy(true);
      const details = { ...form, link: form.link.trim() || null, reference: form.reference.trim() || null, notes: form.notes.trim() || null, ...dates };
      const upload = file && await toUpload(file, file.name);
      onSaved(contract
        ? await api.updateExternalContract(contract.id, { ...details, basedOnUpdatedAt: contract.updatedAt, ...(upload ? { file: upload } : removeFile ? { file: null } : {}) })
        : await api.createExternalContract({ ...details, ...(upload ? { file: upload } : {}) }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the contract.");
      setBusy(false);
    }
  }

  return (
    <Dialog labelledBy="external-contract-heading" onClose={onClose} busy={busy}>
      <header>
        <div><span className="bc-eyebrow bc-text-blue">// SIGNED ELSEWHERE</span><h2 id="external-contract-heading">{contract ? "Edit signed contract" : "Add signed contract"}</h2></div>
        <IconButton label="Close signed contract form" disabled={busy} onClick={onClose}><X /></IconButton>
      </header>
      <form onSubmit={(event) => void submit(event)}>
        <label>Title<input required maxLength={200} value={form.title} onChange={set("title")} placeholder="Acme master services agreement" /></label>
        <label>Counterparty<input required maxLength={240} value={form.counterparty} onChange={set("counterparty")} placeholder="Acme Ltd" /></label>
        <div className="form-split">
          <label>Where it was signed<input required maxLength={100} list="signing-platforms" value={form.platform} onChange={set("platform")} placeholder="DocuSign" /><datalist id="signing-platforms">{PLATFORMS.map((name) => <option key={name} value={name} />)}</datalist></label>
          <label>Signed on<input required type="date" max={isoDay()} value={form.signedOn} onChange={set("signedOn")} /></label>
        </div>
        <label>Signed PDF
          <input type="file" accept="application/pdf,.pdf" onChange={(event) => { setFile(event.target.files?.[0]); setRemoveFile(false); }} />
          <small>{stored && !file ? `${stored.fileName} is stored. Choose a file to replace it.` : "Up to 15 MB. Add the PDF, a link, or both."}</small>
        </label>
        {contract?.file && !file && <label className="check-line"><input type="checkbox" checked={removeFile} onChange={(event) => setRemoveFile(event.target.checked)} /> Remove the stored PDF</label>}
        <label>Link<input type="url" maxLength={2000} value={form.link} onChange={set("link")} placeholder="https://" /><small>The contract’s page on the other platform.</small></label>
        <KeyDateInputs value={dates} onChange={setDates} />
        <label>Reference<input maxLength={255} value={form.reference} onChange={set("reference")} placeholder="Envelope or contract number (optional)" /></label>
        <label>Notes<textarea rows={3} maxLength={2000} value={form.notes} onChange={set("notes")} placeholder="Optional" /></label>
        {error && <div className="inline-error" role="alert">{error}</div>}
        <footer>
          <button type="button" className="button button-secondary" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="button button-accent" disabled={busy}>{busy ? <><BusyMark /> Saving…</> : <><Save /> {contract ? "Save changes" : "Add contract"}</>}</button>
        </footer>
      </form>
    </Dialog>
  );
}

export function ExternalContractDetail({ contract, person, canEdit, canDelete, onBack, onSaved, onDeleted, onError }: {
  contract: ExternalContract; person: Person; canEdit: boolean; canDelete: boolean;
  onBack: () => void; onSaved: (contract: ExternalContract) => void; onDeleted: () => void; onError: (message: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string>();
  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    try { await action(); } catch (cause) { onError(cause instanceof Error ? cause.message : "Action failed."); } finally { setBusy(undefined); }
  };
  function remove() {
    if (!window.confirm(`Delete “${contract.title}” from this app${contract.file ? ", including its stored PDF" : ""}? This cannot be undone. Nothing changes on ${contract.platform}.`)) return;
    void run("delete", async () => { await api.deleteExternalContract(contract.id); onDeleted(); });
  }
  const facts: Array<[string, string]> = [
    ["Counterparty", contract.counterparty], ["Signed with", contract.platform], ["Signed on", showDate(contract.signedOn)],
    ...(contract.reference ? [["Reference", contract.reference] as [string, string]] : []),
    ["Added by", `${contract.addedBy}, ${new Date(contract.createdAt).toLocaleDateString()}`],
    ...(contract.updatedAt !== contract.createdAt ? [["Last changed by", `${contract.updatedBy}, ${new Date(contract.updatedAt).toLocaleDateString()}`] as [string, string]] : []),
  ];
  const dates = keyDatesOf(contract);
  return (
    <div className="detail-page">
      <div className="detail-bar">
        <button className="text-button" onClick={onBack}>← Agreements</button>
        <div className="detail-actions">
          <SignedElsewhereBadge />
          {contract.link && <a className="button button-secondary button-small" href={contract.link} target="_blank" rel="noopener noreferrer"><ExternalLink /> Open original</a>}
          {contract.file && <button className="button button-secondary button-small" disabled={Boolean(busy)} onClick={() => void run("download", () => api.downloadExternalContract(contract.id))}>{busy === "download" ? <BusyMark /> : <Download />} Download PDF</button>}
          {canEdit && <button className="button button-accent button-small" disabled={Boolean(busy)} onClick={() => setEditing(true)}>Edit</button>}
        </div>
      </div>
      <div className="contract-layout">
        <section className="document">
          <header>
            <span className="bc-eyebrow">// SIGNED ELSEWHERE</span>
            <h1>{contract.title}</h1>
            <p className="external-contract-note">This contract was signed outside this app. The copy here is a record and has not been checked or sealed by the app.</p>
          </header>
          {contract.file
            ? <Suspense fallback={<div className="pdf-preview-status"><BusyMark /> Loading…</div>}><DocumentPreview load={() => api.externalContractFile(contract.id)} version={contract.file.sha256} /></Suspense>
            : <div className="empty"><FileCheck2 /><h3>No PDF stored</h3><p>The signed contract is on {contract.platform}.</p>{contract.link && <a className="button button-secondary" href={contract.link} target="_blank" rel="noopener noreferrer"><ExternalLink /> Open original</a>}</div>}
        </section>
        <aside className="review-panel">
          <dl className="contract-facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          <div className="key-dates"><span className="bc-eyebrow">// KEY DATES</span>{dates.length ? dates.map((item) => <p key={item.kind}>{keyDateLabel(item)}</p>) : <p>No expiry or renewal date.</p>}</div>
          <ExternalContractPeople contract={contract} person={person} onSaved={onSaved} />
          {contract.notes && <div className="key-dates"><span className="bc-eyebrow">// NOTES</span><p>{contract.notes}</p></div>}
          {canDelete && <div className="key-dates"><button className="text-button" disabled={Boolean(busy)} onClick={remove}><Trash2 /> {busy === "delete" ? "Deleting…" : "Delete this record"}</button></div>}
        </aside>
      </div>
      {editing && <ExternalContractDialog contract={contract} onClose={() => setEditing(false)} onSaved={(saved) => { setEditing(false); onSaved(saved); }} />}
    </div>
  );
}
