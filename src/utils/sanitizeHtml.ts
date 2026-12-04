/**
 * Markdown HTML 安全消毒工具：防止第三方仓库文档触发 DOM XSS。
 */

import DOMPurify from "dompurify";

/**
 * 过滤不可信 Markdown 编译生成的危险标签与事件属性（如 script/iframe/on* / javascript: URI），
 * 同时保留标准 GFM 文档排版标签（标题、代码块、表格、任务列表复选框等）。
 */
export function sanitizeMarkdownHtml(rawHtml: string): string {
  if (!rawHtml) return "";
  const sanitized = DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      "style",
      "iframe",
      "object",
      "embed",
      "form",
      "textarea",
      "select",
      "button",
      "audio",
      "video",
      "source",
    ],
    FORBID_ATTR: ["style", "srcset"],
    ALLOW_UNKNOWN_PROTOCOLS: false,
  });
  const template = document.createElement("template");
  template.innerHTML = sanitized;
  for (const image of template.content.querySelectorAll("img")) {
    const source = (image.getAttribute("src") ?? "").trim();
    if (/^(?:https?:|\/\/)/i.test(source)) {
      image.removeAttribute("src");
      image.title = "外部图片已阻止，可在外部浏览器查看原文";
    }
    image.setAttribute("referrerpolicy", "no-referrer");
  }
  for (const link of template.content.querySelectorAll("a")) link.setAttribute("rel", "noopener noreferrer");
  return template.innerHTML;
}
