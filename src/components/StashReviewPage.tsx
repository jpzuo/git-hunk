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
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[#1f1f1f] px-6 text-center">
      {error ? (
        <p role="alert" className="max-w-[520px] break-words text-[13px] text-[#f48771]">读取储藏文件失败：{error}</p>
      ) : detailLoading ? (
        <p role="status" className="text-[13px] text-[#868686]">正在读取储藏文件…</p>
      ) : (
        <>
          <Archive size={42} strokeWidth={1.2} className="mb-3 text-[#868686] opacity-60" />
          <h3 className="m-0 mb-1.5 text-[14px] font-medium text-[#cccccc]">
            {empty ? "该储藏中没有检测到文件变更" : stash ? "选择文件查看储藏差异" : "查看 Stash 储藏内容与差异"}
          </h3>
          {!empty && <p className="m-0 max-w-[420px] text-[12px] text-[#868686]">
            {stash ? "点击左侧修改文件，在右侧打开文件标签。" : "在左侧选择储藏记录和修改文件。"}
          </p>}
        </>
      )}
    </div>
  );
}
