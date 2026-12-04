import { MERGE_LINE_HEIGHT, type MergeLayout } from "../utils/mergeLayout";

/** Bands use the same visual rows as the editor's block spacers. */
export function MergeConnector({ layout, side, top, result, conflicts, locked, onAccept }: {
  layout: MergeLayout; side: "ours" | "theirs"; top: number; result: string;
  conflicts: { from: number; to: number }[]; locked: boolean;
  onAccept: (index: number, side: "current" | "incoming" | "both") => void;
}) {
  const lineAt = (offset: number) => result.slice(0, offset).split("\n").length - 1;
  return <div className="relative min-h-0 overflow-hidden bg-[#252526] shadow-[inset_1px_0_#383838,inset_-1px_0_#383838]" aria-label={side === "ours" ? "本地差异连接带" : "传入差异连接带"}>
    <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
      {layout.blocks.map((block, index) => {
        if (!block.changed[side]) return null;
        const y = block.row * MERGE_LINE_HEIGHT - top;
        const sourceHeight = Math.max(1, (block[side].to - block[side].from) * MERGE_LINE_HEIGHT);
        const resultHeight = Math.max(1, (block.result.to - block.result.from) * MERGE_LINE_HEIGHT);
        const left = side === "ours" ? sourceHeight : resultHeight;
        const right = side === "ours" ? resultHeight : sourceHeight;
        const unresolved = conflicts.some(conflict => lineAt(conflict.from) < block.result.to && lineAt(conflict.to) >= block.result.from);
        const color = unresolved ? "#c97567" : "#609477";
        return <path key={index} d={`M 0 ${y} C 26 ${y} 26 ${y} 52 ${y} L 52 ${y + right} C 26 ${y + right} 26 ${y + left} 0 ${y + left} Z`} fill={color} fillOpacity="0.2" stroke={color} strokeOpacity="0.65" strokeWidth="1" />;
      })}
    </svg>
    {conflicts.map((conflict, index) => {
      const line = lineAt(conflict.from);
      const block = layout.blocks.find(block => line >= block.result.from && line < block.result.to);
      if (!block) return null;
      const y = (block.row + line - block.result.from) * MERGE_LINE_HEIGHT - top;
      return <div key={`${conflict.from}-${index}`} style={{ top: y }} className="absolute left-0 flex h-5 w-full items-center justify-center gap-0.5">
        <button type="button" disabled={locked} title={`冲突 ${index + 1}：接受${side === "ours" ? "本地" : "传入"}`} aria-label={`冲突 ${index + 1}：接受${side === "ours" ? "本地" : "传入"}`} onClick={() => onAccept(index, side === "ours" ? "current" : "incoming")} className="h-5 rounded border border-[#75614e] bg-[#38302d] px-1 text-[12px] text-[#e3b98a] hover:bg-[#554437] disabled:opacity-40">{side === "ours" ? "→" : "←"}</button>
        {side === "ours" && <button type="button" disabled={locked} title={`冲突 ${index + 1}：接受双方`} aria-label={`冲突 ${index + 1}：接受双方`} onClick={() => onAccept(index, "both")} className="h-5 rounded border border-[#75614e] bg-[#38302d] px-0.5 text-[10px] text-[#e3b98a] hover:bg-[#554437] disabled:opacity-40">双</button>}
      </div>;
    })}
  </div>;
}
