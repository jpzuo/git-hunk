import type { TerminalOutputState } from "../hooks/useTerminals";

/** How much of a terminal's chunked output has already been written to xterm. */
export interface ConsumedOutput {
  chunkIndex: number;
  offset: number;
  trimmed: number;
}

/**
 * Writes only the output that appeared since the previous call.
 * Falls back to a full reset + rewrite when the consumed position was trimmed
 * away by the output cap or no longer lies inside the chunk list.
 */
export function consumeTerminalOutput(
  record: TerminalOutputState,
  consumed: ConsumedOutput | null,
  write: (text: string) => void,
  reset: () => void,
): ConsumedOutput {
  const chunks = record.chunks;
  const last = chunks.length - 1;
  const position = { chunkIndex: last, offset: last >= 0 ? chunks[last].length : 0, trimmed: record.trimmedChunks };
  if (!consumed || last < 0) {
    if (last >= 0) write(chunks.join(""));
    return position;
  }
  const index = consumed.chunkIndex - (record.trimmedChunks - consumed.trimmed);
  if (index < 0 || index > last || consumed.offset > chunks[index].length) {
    reset();
    write(chunks.join(""));
    return position;
  }
  const tail = chunks[index].slice(consumed.offset);
  if (tail) write(tail);
  for (let i = index + 1; i <= last; i++) write(chunks[i]);
  return position;
}
