import { highlightLines } from "./engine";
// Tokens are plain `{ content, lightColor, darkColor, fontStyle }` objects:
// fully structured-cloneable, so one response serves both themes without a
// second worker round trip.
self.onmessage = async (
  event: MessageEvent<{ id: number; content: string; lang: string }>,
) => {
  const { id, content, lang } = event.data;
  const tokens = await highlightLines(content, lang);
  self.postMessage({ id, tokens });
};
