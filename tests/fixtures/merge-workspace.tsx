import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ConflictWorkspace } from "../../src/components/ConflictWorkspace";
import type { ConflictMergeData } from "../../src/historyTypes";
import "../../src/index.css";

const query = new URLSearchParams(location.search);
const scenario = query.get("scenario");
const prefix = Array.from({ length: 35 }, (_, index) => "const before" + index + " = " + index + ";\n").join("");
const suffix = scenario === "eof" ? "" : Array.from({ length: 65 }, (_, index) => "const after" + index + " = " + index + ";\n").join("");
const current = "const value = 1;\nconst extra = true;\n";
const incoming = scenario === "delete" ? "" : "const value = 2;\n";
const markers = (ours: string, theirs: string) => "<<<<<<< HEAD\n" + ours + "=======\n" + theirs + ">>>>>>> branch\n";
const middle = scenario === "multiple" ? "const shared = 1;\n" : "";
const file: ConflictMergeData = {
  path: "demo.ts", version_token: "1", worktree_token: "1",
  conflict_kind: "both_modified",
  initial_result: prefix + markers(current, incoming) + middle + (middle ? markers(current, incoming) : "") + suffix,
  ours_content: prefix + current + middle + (middle ? current : "") + suffix,
  theirs_content: prefix + incoming + middle + (middle ? incoming : "") + suffix,
  ours_exists: true, theirs_exists: true, worktree_exists: true, binary: false,
  base_content: prefix + "const value = 0;\n" + middle + (middle ? "const value = 0;\n" : "") + suffix,
  ours_bytes_base64: null, theirs_bytes_base64: null, conflict_blocks: [],
};
if (scenario === "wrapped-edges") {
  const header = "<template>\n" + Array.from({ length: 80 }, (_, i) => "  <!-- common header " + i + " -->\n").join("");
  const extra = Array.from({ length: 10 }, (_, i) => "  <!-- local-only " + i + " -->\n").join("");
  const context = (group: number) => Array.from({ length: 8 }, (_, i) => '  <CardRow data-context="' + group + "-" + i + '" class="flex min-w-0 items-center justify-between gap-3" />\n').join("");
  const attribute = (group: number, version: string) => '    :class="{ \'portal-card-content px-3 pb-3\': !isBusiness' +
    (version === "remote" ? " && !isFullBleed && !isLoading && !hasError && canEdit && canPreview" : version === "local" ? " && !isLoading" : "") +
    ", 'portal-card-design-content-" + group + "': editable && !isBusiness }\"\n";
  const footer = Array.from({ length: 140 }, (_, i) => "  <!-- common footer " + i + " -->\n").join("") + "</template>\n";
  const body = (version: string) => Array.from({ length: 4 }, (_, i) => attribute(i, version) + context(i)).join("");
  const disk = Array.from({ length: 4 }, (_, i) => markers(attribute(i, "local"), attribute(i, "remote")) + context(i)).join("");
  Object.assign(file, { path: "components/PortalCard.vue", base_content: header + body("base") + footer,
    ours_content: header + extra + body("local") + footer, theirs_content: header + body("remote") + footer,
    initial_result: header + extra + disk + footer });
}
if (scenario === "empty-result-long-incoming") {
  const before = "<template>\n" + Array.from({ length: 55 }, (_, i) => "  <!-- header " + i + " -->\n").join("");
  const after = '  <el-result v-if="error" icon="warning" :title="error" />\n' +
    Array.from({ length: 80 }, (_, i) => "  <!-- shared footer " + i + " -->\n").join("") + "</template>\n";
  const local = "  <LocalNav />\n";
  const remote = "  <nav>\n" + Array.from({ length: 37 }, (_, i) => '    <button data-page="' + i + '" class="flex min-w-0 items-center gap-3 rounded px-3 py-2">Page ' + i + "</button>\n").join("") + "  </nav>\n";
  Object.assign(file, { path: "components/PortalNavigation.vue", base_content: before + after, ours_content: before + local + after,
    theirs_content: before + remote + after, initial_result: before + markers(local, remote) + after });
}
if (scenario === "empty-result" || scenario === "empty-result-eof") {
  const before = scenario === "empty-result-eof" ? "head" : prefix;
  const after = scenario === "empty-result-eof" ? "" : suffix;
  const local = "const insertedLocal = 1;\n", incoming = "const insertedRemote = 2;\n";
  const separator = before.endsWith("\n") ? "" : "\n";
  Object.assign(file, { base_content: before + separator + after, ours_content: before + separator + local + after,
    theirs_content: before + separator + incoming + after, initial_result: before + separator + markers(local, incoming) + after });
}
if (scenario === "no-padding") {
  const before = "const before0 = 0;\n\n", after = "\nconst after0 = 0;\n";
  const local = Array.from({ length: 70 }, (_, index) => "const local" + index + " = " + index + ";\n").join("");
  const remote = "const remote = 1;\n";
  Object.assign(file, { base_content: before + "const base = 0;\n" + after, ours_content: before + local + after,
    theirs_content: before + remote + after, initial_result: before + markers(local, remote) + after });
}
if (scenario === "recursive-base") {
  const ancestor = "{\n<<<<<<< Temporary merge branch 1\nold local\n=======\nold remote\n>>>>>>> Temporary merge branch 2\n}\n";
  const local = "{\nlocal\n}\n", remote = "{\nremote\n}\n";
  Object.assign(file, { base_content: ancestor, ours_content: local, theirs_content: remote,
    initial_result: "<<<<<<< HEAD\n" + local + "||||||| merged common ancestors\n" + ancestor + "=======\n" + remote + ">>>>>>> topic\n" });
}
if (scenario === "mixed-changes" || scenario === "incoming-only") {
  const base = "header\ndoc\nsignature\nbody\nsignal\nreturn base\nend\n";
  const local = scenario === "incoming-only" ? base : base.replace("return base", "return local");
  const incoming = "header\ndoc\n@param customErrorHandler\nsignature extended\nbody\nheaders: customErrorHandler\nsignal\nreturn remote\nend\n";
  Object.assign(file, {
    base_content: base,
    ours_content: local,
    theirs_content: incoming,
    initial_result: scenario === "incoming-only" ? incoming : markers(local, incoming),
  });
}
if (scenario === "deleted-by-them") {
  Object.assign(file, {
    conflict_kind: "deleted_by_them",
    base_content: "header\n",
    ours_content: "header\nlocal\n",
    theirs_content: null,
    theirs_exists: false,
    initial_result: "header\nlocal\n",
  });
}
if (scenario === "deleted-by-us") {
  Object.assign(file, {
    conflict_kind: "deleted_by_us",
    base_content: "header\n",
    ours_content: null,
    ours_exists: false,
    theirs_content: "header\nincoming\n",
    initial_result: "header\nincoming\n",
  });
}
if (scenario === "both-deleted") {
  Object.assign(file, {
    conflict_kind: "both_deleted",
    base_content: "header\n",
    ours_content: null,
    ours_exists: false,
    theirs_content: null,
    theirs_exists: false,
    initial_result: null,
    worktree_exists: false,
  });
}
if (scenario === "long-vue" || scenario === "cross-screen") {
  const header = "<!-- Shared file header -->\n<template>\n  <main>\n";
  const footer = "  </main>\n</template>\n";
  const shared = Array.from({ length: 45 }, (_, index) => '      <CardRow data-shared="' + index + '" :title="portalCards.items[' + index + '].title" class="flex min-h-8 w-full items-center justify-between gap-3 rounded px-3 py-2 text-secondary hover:text-primary focus-visible:outline-none" />\n').join("");
  const block = (name: string, version: string) => '    <section data-change="' + name + '" data-version="' + version + '">\n' +
    (scenario === "cross-screen" ? Array.from({ length: 80 }, (_, index) => '      <CardRow data-version="' + version + '" data-index="' + index + '" />\n').join("") : shared) +
    '      <CardFooter data-change="' + name + '" data-version="' + version + '" />\n    </section>\n';
  const between = '    <div data-shared="between">Shared context between conflicts</div>\n';
  const localA = block("first", "local"), remoteA = block("first", "remote");
  const localB = block("second", "local"), remoteB = block("second", "remote");
  const state = query.get("state");
  Object.assign(file, {
    path: "components/PortalRenderer/cards/PinCard.vue",
    base_content: header + block("first", "base") + between + block("second", "base") + footer,
    ours_content: header + localA + between + localB + footer,
    theirs_content: header + remoteA + between + remoteB + footer,
    initial_result: header + (state === "partial" || state === "resolved" ? localA : markers(localA, remoteA)) + between +
      (state === "resolved" ? remoteB : markers(localB, remoteB)) + footer,
  });
}
if (scenario === "binary") {
  Object.assign(file, {
    path: "assets/portal-logo.png",
    binary: true,
    base_content: null,
    ours_content: null,
    theirs_content: null,
    initial_result: null,
    ours_bytes_base64: "bG9jYWwtYnl0ZXM=",
    theirs_bytes_base64: "cmVtb3RlLWJ5dGVz",
  });
}
if (scenario === "incomplete") {
  Object.assign(file, {
    initial_result: prefix + markers(current, incoming).replace(">>>>>>> branch\n", "") + suffix,
  });
}
if (scenario === "add-add") {
  Object.assign(file, {
    path: "src/new-module.ts",
    conflict_kind: "both_added",
    base_content: null,
    ours_content: "export const answer = 41;\n",
    theirs_content: "export const answer = 42;\n",
    initial_result: markers("export const answer = 41;\n", "export const answer = 42;\n"),
  });
}
if (scenario === "file-deleted") {
  Object.assign(file, {
    path: "src/removed.ts",
    conflict_kind: "deleted_by_us",
    ours_exists: false,
    ours_content: null,
    base_content: "export const removed = true;\n",
    theirs_content: "export const replacement = true;\n",
    initial_result: markers("", "export const replacement = true;\n"),
  });
}
if (scenario === "added-by-us") {
  Object.assign(file, {
    conflict_kind: "added_by_us",
    base_content: null,
    ours_content: "header\nlocal\n",
    theirs_content: null,
    theirs_exists: false,
    initial_result: "header\nlocal\n",
  });
}
if (scenario === "added-by-them") {
  Object.assign(file, {
    conflict_kind: "added_by_them",
    base_content: null,
    ours_content: null,
    ours_exists: false,
    theirs_content: "header\nincoming\n",
    initial_result: "header\nincoming\n",
  });
}
function Fixture() {
  const [open, setOpen] = useState(true), [visible, setVisible] = useState(true);
  const [applied, setApplied] = useState("");
  const [stageOption, setStageOption] = useState("");
  const [binaryResult, setBinaryResult] = useState("");
  const [selected, setSelected] = useState(file.path);
  const second: ConflictMergeData = { ...file, path: "another/" + file.path };
  return <div className="flex h-full min-h-0 flex-col">
    <div className="flex h-7 shrink-0 items-center gap-3 px-2 text-xs">
      <button onClick={() => setVisible(value => !value)}>切换其他标签</button>
      <button onClick={() => setSelected(value => value === file.path ? second.path : file.path)}>切换冲突文件</button>
      <output aria-label="已保存结果">{applied}</output>
      <output aria-label="已保存暂存选项">{stageOption}</output>
      <output aria-label="已保存字节">{binaryResult}</output>
    </div>
    {open ? <div className={visible ? "flex min-h-0 flex-1" : "hidden"}><ConflictWorkspace
      workspace="merge-fixture" files={[file, ...(query.get("files") === "2" ? [second] : [])]} initialPath={selected} onSelectFile={setSelected}
      loading={false} error={null} onApply={async input => {
        if (query.get("save") === "fail") throw new Error("模拟保存失败：文件已被外部修改");
        setApplied(input.result_content ?? "<deleted>");
        setStageOption(String(input.stage ?? true));
        setBinaryResult(input.result_bytes_base64 ?? "");
        return { stillConflicted: query.get("keep") === "1" };
      }} onReload={async () => {}} onClose={() => setOpen(false)}
    /></div> : <button type="button" onClick={() => setOpen(true)}>重新打开冲突编辑器</button>}
  </div>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
