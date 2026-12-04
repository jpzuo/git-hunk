import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ConflictWorkspace } from "../../src/components/ConflictWorkspace";
import "../../src/index.css";

const scenario = new URLSearchParams(location.search).get("scenario");
const prefix = Array.from({ length: 35 }, (_, index) => `const before${index} = ${index};\n`).join("");
const suffix = scenario === "eof" ? "" : Array.from({ length: 65 }, (_, index) => `const after${index} = ${index};\n`).join("");
const current = "const value = 1;\nconst extra = true;\n";
const incoming = scenario === "delete" ? "" : "const value = 2;\n";
const conflict = `<<<<<<< HEAD\n${current}=======\n${incoming}>>>>>>> branch\n`;
const middle = scenario === "multiple" ? "const shared = 1;\n" : "";
const ours = prefix + current + middle + (middle ? current : "") + suffix;
const theirs = prefix + incoming + middle + (middle ? incoming : "") + suffix;
const result = prefix + conflict + middle + (middle ? conflict : "") + suffix;

function Fixture() {
  const [open, setOpen] = useState(true);
  return open ? <ConflictWorkspace
    files={[{
      path: "demo.ts", version_token: "1", worktree_token: "1",
      initial_result: result, ours_content: ours, theirs_content: theirs,
      ours_exists: true, theirs_exists: true, worktree_exists: true, binary: false,
      base_content: null, ours_bytes_base64: null, theirs_bytes_base64: null, conflict_blocks: [],
    }]}
    loading={false} error={null} onApply={async () => {}}
    onReload={async () => {}} onClose={() => setOpen(false)}
  /> : <button type="button" onClick={() => setOpen(true)}>重新打开冲突编辑器</button>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
