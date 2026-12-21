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
    <div role="dialog" aria-modal="true" aria-labelledby="document-question-title" className="w-[560px] max-w-[90vw] rounded-2xl border border-white/10 bg-[#272b31] p-6 text-[#d4d9df] shadow-[0_24px_64px_rgba(0,0,0,0.5)]">
      <h2 id="document-question-title" className="mb-3 text-[15px] text-[#f4f6f8]">{question.title}</h2>
      <ul className="mb-4 max-h-[280px] overflow-auto break-all rounded-xl bg-[#1e2226] px-3.5 py-2 text-[12px] text-[#b4bcc7]">{question.paths.map(path => <li key={path} className="py-1">{path}</li>)}</ul>
      <div className="mt-4 flex justify-end gap-2 text-[12px]">
        <button className="cursor-pointer rounded-lg bg-[#3f8f68] px-3.5 py-1.5 font-medium text-white transition-colors hover:bg-[#357a59] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3f8f68]" onClick={() => finish("save")}>{question.saveLabel}</button>
        {question.allowDiscard && <button className="cursor-pointer rounded-lg px-3.5 py-1.5 text-[#d4d9df] transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3f8f68]" onClick={() => finish("discard")}>{question.discardLabel}</button>}
        <button ref={cancel} className="cursor-pointer rounded-lg px-3.5 py-1.5 text-[#d4d9df] transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3f8f68]" onClick={() => finish("cancel")}>取消</button>
      </div>
    </div>
  </div>;
}
