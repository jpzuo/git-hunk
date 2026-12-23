import { useRef, useState, type FormEvent } from "react";
import { Archive, ChevronDown, ChevronRight } from "lucide-react";

interface Props {
  hasChanges: boolean;
  disabled: boolean;
  onSave: (message: string, includeUntracked: boolean, keepIndex: boolean) => Promise<boolean>;
  /** 嵌入命令面板时默认展开表单，不再折叠在侧栏折叠条里。 */
  embedded?: boolean;
  defaultIncludeUntracked?: boolean;
  defaultKeepIndex?: boolean;
  autoFocus?: boolean;
}

export function StashSaveForm({
  hasChanges, disabled, onSave, embedded = false,
  defaultIncludeUntracked = false, defaultKeepIndex = false, autoFocus = false,
}: Props) {
  const [open, setOpen] = useState(embedded);
  const [message, setMessage] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(defaultIncludeUntracked);
  const [keepIndex, setKeepIndex] = useState(defaultKeepIndex);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || disabled || !hasChanges) return;
    submitting.current = true;
    setSaving(true);
    setError(null);
    try {
      if (await onSave(message.trim(), includeUntracked, keepIndex)) {
        setMessage("");
        if (!embedded) setOpen(false);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  const form = (
    <form className={embedded ? "px-3 pb-2 pt-1" : "px-2.5 pb-2.5"} onSubmit={handleSave}>
      <fieldset disabled={saving || disabled} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0 disabled:opacity-60">
        {embedded && <div className="text-[11.5px] text-vsc-fg-muted">当前分支：{hasChanges ? "有未提交变更" : "没有可储藏的更改"} · 说明可留空直接保存</div>}
        <input
          type="text"
          aria-label="储藏说明"
          autoFocus={autoFocus}
          className="w-full rounded-lg border border-transparent bg-vsc-input px-2.5 py-1.5 text-[12px] text-vsc-fg outline-none transition-colors placeholder-vsc-fg-dim focus:border-vsc-accent"
          placeholder="储藏说明（可选）"
          value={message}
          onChange={event => setMessage(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") { event.preventDefault(); void event.currentTarget.form?.requestSubmit(); }
          }}
        />
        <label className="inline-flex items-center gap-1.5 text-[11.5px] text-vsc-fg" title="包含新添加但尚未 git add 的文件">
          <input type="checkbox" checked={includeUntracked} onChange={event => setIncludeUntracked(event.target.checked)} className="accent-vsc-accent" />
          <span>包含未跟踪文件 (-u)</span>
        </label>
        <label className="inline-flex items-center gap-1.5 text-[11.5px] text-vsc-fg" title="储藏修改，同时保留暂存区的已暂存状态">
          <input type="checkbox" checked={keepIndex} onChange={event => setKeepIndex(event.target.checked)} className="accent-vsc-accent" />
          <span>保留暂存区 (--keep-index)</span>
        </label>
        {error && <div role="alert" className="text-[11.5px] text-vsc-danger-fg whitespace-pre-wrap">{error}</div>}
        <button
          type="submit"
          disabled={!hasChanges}
          title={hasChanges ? "保存当前修改到 Stash" : "工作区无变更可储藏"}
          className="inline-flex h-[30px] w-full items-center justify-center gap-1.5 rounded-lg bg-vsc-accent text-[12px] font-medium text-vsc-fg-on-accent transition-colors hover:bg-vsc-accent-hover disabled:cursor-default disabled:opacity-45"
        >
          <Archive size={13} />
          <span role="status">{saving ? "正在储藏…" : "储藏当前工作区变更"}</span>
        </button>
      </fieldset>
    </form>
  );

  if (embedded) return <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{form}</div>;

  return (
    <section className="shrink-0 px-1.5 pb-1.5">
      <button
        type="button"
        className="flex h-[28px] w-full items-center gap-1.5 rounded-lg px-2 text-left text-[11px] font-semibold text-vsc-fg transition-colors hover:bg-vsc-hover disabled:opacity-60"
        aria-expanded={open}
        disabled={saving}
        onClick={() => setOpen(value => !value)}
      >
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <Archive size={13} />
        <span>储藏未提交变更</span>
      </button>
      {open && form}
    </section>
  );
}
