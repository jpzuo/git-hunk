/** Messages exchanged between the UI-side highlighter and its single Worker. */
import type { LineTokens } from "./engine";

export interface OpenHighlight {
  type: "open";
  sessionId: string;
  revision: number;
  lang: string;
  content: string;
}

export interface UpdateHighlight {
  type: "update";
  sessionId: string;
  revision: number;
  lang: string;
  content: string;
}

export interface RequestHighlight {
  type: "request";
  sessionId: string;
  revision: number;
  requestId: number;
  fromLine: number;
  toLine: number;
}

export interface CancelHighlight {
  type: "cancel";
  sessionId: string;
  requestId: number;
}

export interface CloseHighlight {
  type: "close";
  sessionId: string;
}

export type HighlightRequestMessage =
  | OpenHighlight
  | UpdateHighlight
  | RequestHighlight
  | CancelHighlight
  | CloseHighlight;

export interface HighlightResponse {
  type: "tokens";
  sessionId: string;
  revision: number;
  requestId: number;
  fromLine: number;
  tokens: LineTokens[] | null;
}
