import { diff } from "@codemirror/merge";

/** Compare whole lines as atomic characters, preserving interior anchors in large files. */
export function compareLines(source: string[], target: string[]): number[] {
  const mapping = Array<number>(source.length).fill(-1);
  let prefix = 0;
  while (prefix < source.length && prefix < target.length && source[prefix] === target[prefix]) {
    mapping[prefix] = prefix; prefix++;
  }
  let endA = source.length, endB = target.length;
  while (endA > prefix && endB > prefix && source[endA - 1] === target[endB - 1]) mapping[--endA] = --endB;
  if (prefix === endA || prefix === endB) return mapping;
  // Bound the character dictionary for extremely large inputs.
  if (new Set([...source, ...target]).size > 60_000) {
    return mapping;
  }
  const dictionary = new Map<string, string>();
  const encode = (lines: string[]) => lines.map(line => {
    let id = dictionary.get(line);
    if (id === undefined) {
      let code = dictionary.size + 1;
      if (code >= 0xd800) code += 0x800;
      id = String.fromCharCode(code);
      dictionary.set(line, id);
    }
    return id;
  }).join("");
  const a = encode(source.slice(prefix, endA)), b = encode(target.slice(prefix, endB));
  let fromA = 0, fromB = 0;
  for (const change of [...diff(a, b, { scanLimit: 10_000, timeout: 80 }), { fromA: a.length, toA: a.length, fromB: b.length, toB: b.length }]) {
    while (fromA < change.fromA && fromB < change.fromB) {
      if (source[prefix + fromA] === target[prefix + fromB]) mapping[prefix + fromA] = prefix + fromB;
      fromA++; fromB++;
    }
    fromA = change.toA; fromB = change.toB;
  }
  return mapping;
}

export function correspondingLine(mapping: number[], line: number): number {
  if (mapping[line] >= 0) return mapping[line];
  for (let distance = 1; distance < mapping.length; distance++) {
    if (line - distance >= 0 && mapping[line - distance] >= 0) return mapping[line - distance] + distance;
    if (line + distance < mapping.length && mapping[line + distance] >= 0) return Math.max(0, mapping[line + distance] - distance);
  }
  return line;
}

const comparisons = new Map<string, number[]>();
/** Reuse source/result correspondence while the result is edited. */
export function compareText(source: string, target: string): number[] {
  source = source.replace(/\r\n/g, "\n");
  target = target.replace(/\r\n/g, "\n");
  const key = JSON.stringify([source, target]);
  const cached = comparisons.get(key);
  if (cached) return cached;
  const mapping = compareLines(source.split("\n"), target.split("\n"));
  if (comparisons.size >= 8) comparisons.delete(comparisons.keys().next().value!);
  comparisons.set(key, mapping);
  return mapping;
}
