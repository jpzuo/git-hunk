// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { javascript } from "@codemirror/lang-javascript";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  IMPORT_LINK_CLASS,
  IMPORT_LINKS_ARMED_CLASS,
  importLinksExtension,
  type ImportLinksOptions,
} from "../importLinks";

/**
 * These tests use jsdom only for DOM/decorations and the event state machine.
 * jsdom has no text layout, so `posAndSideAtCoords` is stubbed to map the
 * synthetic pointer x-coordinate to a document position. Real mouse hit
 * testing against rendered glyphs belongs in a Playwright test.
 */
function mount(
  doc: string,
  options: {
    language?: "loaded" | "deferred";
    links?: ImportLinksOptions;
  } = {},
) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const syntax = new Compartment();
  const links = options.links ?? { onActivate: vi.fn() };
  const language = options.language ?? "loaded";
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        syntax.of(language === "loaded" ? javascript({ typescript: true }) : []),
        importLinksExtension(links),
      ],
    }),
  });
  mounted.push(view);
  return { view, syntax, links };
}

const mounted: EditorView[] = [];

afterEach(() => {
  for (const view of mounted.splice(0)) view.destroy();
  document.body.replaceChildren();
});

function linkElements(view: EditorView): HTMLElement[] {
  return [...view.contentDOM.querySelectorAll<HTMLElement>(`.${IMPORT_LINK_CLASS}`)];
}

function stubCoords(
  view: EditorView,
  hit: ((coords: { x: number; y: number }) => { pos: number; assoc: number }) | null = null,
): void {
  Object.defineProperty(view, "posAndSideAtCoords", {
    configurable: true,
    value: (coords: { x: number; y: number }) => hit ? hit(coords) : { pos: coords.x, assoc: 1 },
  });
}

function fireMouse(target: EventTarget, type: string, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init });
  target.dispatchEvent(event);
  return event;
}

function clickWithModifiers(
  view: EditorView,
  x: number,
  init: MouseEventInit = { ctrlKey: true },
): void {
  fireMouse(view.contentDOM, "mousedown", { clientX: x, ...init });
  fireMouse(view.contentDOM, "mouseup", { clientX: x, ...init });
}

describe("importLinksExtension in jsdom", () => {
  it("renders marks only for real module strings and updates when a language loads", () => {
    const { view, syntax } = mount(
      'import x from "./mod";\nconst s = "import y from \\"./fake\\"";\nconst r = require(\'./req\');',
      { language: "deferred" },
    );

    expect(linkElements(view)).toHaveLength(0);
    view.dispatch({ effects: syntax.reconfigure(javascript({ typescript: true })) });

    const links = linkElements(view);
    expect(links.map(element => element.textContent)).toEqual(["./mod", "./req"]);
    // The decorated text excludes the surrounding quotes, which stay in the line.
    expect(view.contentDOM.textContent).toContain('"./mod"');
    expect(view.contentDOM.textContent).toContain("'./req'");
  });

  it("updates decorations after document edits and stops after destroy", () => {
    const { view } = mount('import x from "./before";');
    expect(linkElements(view).map(element => element.textContent)).toEqual(["./before"]);

    view.dispatch({ changes: { from: view.state.doc.toString().indexOf("before"), to: view.state.doc.toString().indexOf("before") + "before".length, insert: "after" } });
    expect(linkElements(view).map(element => element.textContent)).toEqual(["./after"]);

    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "const plain = 1;" } });
    expect(linkElements(view)).toHaveLength(0);

    fireMouse(view.contentDOM, "mousemove", { ctrlKey: true });
    expect(view.contentDOM.classList.contains(IMPORT_LINKS_ARMED_CLASS)).toBe(true);
    view.destroy();
    mounted.splice(mounted.indexOf(view), 1);
    expect(view.contentDOM.classList.contains(IMPORT_LINKS_ARMED_CLASS)).toBe(false);
  });

  it("activates once on Ctrl/Meta primary click inside a link", () => {
    const doc = 'import x from "./mod";\nconst y = 1;';
    const onActivate = vi.fn();
    const { view } = mount(doc, { links: { onActivate } });
    stubCoords(view);
    const start = doc.indexOf("./mod");
    const inside = start + 2;

    clickWithModifiers(view, inside, { ctrlKey: true });
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenLastCalledWith("./mod");

    clickWithModifiers(view, inside, { metaKey: true });
    expect(onActivate).toHaveBeenCalledTimes(2);

    // A second mouseup without a new press does nothing.
    fireMouse(view.contentDOM, "mouseup", { clientX: inside, ctrlKey: true });
    expect(onActivate).toHaveBeenCalledTimes(2);
  });

  it("does not activate on drag, release elsewhere, lost focus or missing modifier at release", () => {
    const doc = 'import x from "./mod";\nconst y = 1;';
    const onActivate = vi.fn();
    const { view } = mount(doc, { links: { onActivate } });
    stubCoords(view);
    const inside = doc.indexOf("./mod") + 2;

    // Drag away beyond the threshold, move back, release on the link.
    fireMouse(view.contentDOM, "mousedown", { clientX: inside, ctrlKey: true });
    fireMouse(document, "mousemove", { clientX: inside + 30, ctrlKey: true });
    fireMouse(view.contentDOM, "mousemove", { clientX: inside, ctrlKey: true });
    fireMouse(view.contentDOM, "mouseup", { clientX: inside, ctrlKey: true });
    expect(onActivate).not.toHaveBeenCalled();

    // Drag detected from the release coordinates even without a mousemove event.
    fireMouse(view.contentDOM, "mousedown", { clientX: inside, ctrlKey: true });
    fireMouse(view.contentDOM, "mouseup", { clientX: inside + 20, ctrlKey: true });
    expect(onActivate).not.toHaveBeenCalled();

    // Release outside the editor content.
    const other = document.createElement("div");
    document.body.appendChild(other);
    fireMouse(view.contentDOM, "mousedown", { clientX: inside, ctrlKey: true });
    fireMouse(other, "mouseup", { clientX: inside, ctrlKey: true });
    expect(onActivate).not.toHaveBeenCalled();

    // Modifier released before mouseup.
    fireMouse(view.contentDOM, "mousedown", { clientX: inside, ctrlKey: true });
    fireMouse(view.contentDOM, "mouseup", { clientX: inside, ctrlKey: false });
    expect(onActivate).not.toHaveBeenCalled();

    // Editor blur and window blur cancel a pending press.
    fireMouse(view.contentDOM, "mousedown", { clientX: inside, ctrlKey: true });
    view.contentDOM.dispatchEvent(new FocusEvent("blur"));
    fireMouse(view.contentDOM, "mouseup", { clientX: inside, ctrlKey: true });
    expect(onActivate).not.toHaveBeenCalled();

    fireMouse(view.contentDOM, "mousedown", { clientX: inside, ctrlKey: true });
    window.dispatchEvent(new Event("blur"));
    fireMouse(view.contentDOM, "mouseup", { clientX: inside, ctrlKey: true });
    expect(onActivate).not.toHaveBeenCalled();

    // Document change while pressed also cancels the old position.
    fireMouse(view.contentDOM, "mousedown", { clientX: inside, ctrlKey: true });
    view.dispatch({ changes: { from: 0, insert: " " } });
    fireMouse(view.contentDOM, "mouseup", { clientX: inside + 1, ctrlKey: true });
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("reads the latest callback at activation time", () => {
    const first = vi.fn();
    const second = vi.fn();
    const options: ImportLinksOptions = { onActivate: first };
    const doc = 'import x from "./mod";';
    const { view } = mount(doc, { links: options });
    stubCoords(view);
    options.onActivate = second;
    clickWithModifiers(view, doc.indexOf("./mod") + 1, { ctrlKey: true });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledWith("./mod");
  });

  it("resolves the specifier from the decorated link element that received the event", () => {
    const doc = 'import x from "./mod";';
    const onActivate = vi.fn();
    const { view } = mount(doc, { links: { onActivate } });
    // Fractional scaling / a stale measurement can make coordinate hit testing
    // land on the opening quote even though the browser delivered the event to
    // the decorated link itself.
    stubCoords(view, () => ({ pos: doc.indexOf('"'), assoc: 1 }));
    const link = linkElements(view)[0];
    expect(link).toBeTruthy();

    // Syntax highlighting nests token spans inside the link; the mousedown
    // target is therefore usually a child element rather than the mark itself.
    const token = document.createElement("span");
    token.textContent = "./mod";
    link.replaceChildren(token);

    fireMouse(token, "mousedown", { clientX: 1, clientY: 1, ctrlKey: true });
    expect(view.contentDOM.classList.contains(IMPORT_LINKS_ARMED_CLASS)).toBe(true);
    fireMouse(token, "mouseup", { clientX: 1, clientY: 1, ctrlKey: true });
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenLastCalledWith("./mod");
  });

  it("does not trust a stale link element target after the document changed", () => {
    const doc = 'import x from "./mod";';
    const onActivate = vi.fn();
    const { view } = mount(doc, { links: { onActivate } });
    const link = linkElements(view)[0];
    const token = document.createElement("span");
    token.textContent = "./mod";
    link.replaceChildren(token);

    fireMouse(token, "mousedown", { clientX: 1, ctrlKey: true });
    view.dispatch({ changes: { from: 0, insert: " " } });
    // The old DOM node is still connected until CodeMirror re-renders, but the
    // pending activation was cancelled by the document change.
    fireMouse(view.contentDOM, "mouseup", { clientX: doc.indexOf("./mod") + 1, ctrlKey: true });
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("does not activate when the event target is the quote next to a link", () => {
    const doc = 'import x from "./mod";';
    const onActivate = vi.fn();
    const { view } = mount(doc, { links: { onActivate } });
    stubCoords(view, () => ({ pos: doc.indexOf("./mod") + 1, assoc: 1 }));
    const line = view.contentDOM.querySelector(".cm-line")!;
    const quote = document.createElement("span");
    quote.textContent = '"';
    line.append(quote);

    fireMouse(quote, "mousedown", { clientX: 1, ctrlKey: true });
    fireMouse(quote, "mouseup", { clientX: 1, ctrlKey: true });
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("accepts a press inside the link's painted box when the browser attributes the event to the adjacent token", () => {
    const doc = 'import x from "./mod";';
    const onActivate = vi.fn();
    const { view } = mount(doc, { links: { onActivate } });
    const link = linkElements(view)[0];
    const quote = document.createElement("span");
    quote.textContent = '"';
    view.contentDOM.querySelector(".cm-line")!.append(quote);
    // jsdom has no layout; give the link a painted box covering the click.
    // (In Chromium the last pixel column of a link can be attributed to the
    // adjacent quote token even though it is still inside this box.)
    Object.defineProperty(link, "getClientRects", {
      configurable: true,
      value: () => [{ left: 10, right: 20, top: 10, bottom: 20 }],
    });
    stubCoords(view, () => ({ pos: doc.indexOf("./mod") - 1, assoc: 1 }));

    fireMouse(quote, "mousedown", { clientX: 19, clientY: 15, ctrlKey: true });
    fireMouse(quote, "mouseup", { clientX: 19, clientY: 15, ctrlKey: true });
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenLastCalledWith("./mod");

    // Clicking in the middle of the quote is outside the painted link box and
    // must stay inert even if coordinate estimates disagree.
    onActivate.mockClear();
    fireMouse(quote, "mousedown", { clientX: 30, clientY: 15, ctrlKey: true });
    fireMouse(quote, "mouseup", { clientX: 30, clientY: 15, ctrlKey: true });
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("arms only while the modifier is held and clears on release, leave and blur", () => {
    const { view } = mount('import x from "./mod";');
    const armed = () => view.contentDOM.classList.contains(IMPORT_LINKS_ARMED_CLASS);

    expect(armed()).toBe(false);
    fireMouse(view.contentDOM, "mousemove", { ctrlKey: true });
    expect(armed()).toBe(true);
    fireMouse(view.contentDOM, "mousemove", { ctrlKey: false });
    expect(armed()).toBe(false);

    fireMouse(view.contentDOM, "mousemove", { metaKey: true });
    expect(armed()).toBe(true);
    fireMouse(view.contentDOM, "mousemove", { ctrlKey: true, shiftKey: true });
    expect(armed()).toBe(false);
    fireMouse(view.contentDOM, "mousemove", { ctrlKey: true, altKey: true });
    expect(armed()).toBe(false);

    fireMouse(view.contentDOM, "mousemove", { ctrlKey: true });
    expect(armed()).toBe(true);
    fireMouse(view.contentDOM, "mouseleave", {});
    expect(armed()).toBe(false);

    // Keyboard release also disarms while the pointer is still over the editor.
    fireMouse(view.contentDOM, "mousemove", {});
    document.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, key: "Control" }));
    expect(armed()).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, shiftKey: true, key: "Shift" }));
    expect(armed()).toBe(false);
    document.dispatchEvent(new KeyboardEvent("keyup", { ctrlKey: true, shiftKey: false, key: "Shift" }));
    expect(armed()).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keyup", { key: "Control" }));
    expect(armed()).toBe(false);

    fireMouse(view.contentDOM, "mousemove", { ctrlKey: true });
    view.contentDOM.dispatchEvent(new FocusEvent("blur"));
    expect(armed()).toBe(false);

    fireMouse(view.contentDOM, "mousemove", { ctrlKey: true });
    window.dispatchEvent(new Event("blur"));
    expect(armed()).toBe(false);
  });

  it("suppresses the context menu only while a link press is pending", () => {
    const doc = 'import x from "./mod";';
    const onActivate = vi.fn();
    const { view } = mount(doc, { links: { onActivate } });
    stubCoords(view);
    const inside = doc.indexOf("./mod") + 1;

    fireMouse(view.contentDOM, "mousedown", { clientX: inside, ctrlKey: true });
    const during = fireMouse(view.contentDOM, "contextmenu", { clientX: inside, ctrlKey: true, cancelable: true });
    expect(during.defaultPrevented).toBe(true);
    fireMouse(view.contentDOM, "mouseup", { clientX: inside, ctrlKey: true });
    expect(onActivate).toHaveBeenCalledTimes(1);
  });
});
