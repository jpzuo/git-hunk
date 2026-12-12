import { useRef, useState, type FormEvent } from "react";
import { Archive, ChevronDown, ChevronRight } from "lucide-react";

interface Props {
  hasChanges: boolean;
  disabled: boolean;
  onSave: (message: string, includeUntracked: boolean, keepIndex: boolean) => Promise<boolean>;
}

export function StashSaveForm({ hasChanges, disabled, onSave }: Props) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(false);
  const [keepIndex, setKeepIndex] = useState(false);
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || disabled || !hasChanges) return;
    submitting.current = true;
    setSaving(true);
    try {
      if (await onSave(message.trim(), includeUntracked, keepIndex)) {
        setMessage("");
        setOpen(false);
      }
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <section className="shrink-0 border-t border-[#2b2b2b]">
      <button
        type="button"
        className="flex h-[28px] w-full items-center gap-1.5 px-2 text-left text-[11px] font-semibold text-[#cccccc] hover:bg-[#2a2d2e] disabled:opacity-60"
        aria-expanded={open}
        disabled={saving}
        onClick={() => setOpen(value => !value)}
      >
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <Archive size={13} />
        <span>储藏未提交变更</span>
      </button>
      {open && (
        <form className="px-2.5 pb-2.5" onSubmit={handleSave}>
          <fieldset disabled={saving || disabled} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0 disabled:opacity-60">
            <input
              type="text"
              aria-label="储藏说明"
              className="w-full rounded-[2px] border border-[#3c3c3c] bg-[#313131] px-2 py-1 text-[12px] text-[#cccccc] outline-none placeholder-[#868686] focus:border-[#0078d4]"
              placeholder="储藏说明（可选）"
              value={message}
              onChange={event => setMessage(event.target.value)}
            />
            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[#cccccc]" title="包含新添加但尚未 git add 的文件">
              <input type="checkbox" checked={includeUntracked} onChange={event => setIncludeUntracked(event.target.checked)} className="accent-[#0078d4]" />
              <span>包含未跟踪文件 (-u)</span>
            </label>
            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[#cccccc]" title="储藏修改，同时保留暂存区的已暂存状态">
              <input type="checkbox" checked={keepIndex} onChange={event => setKeepIndex(event.target.checked)} className="accent-[#0078d4]" />
              <span>保留暂存区 (--keep-index)</span>
            </label>
            <button
              type="submit"
              disabled={!hasChanges}
              title={hasChanges ? "保存当前修改到 Stash" : "工作区无变更可储藏"}
              className="inline-flex h-[28px] w-full items-center justify-center gap-1.5 rounded-[2px] bg-[#0078d4] text-[12px] font-medium text-white hover:bg-[#026ec1] disabled:cursor-default disabled:opacity-45"
            >
              <Archive size={13} />
              <span role="status">{saving ? "正在储藏…" : "储藏当前工作区变更"}</span>
            </button>
          </fieldset>
        </form>
      )}
    </section>
  );
}
