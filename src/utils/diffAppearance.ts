/** Shared by read-only rows, CodeMirror merge views and conflict panes. */
export const diffColors = {
  added: { background: "rgba(155, 185, 85, 0.16)", word: "rgba(155, 185, 85, 0.34)", border: "#73c991" },
  deleted: { background: "rgba(255, 0, 0, 0.16)", word: "rgba(255, 0, 0, 0.34)", border: "#c74e39" },
  modified: { background: "#293844", word: "#36566f", border: "#50708d" },
  conflict: { background: "#45302e", word: "#70413b", border: "#a26359" },
};
