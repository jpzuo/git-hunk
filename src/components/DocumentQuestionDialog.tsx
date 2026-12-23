import { useEffect, useRef, useState } from "react";
import { registerDocumentQuestions, type DocumentQuestion } from "../documents/guards";
export function DocumentQuestionDialog() {
  const [question, setQuestion] = useState<DocumentQuestion | null>(null);
  const current = useRef(question); current.current = question;
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { registerDocumentQuestions(setQuestion); return () => { registerDocumentQuestions(undefined); current.current?.resolve("cancel"); }; }, []);
  useEffect(() => {
    if (!question) return;
    const previous = document.activeElement as HTMLElement | null;
    cancel.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [question]);
  if (!question) return null;
  const finish = (choice: "save" | "discard" | "cancel") => { setQuestion(null); question.resolve(choice); };
  return <div data-document-overlay="true" className="modal-backdrop fixed inset-0 z-[1000] flex items-center justify-center bg-vsc-backdrop-strong" onKeyDown={event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish("cancel"); }
    if (event.key === "Tab") { const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")]; const index = buttons.indexOf(document.activeElement as HTMLButtonElement); event.preventDefault(); buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus(); }
  }}>
    <div role="dialog" aria-modal="true" aria-labelledby="document-question-title" className="w-[560px] max-w-[90vw] rounded-2xl border border-vsc-fg-bright/10 bg-vsc-elevated p-6 text-vsc-fg shadow-vsc-dialog">
      <h2 id="document-question-title" className="mb-3 text-[15px] text-vsc-fg-bright">{question.title}</h2>
      <ul className="mb-4 max-h-[280px] overflow-auto break-all rounded-xl bg-vsc-editor px-3.5 py-2 text-[12px] text-vsc-fg-muted">{question.paths.map(path => <li key={path} className="py-1">{path}</li>)}</ul>
      <div className="mt-4 flex justify-end gap-2 text-[12px]">
        <button className="cursor-pointer rounded-lg bg-vsc-accent px-3.5 py-1.5 font-medium text-vsc-fg-on-accent transition-colors hover:bg-vsc-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vsc-accent" onClick={() => finish("save")}>{question.saveLabel}</button>
        {question.allowDiscard && <button className="cursor-pointer rounded-lg px-3.5 py-1.5 text-vsc-fg transition-colors hover:bg-vsc-fg-bright/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vsc-accent" onClick={() => finish("discard")}>{question.discardLabel}</button>}
        <button ref={cancel} className="cursor-pointer rounded-lg px-3.5 py-1.5 text-vsc-fg transition-colors hover:bg-vsc-fg-bright/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vsc-accent" onClick={() => finish("cancel")}>取消</button>
      </div>
    </div>
  </div>;
}
