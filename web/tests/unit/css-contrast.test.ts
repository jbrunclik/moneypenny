/**
 * The palette stays readable in both themes (WCAG AA, 4.5:1), and the status
 * colours keep their roles: `--error`, `--success` and `--warning` colour text
 * and icons; a button that needs a red surface under white text uses
 * `--danger-fill`. In the dark theme the status colours are light tints, so
 * white text on them would be unreadable.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const STYLES = join(__dirname, "../../src/styles");
const AA = 4.5;
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

type Tokens = Record<string, string>;
function tokens(selector: RegExp): Tokens {
  const css = strip(readFileSync(join(STYLES, "variables.css"), "utf8"));
  const body = css.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  return Object.fromEntries(
    [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, name = "", value = ""]) => [
      name,
      value.trim(),
    ]),
  );
}
const dark = tokens(/:root/);
const themes: Record<string, Tokens> = {
  dark,
  light: { ...dark, ...tokens(/\[data-theme="light"\]/) },
};

function rgb(theme: Tokens, value: string): [number, number, number] {
  const ref = value.match(/^var\((--[\w-]+)\)$/)?.[1];
  if (ref) return rgb(theme, theme[ref] ?? "");
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  if (!hex) throw new Error(`not an opaque colour: "${value}"`);
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
}
function luminance(color: [number, number, number]): number {
  const [r, g, b] = color.map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(theme: Tokens, text: string, surface: string): number {
  const [a, b] = [text, surface].map((t) => luminance(rgb(theme, `var(${t})`))) as [number, number];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const PAIRS: [text: string, surfaces: string[]][] = [
  ["--text-primary", ["--bg-primary", "--bg-secondary", "--bg-tertiary", "--bg-hover"]],
  ["--text-secondary", ["--bg-primary", "--bg-secondary", "--bg-tertiary", "--bg-hover"]],
  ["--text-muted", ["--bg-primary", "--bg-secondary", "--bg-tertiary"]],
  ["--accent-text", ["--bg-primary", "--bg-secondary", "--bg-tertiary"]],
  ["--success", ["--bg-primary", "--bg-secondary"]],
  ["--error", ["--bg-primary", "--bg-secondary"]],
  ["--warning-text", ["--bg-primary", "--bg-secondary"]],
  [
    "--color-user-text",
    ["--bg-user", "--accent", "--accent-hover", "--danger-fill", "--danger-pressed"],
  ],
];

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return name.endsWith(".css") ? [path] : [];
  });
}

describe("palette", () => {
  for (const [name, theme] of Object.entries(themes)) {
    for (const [text, surfaces] of PAIRS) {
      it.each(surfaces)(`${name}: ${text} is readable on %s`, (surface) => {
        expect(contrast(theme, text, surface)).toBeGreaterThanOrEqual(AA);
      });
    }
  }

  it("uses no status text colour as a surface", () => {
    const fills = cssFiles(STYLES).flatMap((file) =>
      [
        ...strip(readFileSync(file, "utf8")).matchAll(
          /background(?:-color)?:\s*var\(--(?:error|error-hover|success)\)/g,
        ),
      ].map(([rule]) => `${relative(STYLES, file)}: ${rule}`),
    );
    expect(fills).toEqual([]);
  });
});
