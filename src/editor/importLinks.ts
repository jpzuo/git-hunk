import { language, syntaxTree } from "@codemirror/language";
import type { EditorState, Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  logException,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";

/** The module syntax that produced an import specifier. */
export type ImportKind = "import" | "export" | "dynamic-import" | "require";

/**
 * A statically known module specifier found in the loaded Lezer syntax tree.
 * `from`/`to` are UTF-16 document offsets covering only the text between the
 * quotes. `specifier` is the decoded string value.
 */
export interface ImportSpecifier {
  from: number;
  to: number;
  specifier: string;
  kind: ImportKind;
}

/** The part of a pointer/keyboard event needed to decide whether it activates an import link. */
export interface ImportLinkModifierState {
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** The part of a mouse event needed to decide whether it activates an import link. */
export interface ImportLinkGestureEvent extends ImportLinkModifierState {
  button: number;
}

export interface ImportLinksOptions {
  onActivate(specifier: string): void;
}

/** Mark decoration class attached to every visible import/require string literal. */
export const IMPORT_LINK_CLASS = "cm-import-link";

/**
 * Class temporarily placed on the editor content element while Ctrl/Meta is
 * held (without Alt/Shift). Only in that state does a hovered link get a
 * pointer/underline, so links look like ordinary text at rest.
 */
export const IMPORT_LINKS_ARMED_CLASS = "cm-import-links-armed";

/** Pointer movement (in CSS pixels) beyond which a press is a drag, not a click. */
const DRAG_THRESHOLD = 4;

type SyntaxTree = ReturnType<typeof syntaxTree>;
type SyntaxNode = SyntaxTree["topNode"];

function hexValue(text: string, start: number, length: number): number | null {
  if (start + length > text.length) return null;
  let value = 0;
  for (let i = start; i < start + length; i++) {
    const code = text.charCodeAt(i);
    const digit = code >= 48 && code <= 57 ? code - 48
      : code >= 65 && code <= 70 ? code - 55
      : code >= 97 && code <= 102 ? code - 87 : -1;
    if (digit < 0) return null;
    value = value * 16 + digit;
  }
  return value;
}

function isOctalDigit(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code >= 48 && code <= 55;
}

/**
 * Decode the body of a JavaScript single/double-quoted string literal.
 * Unknown or truncated escapes are preserved rather than throwing, which keeps
 * clickable ranges useful while the user is still typing.
 */
export function decodeImportString(content: string): string {
  let result = "";
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch !== "\\") {
      result += ch;
      continue;
    }
    if (i + 1 >= content.length) {
      result += "\\";
      break;
    }
    const escape = content[++i];
    switch (escape) {
      case "n": result += "\n"; break;
      case "r": result += "\r"; break;
      case "t": result += "\t"; break;
      case "b": result += "\b"; break;
      case "f": result += "\f"; break;
      case "v": result += "\v"; break;
      case "x": {
        const value = hexValue(content, i + 1, 2);
        if (value === null) result += "x";
        else { result += String.fromCharCode(value); i += 2; }
        break;
      }
      case "u": {
        if (content[i + 1] === "{") {
          const close = content.indexOf("}", i + 2);
          const hex = close > i + 2 ? content.slice(i + 2, close) : "";
          if (close > i + 2 && /^[0-9a-fA-F]+$/.test(hex)) {
            const value = parseInt(hex, 16);
            if (value <= 0x10ffff) {
              result += String.fromCodePoint(value);
              i = close;
              break;
            }
          }
          result += "u";
        } else {
          const value = hexValue(content, i + 1, 4);
          if (value === null) result += "u";
          else { result += String.fromCharCode(value); i += 4; }
        }
        break;
      }
      // Line continuations contribute no characters to the string value.
      case "\r": if (content[i + 1] === "\n") i++; break;
      case "\n": case "\u2028": case "\u2029": break;
      case "0": case "1": case "2": case "3": case "4": case "5": case "6": case "7": {
        // Legacy octal escapes (still accepted by the Lezer JS parser in scripts).
        if (escape === "0" && !isOctalDigit(content, i + 1)) { result += "\0"; break; }
        let digits = escape;
        const maxDigits = escape <= "3" ? 3 : 2;
        while (digits.length < maxDigits && isOctalDigit(content, i + 1)) digits += content[++i];
        result += String.fromCharCode(parseInt(digits, 8));
        break;
      }
      default:
        // Identity escapes: \' \" \\ \` \8 \9 and non-escape characters.
        result += escape;
    }
  }
  return result;
}

function readStringNode(state: EditorState, node: SyntaxNode): { from: number; to: number; specifier: string } | null {
  if (node.name !== "String" || node.to - node.from < 2) return null;
  const raw = state.sliceDoc(node.from, node.to);
  const quote = raw[0];
  // An unfinished literal can still produce a String node; only accept a
  // properly closed pair of matching quotes.
  if ((quote !== '"' && quote !== "'") || raw[raw.length - 1] !== quote) return null;
  return {
    from: node.from + 1,
    to: node.to - 1,
    specifier: decodeImportString(raw.slice(1, -1)),
  };
}

/** Source string of an import declaration (`from "x"` or side-effect `import "x"`). */
function importSourceNode(node: SyntaxNode): SyntaxNode | null {
  const strings = node.getChildren("String");
  const from = node.getChild("from");
  if (from) return strings.find(child => child.from >= from.to) ?? null;
  // Side-effect import: `import "x"`. Strings inside ImportGroup are nested and
  // therefore not part of getChildren("String").
  return strings[0] ?? null;
}

/** Source string of an export declaration; exports without `from` have none. */
function exportSourceNode(node: SyntaxNode): SyntaxNode | null {
  const from = node.getChild("from");
  if (!from) return null;
  // Pick the string after `from`, skipping a possible string alias in
  // `export * as "alias" from "./module"`.
  return node.getChildren("String").find(child => child.from >= from.to) ?? null;
}

/**
 * Lezer's JS grammar currently parses the valid TypeScript forms
 * `export type * from "./x"` and `export type * as ns from "./x"` as an
 * erroneous `ExportDeclaration` (`export type * from`) followed by one or more
 * statements carrying the missing pieces. Recover the module string only from
 * that exact tree shape; ordinary exports with errors are left alone.
 */
function recoveredTypeStarExportSource(state: EditorState, node: SyntaxNode): SyntaxNode | null {
  const prefix = state.sliceDoc(node.from, node.to);
  if (!/^export\s+type\s+\*/.test(prefix)) return null;
  let header = prefix.trimEnd();
  let sibling = node.nextSibling;
  for (let count = 0; sibling && count < 3; count++, sibling = sibling.nextSibling) {
    if (sibling.name !== "ExpressionStatement") return null;
    const first = sibling.firstChild;
    if (first && first.name === "String") {
      let extra = first.nextSibling;
      while (extra && (extra.name === ";" || (extra.type.isError && extra.from === extra.to))) extra = extra.nextSibling;
      if (extra) return null;
      return /^export\s+type\s+\*\s+(?:as\s+[A-Za-z_$][\w$]*\s+)?from$/.test(header) ? first : null;
    }
    const piece = state.sliceDoc(sibling.from, sibling.to).trim();
    if (!/^[A-Za-z_$][\w$]*$/.test(piece)) return null;
    header = `${header} ${piece}`;
  }
  return null;
}

/** First argument of `import(...)`, but only when it is directly a string literal. */
function dynamicImportSourceNode(node: SyntaxNode): SyntaxNode | null {
  const open = node.getChild("(");
  const argument = open?.nextSibling;
  return argument && argument.name === "String" ? argument : null;
}

/** String argument of a direct, non-optional `require("...")` call. */
function requireSourceNode(state: EditorState, node: SyntaxNode): SyntaxNode | null {
  const callee = node.firstChild;
  if (!callee || callee.name !== "VariableName" || state.sliceDoc(callee.from, callee.to) !== "require") return null;
  // The argument list must immediately follow the identifier. This rejects
  // member calls, optional calls (`require?.(...)`) and instantiation wrappers.
  const args = callee.nextSibling;
  if (!args || args.name !== "ArgList") return null;
  let argument: SyntaxNode | null = null;
  for (let child = args.firstChild; child; child = child.nextSibling) {
    if (child.name === "(" || child.name === ")" || child.name === ",") continue;
    if (child.name !== "String" || argument) return null;
    argument = child;
  }
  return argument;
}

/**
 * Collect static module specifiers from the JS/TS syntax tree already loaded
 * in `state`. Does not force parsing. When `range` is given, only syntax nodes
 * overlapping that range are visited, so views can scan just their visible
 * content. Never throws on incomplete code.
 */
export function collectImportSpecifiers(
  state: EditorState,
  range?: { from: number; to: number },
): ImportSpecifier[] {
  const docLength = state.doc.length;
  const from = range ? Math.max(0, Math.min(range.from, docLength)) : 0;
  const to = range ? Math.max(from, Math.min(range.to, docLength)) : docLength;
  if (to <= from) return [];

  const tree = syntaxTree(state);
  if (!tree || tree.length === 0) return [];

  const result: ImportSpecifier[] = [];
  const add = (node: SyntaxNode | null, kind: ImportKind) => {
    if (!node) return;
    const literal = readStringNode(state, node);
    // Keep full specifier ranges, but only when their content overlaps the
    // requested region (a quote at the boundary alone does not count).
    if (!literal) return;
    const overlaps = literal.from === literal.to
      ? node.from < to && node.to > from
      : literal.from < to && literal.to > from;
    if (overlaps) result.push({ ...literal, kind });
  };

  try {
    tree.iterate({
      from,
      to,
      enter(ref) {
        switch (ref.name) {
          case "ImportDeclaration":
            add(importSourceNode(ref.node), "import");
            return false;
          case "ExportDeclaration":
            add(exportSourceNode(ref.node) ?? recoveredTypeStarExportSource(state, ref.node), "export");
            return false;
          case "DynamicImport":
            add(dynamicImportSourceNode(ref.node), "dynamic-import");
            break;
          case "ImportType":
            // `type T = import("./module").T` (TypeScript type query).
            add(ref.node.getChildren("String")[0] ?? null, "import");
            return false;
          case "CallExpression":
            add(requireSourceNode(state, ref.node), "require");
            break;
        }
      },
    });
  } catch {
    // A partially parsed or unusual tree should never break the editor; keep
    // whatever was collected before the failure.
  }
  return result;
}

/** Whether Ctrl or Meta (and neither Alt nor Shift) is held. */
export function isImportLinkModifier(event: ImportLinkModifierState): boolean {
  return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
}

/** Primary-button Ctrl/Meta click without Alt/Shift and without dragging. */
export function isImportLinkGesture(event: ImportLinkGestureEvent, dragged = false): boolean {
  return event.button === 0 && !dragged && isImportLinkModifier(event);
}

/**
 * Hit test a document character offset against specifier content ranges.
 * Ranges are half-open: a position on the opening/closing quote is outside.
 */
export function findImportSpecifierAt(
  specifiers: readonly ImportSpecifier[],
  pos: number,
): ImportSpecifier | undefined {
  for (const specifier of specifiers) {
    if (pos >= specifier.from && pos < specifier.to) return specifier;
  }
  return undefined;
}

interface PendingActivation {
  from: number;
  to: number;
  specifier: string;
  startX: number;
  startY: number;
}

/** Reused mark: normal state adds only the class, no visual style. */
const importLinkMark = Decoration.mark({ class: IMPORT_LINK_CLASS });

const importLinkTheme = EditorView.theme({
  [`.${IMPORT_LINKS_ARMED_CLASS} .${IMPORT_LINK_CLASS}:hover`]: {
    textDecoration: "underline",
    cursor: "pointer",
  },
});

class ImportLinksView {
  decorations: DecorationSet = Decoration.none;
  specifiers: ImportSpecifier[] = [];
  private tree: SyntaxTree;
  private pending: PendingActivation | null = null;
  private armed = false;
  private pointerInside = false;
  private readonly doc: Document;
  private readonly win: Window | null;
  private readonly view: EditorView;
  private readonly options: ImportLinksOptions;

  private readonly onDocumentMouseMove = (event: MouseEvent) => this.trackPendingMovement(event);
  private readonly onDocumentMouseUp = (event: MouseEvent) => this.handleDocumentMouseUp(event);
  private readonly onDocumentKey = (event: KeyboardEvent) => this.handleDocumentKey(event);
  private readonly onWindowBlur = () => this.cancelGesture();

  constructor(view: EditorView, options: ImportLinksOptions) {
    this.view = view;
    this.options = options;
    this.tree = syntaxTree(view.state);
    this.rebuild(view);

    this.doc = view.dom.ownerDocument;
    this.win = this.doc.defaultView;
    // Document-level listeners finish or cancel gestures even when the pointer
    // leaves the editor or the editor loses focus while the button is down.
    this.doc.addEventListener("mousemove", this.onDocumentMouseMove, true);
    this.doc.addEventListener("mouseup", this.onDocumentMouseUp, true);
    this.doc.addEventListener("keydown", this.onDocumentKey, true);
    this.doc.addEventListener("keyup", this.onDocumentKey, true);
    this.win?.addEventListener("blur", this.onWindowBlur);
  }

  update(update: ViewUpdate): void {
    const tree = syntaxTree(update.state);
    const languageChanged = update.startState.facet(language) !== update.state.facet(language);
    if (update.docChanged || update.viewportChanged || languageChanged || tree !== this.tree) {
      this.tree = tree;
      this.rebuild(update.view);
    }
    if (update.docChanged) this.pending = null;
    if (update.focusChanged && !update.view.hasFocus) {
      this.pointerInside = false;
      this.cancelGesture();
    }
  }

  destroy(): void {
    this.pending = null;
    this.doc.removeEventListener("mousemove", this.onDocumentMouseMove, true);
    this.doc.removeEventListener("mouseup", this.onDocumentMouseUp, true);
    this.doc.removeEventListener("keydown", this.onDocumentKey, true);
    this.doc.removeEventListener("keyup", this.onDocumentKey, true);
    this.win?.removeEventListener("blur", this.onWindowBlur);
    this.armed = false;
    this.view.contentDOM.classList.remove(IMPORT_LINKS_ARMED_CLASS);
  }

  private rebuild(view: EditorView): void {
    const specifiers: ImportSpecifier[] = [];
    const seen = new Set<string>();
    for (const range of view.visibleRanges) {
      for (const specifier of collectImportSpecifiers(view.state, range)) {
        const key = `${specifier.kind}:${specifier.from}:${specifier.to}`;
        if (seen.has(key)) continue;
        seen.add(key);
        specifiers.push(specifier);
      }
    }
    this.specifiers = specifiers;
    const ranges = [];
    for (const specifier of specifiers) {
      if (specifier.to > specifier.from) ranges.push(importLinkMark.range(specifier.from, specifier.to));
    }
    this.decorations = ranges.length ? Decoration.set(ranges, true) : Decoration.none;
  }

  private setArmed(armed: boolean): void {
    if (this.armed === armed) return;
    this.armed = armed;
    this.view.contentDOM.classList.toggle(IMPORT_LINKS_ARMED_CLASS, armed);
  }

  private cancelGesture(): void {
    this.pending = null;
    this.pointerInside = false;
    this.setArmed(false);
  }

  private trackPendingMovement(event: { clientX: number; clientY: number }): void {
    const pending = this.pending;
    if (!pending) return;
    if (Math.max(Math.abs(event.clientX - pending.startX), Math.abs(event.clientY - pending.startY)) > DRAG_THRESHOLD) {
      this.pending = null;
    }
  }

  /**
   * Find the specifier under a pointer event. Prefer the decorated link
   * element that actually received the event: the DOM target stays accurate on
   * the first/last glyph and under fractional scaling, where coordinate hit
   * testing can land on the adjacent quote or whitespace. Fall back to
   * character coordinates when the event did not target a link element.
   */
  private linkAtEvent(event: MouseEvent): ImportSpecifier | undefined {
    if (this.specifiers.length === 0) return undefined;
    const target = event.target as Node | null;
    const element = target ? (target.nodeType === 1 ? target as Element : target.parentElement) : null;
    const linkElement = element?.closest<HTMLElement>(`.${IMPORT_LINK_CLASS}`);
    if (linkElement && this.view.contentDOM.contains(linkElement)) {
      try {
        return findImportSpecifierAt(this.specifiers, this.view.posAtDOM(linkElement, 0));
      } catch {
        return undefined;
      }
    }
    // Browser hit testing can attribute the last pixel column of a link to
    // the adjacent token (for example the closing quote) even though the
    // pointer is still inside the link's rendered box. Honor the painted
    // geometry before rejecting a non-link target.
    const links = this.view.contentDOM.querySelectorAll<HTMLElement>(`.${IMPORT_LINK_CLASS}`);
    for (const candidate of links) {
      for (const rect of candidate.getClientRects()) {
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) continue;
        try {
          return findImportSpecifierAt(this.specifiers, this.view.posAtDOM(candidate, 0));
        } catch {
          return undefined;
        }
      }
    }
    // The pointer landed on a rendered element that is not a link (for
    // example the middle of the adjacent quote). Trust the DOM target instead
    // of approximate coordinates, which can be a fraction of a pixel off.
    if (element && element !== this.view.contentDOM && this.view.contentDOM.contains(element)) return undefined;
    try {
      const hit = this.view.posAndSideAtCoords({ x: event.clientX, y: event.clientY });
      if (!hit) return undefined;
      // assoc -1 means the pointer is on the right half of the character before
      // `pos`; assoc 1 means the left half of the character at `pos`.
      const charPos = hit.assoc < 0 ? hit.pos - 1 : hit.pos;
      return findImportSpecifierAt(this.specifiers, charPos);
    } catch {
      return undefined;
    }
  }

  handleMouseDown(event: MouseEvent): boolean {
    this.pending = null;
    this.pointerInside = true;
    const modifier = isImportLinkModifier(event);
    this.setArmed(modifier);
    if (!isImportLinkGesture(event)) return false;

    const link = this.linkAtEvent(event);
    if (!link) return false;

    this.pending = {
      from: link.from,
      to: link.to,
      specifier: link.specifier,
      startX: event.clientX,
      startY: event.clientY,
    };
    // Consume the press so CodeMirror does not turn a link activation into a
    // selection change. Plain clicks and modifier clicks outside links still
    // reach CodeMirror's normal handlers untouched.
    event.preventDefault();
    return true;
  }

  handleMouseMove(event: MouseEvent): void {
    this.pointerInside = true;
    this.trackPendingMovement(event);
    this.setArmed(isImportLinkModifier(event));
  }

  handleMouseLeave(): void {
    this.pointerInside = false;
    this.setArmed(false);
  }

  handleBlur(): void {
    this.cancelGesture();
  }

  handleContextMenu(event: MouseEvent): boolean {
    if (!this.pending) return false;
    // On macOS Ctrl+click may also produce a context menu; a consumed link
    // activation should not open it.
    event.preventDefault();
    return true;
  }

  private handleDocumentMouseUp(event: MouseEvent): void {
    if (this.pointerInside || this.view.hasFocus) this.setArmed(isImportLinkModifier(event));
    const pending = this.pending;
    this.pending = null;
    if (!pending) return;

    if (!isImportLinkGesture(event)) return;
    if (Math.max(Math.abs(event.clientX - pending.startX), Math.abs(event.clientY - pending.startY)) > DRAG_THRESHOLD) return;

    const target = event.target as Node | null;
    if (target && typeof target.nodeType === "number" && !this.view.contentDOM.contains(target)) return;
    const released = this.linkAtEvent(event);
    if (!released || released.from !== pending.from || released.to !== pending.to || released.specifier !== pending.specifier) return;

    event.preventDefault();
    try {
      // Read the callback at activation time so a getter or a replaced method
      // on the options object takes effect without rebuilding the extension.
      this.options.onActivate(pending.specifier);
    } catch (error) {
      logException(this.view.state, error, "import link activation");
    }
  }

  private handleDocumentKey(event: KeyboardEvent): void {
    if (!this.view.hasFocus && !this.pointerInside) return;
    this.setArmed(isImportLinkModifier(event));
  }
}

const importLinksPlugin = ViewPlugin.define(
  (view, options: ImportLinksOptions) => new ImportLinksView(view, options),
  {
    decorations: plugin => plugin.decorations,
    eventHandlers: {
      mousedown(event) { return this.handleMouseDown(event); },
      mousemove(event) { this.handleMouseMove(event); },
      mouseleave() { this.handleMouseLeave(); },
      blur() { this.handleBlur(); },
      contextmenu(event) { return this.handleContextMenu(event); },
    },
  },
);

/**
 * Clickable import-path decorations for JavaScript/TypeScript editors.
 * Ctrl/Meta + primary click on a visible import specifier calls
 * `options.onActivate(specifier)` once; navigation and asynchronous resolution
 * are intentionally left to the caller. Reconfigure the extension (or expose a
 * getter / mutable method on `options`) to supply updated callbacks.
 */
export function importLinksExtension(options: ImportLinksOptions): Extension {
  return [importLinksPlugin.of(options), importLinkTheme];
}
