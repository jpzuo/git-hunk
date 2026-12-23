import { useEffect, useMemo, useRef, useState } from "react";
import { detectLanguage, openSyntaxSession, type LineTokens, type SyntaxSession } from "../highlighter";

interface ActiveSession {
  session: SyntaxSession;
  generation: number;
}

interface HighlightState {
  generation: number;
  content: string | null;
  lang: string | null;
  tokens: ReadonlyMap<number, LineTokens>;
  pending: boolean;
}

const EMPTY_TOKENS: ReadonlyMap<number, LineTokens> = new Map();
const RANGE_DEBOUNCE_MS = 35;

/**
 * Request tokens only for the rows a virtualized reader can currently see
 * (plus its own overscan). Old responses are discarded by both session
 * generation and request sequence.
 */
export function useCodeHighlight(
  content: string | null,
  path: string | null,
  fromLine: number,
  toLine: number,
): { tokens: ReadonlyMap<number, LineTokens>; pending: boolean } {
  const lang = useMemo(() => (path ? detectLanguage(path) : null), [path]);
  const sessionRef = useRef<ActiveSession | null>(null);
  const generationRef = useRef(0);
  const requestRef = useRef(0);
  const [state, setState] = useState<HighlightState>({
    generation: 0,
    content: null,
    lang: null,
    tokens: EMPTY_TOKENS,
    pending: false,
  });

  useEffect(() => {
    const generation = ++generationRef.current;
    requestRef.current++;
    if (content === null || !lang) {
      sessionRef.current = null;
      setState({ generation, content: null, lang, tokens: EMPTY_TOKENS, pending: false });
      return;
    }
    const session = openSyntaxSession(lang, content);
    sessionRef.current = { session, generation };
    setState({ generation, content, lang, tokens: EMPTY_TOKENS, pending: true });
    return () => {
      session.close();
      if (sessionRef.current?.session === session) sessionRef.current = null;
    };
  }, [content, lang]);

  useEffect(() => {
    const active = sessionRef.current;
    const from = Math.max(0, Math.floor(fromLine));
    const to = Math.floor(toLine);
    if (!active || content === null || !lang || to < from) return;
    const request = ++requestRef.current;
    let cancelled = false;
    setState((previous) => previous.generation === active.generation
      ? { ...previous, pending: true }
      : previous);
    const timer = setTimeout(() => {
      void active.session.requestRange(from, to).then((tokens) => {
        if (cancelled || requestRef.current !== request || sessionRef.current !== active) return;
        let next: ReadonlyMap<number, LineTokens> = EMPTY_TOKENS;
        if (tokens) {
          const map = new Map<number, LineTokens>();
          for (let index = 0; index < tokens.length; index++) map.set(from + index, tokens[index]);
          next = map;
        }
        setState({ generation: active.generation, content, lang, tokens: next, pending: false });
      });
    }, RANGE_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [content, lang, fromLine, toLine]);

  const current = state.generation === generationRef.current
    && state.content === content
    && state.lang === lang
    ? state
    : { tokens: EMPTY_TOKENS, pending: content !== null && Boolean(lang) };
  return { tokens: current.tokens, pending: current.pending };
}
