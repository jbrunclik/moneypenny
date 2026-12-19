/**
 * A stored JSON value for reading: named rows and lists instead of braces and
 * quotes. Text that isn't JSON stays as it is.
 */
import { createElement } from "../utils/dom";
import { formatCalendarDay } from "../utils/relative-time";

/** snake_case or camelCase words; an id, a date or "a:b" is left alone. */
const WORDS_KEY = /^[a-z]+(?:[_ ]?[A-Za-z0-9]+)*$/;
const LIST_ON_ONE_LINE_CHARS = 80;
const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** "monthly_km" → "Monthly km". */
export function keyLabel(key: string): string {
  if (!WORDS_KEY.test(key)) return key;
  const words = key
    .replaceAll("_", " ")
    .replace(/([a-z])([A-Z])/g, (_, end: string, start: string) => `${end} ${start.toLowerCase()}`);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function plainText(value: unknown): string {
  if (value === null || value === "") return "–";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string" && CALENDAR_DAY.test(value)) return formatCalendarDay(value);
  return String(value);
}

function isPlain(value: unknown): boolean {
  return typeof value !== "object" || value === null;
}

function listOf(items: unknown[]): HTMLElement | string {
  if (items.length === 0) return "–";
  const line = items.map(plainText).join(", ");
  if (items.every(isPlain) && line.length <= LIST_ON_ONE_LINE_CHARS) return line;
  return createElement(
    "ul",
    { class: "data-list" },
    items.map((item) => createElement("li", {}, [shown(item)])),
  );
}

function shown(value: unknown): HTMLElement | string {
  if (Array.isArray(value)) return listOf(value);
  if (typeof value !== "object" || value === null) return plainText(value);
  const entries = Object.entries(value);
  if (entries.length === 0) return "–";
  return createElement(
    "dl",
    { class: "data-rows" },
    entries.map(([key, inner]) => {
      const content = shown(inner);
      return createElement("div", typeof content === "string" ? {} : { class: "data-nested" }, [
        createElement("dt", { title: key }, [keyLabel(key)]),
        createElement("dd", {}, [content]),
      ]);
    }),
  );
}

export function createDataValue(json: string, className: string): HTMLElement {
  let value: unknown = json;
  try {
    value = JSON.parse(json);
  } catch {
    // Not JSON: shown as it is
  }
  return createElement("div", { class: `data-value ${className}` }, [shown(value)]);
}
