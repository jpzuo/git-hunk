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
  return <div data-document-overlay="true" className="modal-backdrop fixed inset-0 z-[1000] flex items-center justify-center bg-black/60" onKeyDown={event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish("cancel"); }
    if (event.key === "Tab") { const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")]; const index = buttons.indexOf(document.activeElement as HTMLButtonElement); event.preventDefault(); buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus(); }
  }}>
    <div role="dialog" aria-modal="true" aria-labelledby="document-question-title" className="w-[560px] max-w-[90vw] rounded border border-[#454545] bg-[#252526] p-5 text-[#cccccc] shadow-xl">
      <h2 id="document-question-title" className="mb-3 text-[15px]">{question.title}</h2>
      <ul className="max-h-[280px] overflow-auto break-all text-[12px]">{question.paths.map(path => <li key={path} className="py-1">{path}</li>)}</ul>
      <div className="mt-5 flex justify-end gap-2 text-[12px]">
        <button className="rounded bg-[#0078d4] px-3 py-1.5 text-white" onClick={() => finish("save")}>{question.saveLabel}</button>
        {question.allowDiscard && <button className="rounded border border-[#555] px-3 py-1.5" onClick={() => finish("discard")}>{question.discardLabel}</button>}
        <button ref={cancel} className="rounded border border-[#555] px-3 py-1.5" onClick={() => finish("cancel")}>取消</button>
      </div>
    </div>
  </div>;
}
