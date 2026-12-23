/**
 * Shared by read-only rows, CodeMirror merge views and conflict panes.
 * Values are semantic CSS variable references so every consumer follows the
 * active theme; Canvas callers (DiffMinimap) resolve them before painting.
 */
export const diffColors = {
  added: {
    background: "var(--color-vsc-diff-add)",
    word: "var(--color-vsc-diff-add-word)",
    border: "var(--color-vsc-git-added)",
  },
  deleted: {
    background: "var(--color-vsc-diff-del)",
    word: "var(--color-vsc-diff-del-word)",
    border: "var(--color-vsc-git-deleted)",
  },
  modified: {
    background: "var(--color-vsc-diff-mod)",
    word: "var(--color-vsc-diff-mod-word)",
    border: "var(--color-vsc-diff-mod-border)",
  },
  conflict: {
    background: "var(--color-vsc-diff-conflict)",
    word: "var(--color-vsc-diff-conflict-word)",
    border: "var(--color-vsc-diff-conflict-border)",
  },
};
