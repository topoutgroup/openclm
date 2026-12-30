import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { SuperDoc } from "superdoc";
import "superdoc/style.css";
import { BusyMark } from "./components";

export type WordDocumentHandle = {
  save: () => Promise<Blob>;
  /** Where the caret or selection is now. */
  place: () => Promise<Place>;
  /** Inserts at the given place, or where the caret is. */
  insertText: (text: string, place?: Place) => Promise<void>;
};
type Doc = NonNullable<NonNullable<SuperDoc["activeEditor"]>["doc"]>;
export type Place = { empty: boolean; target: NonNullable<Awaited<ReturnType<Doc["selection"]["current"]>>["selectionTarget"]> };

const DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Shows a Word file as it looks in Word. Change `source` to open another file. */
export default function WordDocument({
  source,
  fileName,
  readOnly = false,
  suggesting = false,
  userName = "Editor",
  onChange,
  onReady,
  ref,
}: {
  source: Blob;
  fileName: string;
  readOnly?: boolean;
  /** Records every edit as a tracked change. */
  suggesting?: boolean;
  userName?: string;
  onChange?: () => void;
  onReady?: () => void;
  ref?: Ref<WordDocumentHandle>;
}) {
  const id = useId().replace(/[^a-z0-9]/gi, "");
  const instance = useRef<SuperDoc>(null);
  const callbacks = useRef({ onChange, onReady });
  callbacks.current = { onChange, onReady };
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    let active = true;
    let ready = false;
    setState("loading");
    const fail = () => {
      if (active && !ready) setState("failed");
    };
    const superdoc = new SuperDoc({
      selector: `#word-${id}`,
      document: new File([source], fileName, { type: DOCX_MEDIA_TYPE }),
      documentMode: readOnly ? "viewing" : suggesting ? "suggesting" : "editing",
      user: { name: userName, email: "" },
      // Contract text must not leave this deployment.
      telemetry: { enabled: false },
      ...(readOnly ? { zoom: { mode: "fit-width" as const, fitWidth: { max: 100 } } } : {}),
      ...(readOnly ? {} : { ui: { toolbar: { container: `#toolbar-${id}` } } }),
      onReady: () => {
        if (!active) return;
        ready = true;
        setState("ready");
        callbacks.current.onReady?.();
      },
      onEditorUpdate: () => {
        if (active && ready) callbacks.current.onChange?.();
      },
      onContentError: fail,
      onException: fail,
    });
    instance.current = superdoc;
    return () => {
      active = false;
      instance.current = null;
      superdoc.destroy();
    };
  }, [source, fileName, readOnly, suggesting, userName, id]);

  useImperativeHandle(ref, () => ({
    async place() {
      const selection = await instance.current?.activeEditor?.doc?.selection.current();
      if (!selection?.selectionTarget) throw new Error("Click in the document where the field should go, then insert it.");
      return { empty: selection.empty, target: selection.selectionTarget };
    },
    async save() {
      const result = await instance.current?.export({ triggerDownload: false });
      if (!(result instanceof Blob)) throw new Error("The document could not be saved.");
      return result;
    },
    async insertText(text, place) {
      const { empty, target } = place ?? (await this.place());
      const doc = instance.current!.activeEditor!.doc!;
      // A selected blank is replaced by the field.
      const receipt = empty ? await doc.insert({ target, value: text }) : await doc.replace({ target, text });
      if (!receipt.success) throw new Error("The field could not be inserted here.");
    },
  }), []);

  return (
    <div className={`word-document${readOnly ? " read-only" : ""}`} aria-busy={state === "loading"}>
      {!readOnly && <div id={`toolbar-${id}`} className="word-toolbar" />}
      {state === "loading" && <p className="pdf-preview-status" role="status"><BusyMark /> Opening the Word document…</p>}
      {state === "failed" && <p className="pdf-preview-status" role="alert">This Word document could not be opened.</p>}
      <div className="word-canvas"><div id={`word-${id}`} /></div>
    </div>
  );
}
