import { highlightLines } from "./engine";
self.onmessage = async (
  event: MessageEvent<{ id: number; content: string; lang: string }>,
) => {
  const { id, content, lang } = event.data;
  const tokens = await highlightLines(content, lang);
  self.postMessage({ id, tokens });
};
