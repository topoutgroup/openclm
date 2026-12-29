import { lazy, Suspense, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Braces, FileUp, Save, X } from "lucide-react";
import { TEMPLATE_VARIABLES, WORD_SIGNATURE_VARIABLES } from "@bytecrunch/contracts-domain";
import { BusyMark, Dialog, IconButton, InlineAlert } from "./components";
import type { WordDocumentHandle } from "./WordDocument";

const WordDocument = lazy(() => import("./WordDocument"));

/** Full-screen Word editor shared by templates and agreements. */
export function WordEditorDialog({
  eyebrow,
  title,
  source,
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
          {[...TEMPLATE_VARIABLES, ...WORD_SIGNATURE_VARIABLES].map((variable) => (
            <button
              type="button"
              key={variable}
              disabled={!ready || busy}
              // Keeps the caret in the document.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setError(undefined);
                editor.current?.insertText(variable).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "The field could not be inserted."));
              }}
            >
              {variable.replace(/[{}]/g, "")}
            </button>
          ))}
        </div>
        {error && <InlineAlert onDismiss={() => setError(undefined)}>{error}</InlineAlert>}
      </form>
      <Suspense fallback={<p className="pdf-preview-status" role="status"><BusyMark /> Loading the editor…</p>}>
        <WordDocument ref={editor} source={source} fileName={fileName} userName={userName} onReady={() => setReady(true)} onChange={() => setChanged(true)} />
      </Suspense>
    </Dialog>
  );
}
