import { createHighlightDocument, type HighlightDocument } from "./engine";
import type { HighlightRequestMessage, HighlightResponse } from "./protocol";

interface SessionState {
  revision: number;
  doc?: HighlightDocument | null;
  load?: Promise<HighlightDocument | null>;
}

const sessions = new Map<string, SessionState>();

function post(message: HighlightResponse) {
  self.postMessage(message);
}

function replaceSession(message: Extract<HighlightRequestMessage, { type: "open" | "update" }>) {
  sessions.get(message.sessionId)?.doc?.dispose();
  const state: SessionState = { revision: message.revision };
  sessions.set(message.sessionId, state);
  const load = createHighlightDocument(
    message.content,
    message.lang,
    (selection, tokens) => {
      if (sessions.get(message.sessionId) !== state) return;
      post({
        type: "tokens",
        sessionId: message.sessionId,
        revision: message.revision,
        requestId: selection.requestId,
        fromLine: selection.fromLine,
        tokens,
      });
    },
  );
  state.load = load;
  void load.then((doc) => {
    if (sessions.get(message.sessionId) !== state || state.revision !== message.revision) {
      doc?.dispose();
      return;
    }
    state.doc = doc;
  }).catch(() => {
    if (sessions.get(message.sessionId) === state) state.doc = null;
  });
}

async function handle(message: HighlightRequestMessage) {
  switch (message.type) {
    case "open":
    case "update":
      replaceSession(message);
      return;
    case "close":
      sessions.get(message.sessionId)?.doc?.dispose();
      sessions.delete(message.sessionId);
      return;
    case "cancel":
      sessions.get(message.sessionId)?.doc?.cancel(message.requestId);
      return;
    case "request": {
      const state = sessions.get(message.sessionId);
      if (!state || state.revision !== message.revision) return;
      if (state.doc === undefined && state.load) await state.load;
      if (sessions.get(message.sessionId) !== state || state.revision !== message.revision) return;
      const doc = state.doc;
      if (!doc) {
        post({
          type: "tokens",
          sessionId: message.sessionId,
          revision: message.revision,
          requestId: message.requestId,
          fromLine: message.fromLine,
          tokens: null,
        });
        return;
      }
      doc.request({ requestId: message.requestId, fromLine: message.fromLine, toLine: message.toLine });
      return;
    }
  }
}

self.onmessage = (event: MessageEvent<HighlightRequestMessage>) => {
  void handle(event.data);
};
