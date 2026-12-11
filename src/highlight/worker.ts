import type { HighlightTheme } from "./mergeTheme";
import { highlightLines } from "./engine";
self.onmessage = async (
  event: MessageEvent<{ id: number; content: string; lang: string; theme?: HighlightTheme }>,
) => {
  const { id, content, lang, theme } = event.data;
  const tokens = await highlightLines(content, lang, theme);
  self.postMessage({ id, tokens });
};
