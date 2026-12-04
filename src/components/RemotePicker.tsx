import { useCallback, useEffect, useRef, useState } from "react";
import type { RemoteInfo } from "../types";
import { ActionCancelledError } from "../utils/actionErrors";

interface Choice {
  workdir: string;
  remotes: RemoteInfo[];
  resolve: (remote: string) => void;
  reject: (error: Error) => void;
}

export function useRemotePicker() {
  const [choice, setChoice] = useState<Choice | null>(null);
  const pending = useRef<Choice | null>(null);
  const chooseRemote = useCallback((workdir: string, remotes: RemoteInfo[]) => {
    pending.current?.reject(new ActionCancelledError());
    return new Promise<string>((resolve, reject) => {
      const next = { workdir, remotes, resolve, reject };
      pending.current = next;
      setChoice(next);
    });
  }, []);
  const close = useCallback((remote?: string) => {
    if (remote) pending.current?.resolve(remote);
    else pending.current?.reject(new ActionCancelledError());
    pending.current = null;
    setChoice(null);
  }, []);
  useEffect(
    () => () => pending.current?.reject(new ActionCancelledError()),
    [],
  );
  return {
    chooseRemote,
    picker: choice && <RemotePicker choice={choice} onClose={close} />,
  };
}

function RemotePicker({
  choice,
  onClose,
}: {
  choice: Choice;
  onClose: (remote?: string) => void;
}) {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center bg-black/60 pt-20"
      onMouseDown={() => onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="选择发布分支的远程仓库"
        className="w-[540px] max-w-[90vw] rounded border border-[#454545] bg-[#252526] p-4 text-[#cccccc] shadow-xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 className="m-0 text-sm font-semibold">发布分支到…</h2>
        <p className="truncate text-xs text-[#9d9d9d]" title={choice.workdir}>
          {choice.workdir}
        </p>
        {choice.remotes.map((remote, index) => (
          <button
            autoFocus={index === 0}
            key={remote.name}
            type="button"
            className="flex w-full items-center gap-3 rounded px-3 py-2 text-left hover:bg-[#37373d] focus:bg-[#04395e]"
            onClick={() => onClose(remote.name)}
          >
            <span className="text-sm">{remote.name}</span>
            <span className="min-w-0 truncate text-xs text-[#9d9d9d]">
              {remote.push_url ?? remote.url}
            </span>
          </button>
        ))}
        <button
          type="button"
          className="mt-3 rounded px-3 py-1 text-xs hover:bg-[#37373d]"
          onClick={() => onClose()}
        >
          取消
        </button>
      </div>
    </div>
  );
}
