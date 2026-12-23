import { Archive } from "lucide-react";
import type { StashInfo } from "../types";

interface Props {
  stash: StashInfo | null;
  detailLoading: boolean;
  empty: boolean;
  error: string | null;
}

/** 未打开文件时的储藏空白页；文件统一使用全局标签和差异视图。 */
export function StashReviewPage({ stash, detailLoading, empty, error }: Props) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center bg-vsc-editor px-6 text-center">
      {error ? (
        <p role="alert" className="max-w-[520px] break-words text-[13px] text-vsc-danger-fg">读取储藏文件失败：{error}</p>
      ) : detailLoading ? (
        <p role="status" className="text-[13px] text-vsc-fg-dim">正在读取储藏文件…</p>
      ) : (
        <>
          <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-2xl bg-vsc-elevated text-vsc-fg-muted">
            <Archive size={28} strokeWidth={1.4} />
          </div>
          <h3 className="m-0 mb-1.5 text-[14px] font-medium text-vsc-fg">
            {empty ? "该储藏中没有检测到文件变更" : stash ? "选择文件查看储藏差异" : "查看 Stash 储藏内容与差异"}
          </h3>
          {!empty && <p className="m-0 max-w-[420px] text-[12px] text-vsc-fg-dim">
            {stash ? "点击左侧修改文件，在右侧打开文件标签。" : "在左侧选择储藏记录和修改文件。"}
          </p>}
        </>
      )}
    </div>
  );
}
