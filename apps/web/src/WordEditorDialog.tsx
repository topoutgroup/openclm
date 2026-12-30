import { lazy, Suspense, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Braces, FileUp, Save, X } from "lucide-react";
import { TEMPLATE_VARIABLES, customFieldFor, customFieldsIn, WORD_SIGNATURE_VARIABLES } from "@bytecrunch/contracts-domain";
import { BusyMark, Dialog, IconButton, InlineAlert } from "./components";
import type { Place, WordDocumentHandle } from "./WordDocument";

const WordDocument = lazy(() => import("./WordDocument"));

/** Full-screen Word editor shared by templates and agreements. */
export function WordEditorDialog({
  eyebrow,
  title,
  source,
  text,
  fileName,
  userName,
  unsaved = false,
  note,
  saveLabel,
  children,
  onReplace,
  onSave,
  onClose,
}: {
  eyebrow: string;
  title: string;
  source: Blob;
  /** The document's text when it was opened, if known. Its own fields are offered again. */
  text?: string | undefined;
  fileName: string;
  userName: string;
  /** The file differs from what is stored even before the first edit. */
  unsaved?: boolean;
  note?: ReactNode;
  saveLabel: string;
  children?: ReactNode;
  onReplace?: (file: File) => void;
  onSave: (document: Blob) => Promise<void>;
  onClose: () => void;
}) {
  const editor = useRef<WordDocumentHandle>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [ready, setReady] = useState(false);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [added, setAdded] = useState<string[]>([]);
  const [naming, setNaming] = useState<{ place: Place; name: string }>();
  const custom = [...new Set([...customFieldsIn(text ?? "").map(({ key }) => `{{custom.${key}}}`), ...added])];
  async function insert(action: () => Promise<void>) {
    try {
      setError(undefined);
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The field could not be inserted.");
    }
  }
  function addCustom() {
    const field = naming && customFieldFor(naming.name);
    if (!field) return;
    void insert(async () => {
      await editor.current?.insertText(field, naming.place);
      setAdded((fields) => [...fields, field]);
      setNaming(undefined);
    });
  }
  async function downloadCopy() {
    if (!editor.current) return;
    const url = URL.createObjectURL(await editor.current.save()); const link = document.createElement("a");
    link.href = url; link.download = `My copy of ${fileName}`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  function close() {
    if ((changed || unsaved) && !window.confirm("Close without saving? Your changes to this document will be lost.")) return;
    onClose();
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!editor.current) return;
    try {
      setBusy(true);
      setError(undefined);
      await onSave(await editor.current.save());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The document could not be saved.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog labelledBy="word-editor-title" onClose={close} busy={busy} overlayClassName="modal-backdrop word-editor-backdrop" className="modal word-editor">
      <form onSubmit={(event) => void submit(event)}>
        <header>
          <div>
            <span className="bc-eyebrow bc-text-orange">// {eyebrow}</span>
            <h2 id="word-editor-title">{title}</h2>
          </div>
          <div className="word-editor-actions">
            {onReplace && (
              <>
                <input ref={picker} type="file" hidden accept=".docx" onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  try { onReplace(file); setError(undefined); setReady(false); }
                  catch (cause) { setError((cause as Error).message); }
                }} />
                <button type="button" className="button button-secondary" disabled={busy} onClick={() => picker.current?.click()}><FileUp /> Replace file</button>
              </>
            )}
            <button className="button button-accent" disabled={busy || !ready}>
              {busy ? <><BusyMark /> Saving…</> : <><Save /> {saveLabel}</>}
            </button>
            <IconButton label="Close editor" disabled={busy} onClick={close}><X /></IconButton>
          </div>
        </header>
        {children}
        {note && <p className="word-editor-note">{note}</p>}
        <div className="template-editor-toolbar word-fields">
          <span><Braces /> Insert field</span>
          {[...TEMPLATE_VARIABLES, ...WORD_SIGNATURE_VARIABLES, ...custom].map((variable) => (
            <button
              type="button"
              key={variable}
              disabled={!ready || busy}
              // Keeps the caret in the document.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void insert(async () => { setNaming(undefined); await editor.current?.insertText(variable); })}
            >
              {variable.replace(/[{}]/g, "")}
            </button>
          ))}
          {naming ? (
            <span className="custom-field-form">
              <input
                autoFocus
                aria-label="Name of the new field"
                placeholder="Field name, such as Proposal due date"
                maxLength={80}
                value={naming.name}
                onChange={(event) => setNaming({ ...naming, name: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === "Enter") { event.preventDefault(); addCustom(); }
                  if (event.key === "Escape") { event.stopPropagation(); setNaming(undefined); }
                }}
              />
              <button type="button" disabled={!customFieldFor(naming.name)} onClick={addCustom}>Add field</button>
              <button type="button" onClick={() => setNaming(undefined)}>Cancel</button>
            </span>
          ) : (
            <button
              type="button"
              className="custom-field-new"
              disabled={!ready || busy}
              onMouseDown={(event) => event.preventDefault()}
              // The caret's place is kept, because typing the name moves the focus.
              onClick={() => void insert(async () => { const place = await editor.current?.place(); if (place) setNaming({ place, name: "" }); })}
            >
              + New field
            </button>
          )}
        </div>
        {error && <InlineAlert onDismiss={() => setError(undefined)}>{error}{changed && <> <button type="button" className="text-button" onClick={() => void downloadCopy()}>Download my copy</button></>}</InlineAlert>}
      </form>
      <Suspense fallback={<p className="pdf-preview-status" role="status"><BusyMark /> Loading the editor…</p>}>
        <WordDocument ref={editor} source={source} fileName={fileName} userName={userName} onReady={() => setReady(true)} onChange={() => { setChanged(true); setNaming(undefined); }} />
      </Suspense>
    </Dialog>
  );
}
