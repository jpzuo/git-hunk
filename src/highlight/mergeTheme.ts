/** Local merge-editor palette based on JetBrains dark editor colors. */
export type HighlightTheme = "dark-plus" | "webstorm";
export const webstormTheme = {
  name: "webstorm", type: "dark" as const,
  colors: { "editor.background": "#1e1f22", "editor.foreground": "#bcbec4" },
  tokenColors: [
    { scope: ["comment", "punctuation.definition.comment"], settings: { foreground: "#7a7e85" } },
    { scope: ["keyword", "storage", "constant.language"], settings: { foreground: "#cf8e6d" } },
    { scope: ["string", "punctuation.definition.string"], settings: { foreground: "#6aab73" } },
    { scope: ["constant.numeric"], settings: { foreground: "#2aacb8" } },
    { scope: ["entity.name.function", "support.function"], settings: { foreground: "#56a8f5" } },
    { scope: ["entity.name.type", "support.class", "support.type"], settings: { foreground: "#bcbec4" } },
    { scope: ["entity.name.tag", "punctuation.definition.tag"], settings: { foreground: "#d5b778" } },
    { scope: ["entity.other.attribute-name"], settings: { foreground: "#bababa" } },
    { scope: ["variable", "support.variable"], settings: { foreground: "#bcbec4" } },
    { scope: ["meta.object-literal.key", "support.type.property-name"], settings: { foreground: "#c77dbb" } },
    { scope: ["keyword.operator", "punctuation"], settings: { foreground: "#bcbec4" } },
    { scope: ["invalid"], settings: { foreground: "#f75464" } },
  ],
};
