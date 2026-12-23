import { describe, expect, it } from "vitest";
import {
  SHIKI_TOKEN_CLASS,
  tokenHasColor,
  tokenInlineStyle,
  tokenReactStyle,
} from "./tokenStyle";

describe("语法 token 双主题样式", () => {
  it("React 样式只输出主题 CSS 变量，不写死 color", () => {
    const style = tokenReactStyle({ lightColor: "#9b4638", darkColor: "#569cd6", fontStyle: 3 });
    expect(SHIKI_TOKEN_CLASS).toBe("shiki-token");
    expect(style).toEqual({
      "--shiki-light": "#9b4638",
      "--shiki-dark": "#569cd6",
      fontStyle: "italic",
      fontWeight: "bold",
    });
    expect(style).not.toHaveProperty("color");
    expect(tokenHasColor({ lightColor: "#9b4638", darkColor: "#569cd6" })).toBe(true);
  });

  it("CodeMirror 内联样式使用成对的 --shiki-light / --shiki-dark 变量", () => {
    const style = tokenInlineStyle({ lightColor: "#52622d", darkColor: "#ce9178", fontStyle: 4 });
    expect(style).toBe(
      "--shiki-light:#52622d;--shiki-dark:#ce9178;font-style:normal;font-weight:normal;text-decoration:underline",
    );
    expect(style).not.toContain("color:");
  });

  it("兼容单色旧 token 时两套主题都使用该颜色", () => {
    expect(tokenInlineStyle({ color: "#569cd6" })).toContain("--shiki-light:#569cd6;--shiki-dark:#569cd6");
    expect(tokenReactStyle({ color: "#569cd6" })).toEqual({
      "--shiki-light": "#569cd6",
      "--shiki-dark": "#569cd6",
    });
    expect(tokenInlineStyle({})).toBeNull();
    expect(tokenReactStyle({ lightColor: "#000" })).toMatchObject({
      "--shiki-light": "#000",
      "--shiki-dark": "#000",
    });
  });
});
