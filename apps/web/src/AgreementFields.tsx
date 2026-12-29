import { useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { customFieldsIn, type AgreementFields } from "@bytecrunch/contracts-domain";
import { BusyMark, Dialog, IconButton } from "./components";

/** One input for each of the document's own fields. */
export function FieldInputs({
  text,
  values,
  onChange,
}: {
  text: string;
  values: AgreementFields;
  onChange: (values: AgreementFields) => void;
}) {
  return customFieldsIn(text).map(({ key, label }) => (
    <label key={key}>
      {label}
      <textarea
        className="agreement-field"
        rows={1}
        maxLength={4000}
        value={values[key] ?? ""}
        onChange={(event) => onChange({ ...values, [key]: event.target.value })}
      />
    </label>
  ));
}

/** Leaves out values for fields the document no longer has. */
export function fieldValues(text: string, values: AgreementFields): AgreementFields {
  return Object.fromEntries(customFieldsIn(text).flatMap(({ key }) => (values[key]?.trim() ? [[key, values[key].trim()]] : [])));
}

export function AgreementFieldsDialog({
  text,
  values: initial,
  note,
  busy,
  onSave,
  onClose,
}: {
  text: string;
  values: AgreementFields;
  note?: string;
  busy: boolean;
  onSave: (values: AgreementFields) => void;
  onClose: () => void;
}) {
  const [values, setValues] = useState(initial);
  function submit(event: FormEvent) {
    event.preventDefault();
    onSave(fieldValues(text, values));
  }
  return (
    <Dialog labelledBy="agreement-fields-title" onClose={onClose} busy={busy}>
      <header>
        <div>
          <span className="bc-eyebrow bc-text-orange">// AGREEMENT DETAILS</span>
          <h2 id="agreement-fields-title">Fill in the details</h2>
        </div>
        <IconButton disabled={busy} label="Close agreement details" onClick={onClose}><X /></IconButton>
      </header>
      <form onSubmit={submit}>
        {note && <p className="dialog-note">{note}</p>}
        <FieldInputs text={text} values={values} onChange={setValues} />
        <footer>
          <button type="button" className="button button-secondary" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="button button-accent" disabled={busy}>{busy ? <><BusyMark /> Saving…</> : "Save details"}</button>
        </footer>
      </form>
    </Dialog>
  );
}

/** Asks before an agreement goes out with something left to fill in. */
export function BlanksDialog({
  blanks,
  fixLabel,
  sendLabel,
  onFix,
  onSend,
  onClose,
}: {
  blanks: string[];
  fixLabel?: string | undefined;
  sendLabel: string;
  onFix: () => void;
  onSend: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog labelledBy="blanks-title" onClose={onClose}>
      <header>
        <div>
          <span className="bc-eyebrow bc-text-orange">// CHECK BEFORE SENDING</span>
          <h2 id="blanks-title">{blanks.length === 1 ? "One item is still blank" : `${blanks.length} items are still blank`}</h2>
        </div>
        <IconButton label="Close" onClick={onClose}><X /></IconButton>
      </header>
      <div className="blanks">
        <ul>{blanks.map((blank, index) => <li key={index}>{blank}</li>)}</ul>
        <p className="dialog-note">If you continue, they stay as empty lines in the document.</p>
        <footer>
          <button type="button" className="button button-secondary" onClick={onSend}>{sendLabel}</button>
          <button type="button" className="button button-accent" onClick={fixLabel ? onFix : onClose}>{fixLabel ?? "Go back"}</button>
        </footer>
      </div>
    </Dialog>
  );
}
