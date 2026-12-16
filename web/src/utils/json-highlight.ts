/**
 * A JSON value as readable text: pretty-printed, its tokens in spans.
 */
import { createElement } from './dom';

// Applied in this order to the text (a later pass also splits the text
// inside earlier tokens: a number inside a string is colored)
const JSON_TOKENS: [RegExp, string][] = [
  // Strings (including keys in "key": patterns)
  [/"([^"\\]*(\\.[^"\\]*)*)"/g, 'json-string'],
  [/\b(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/g, 'json-number'],
  // Booleans and null
  [/\b(true|false|null)\b/g, 'json-keyword'],
];

/** Wrap each match of `pattern` in the text nodes under `root` in a span of `className`. */
function wrapMatches(root: Node, pattern: RegExp, className: string): void {
  for (const child of [...root.childNodes]) {
    if (child.nodeType !== Node.TEXT_NODE) {
      wrapMatches(child, pattern, className);
      continue;
    }
    const text = child.textContent ?? '';
    const parts: (Node | string)[] = [];
    let last = 0;
    for (const match of text.matchAll(pattern)) {
      parts.push(text.slice(last, match.index), createElement('span', { class: className }, [match[0]]));
      last = match.index + match[0].length;
    }
    if (last === 0) continue;
    parts.push(text.slice(last));
    (child as Text).replaceWith(...parts.filter((part) => part !== ''));
  }
}

/** A block with the value; text that isn't JSON stays as it is. */
export function createJsonBlock(value: string, className: string): HTMLPreElement {
  const pre = createElement('pre', { class: className });
  try {
    pre.textContent = JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    pre.textContent = value;
    return pre;
  }
  for (const [pattern, tokenClass] of JSON_TOKENS) wrapMatches(pre, pattern, tokenClass);
  return pre;
}
