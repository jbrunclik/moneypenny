/**
 * Slash menu: typing "/" in an empty composer (inside a program) lists the
 * quick actions, filtered by what follows the slash. Rendered inside the
 * composer pill above the textarea. Presentation only.
 */
import type { QuickAction } from "../types/api";
import { clearElement, createElement } from "../utils/dom";

export function filterQuickActions(actions: QuickAction[], filter: string): QuickAction[] {
  const q = filter.trim().toLowerCase();
  if (!q) return actions;
  return actions.filter(
    (a) => a.label.toLowerCase().includes(q) || a.body.toLowerCase().includes(q),
  );
}

const plain = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[.!?…\s]+$/, "");

/** What the row says under its label: the message when it adds something
 * ("Plan today." under Plan today does not), and that it asks first. */
function slashDetail(action: QuickAction): string {
  const body = plain(action.body);
  const said = body && !plain(action.label).startsWith(body) ? action.body : "";
  const count = action.fields.length;
  const asks = count ? `asks ${count} question${count === 1 ? "" : "s"} first` : "";
  if (said && asks) return `${said} · ${asks}`;
  return said || (asks && asks[0]!.toUpperCase() + asks.slice(1));
}

export function renderSlashMenu(
  container: HTMLElement,
  actions: QuickAction[],
  activeIndex: number,
  onPick: (action: QuickAction) => void,
): void {
  clearElement(container);
  container.append(
    ...actions.map((a, i) => {
      const detail = slashDetail(a);
      return createElement(
        "button",
        {
          type: "button",
          class: `qa-slash-item${i === activeIndex ? " active" : ""}`,
          role: "option",
          "aria-selected": String(i === activeIndex),
          "data-index": String(i),
        },
        [
          createElement("span", { class: "qa-slash-emoji", "aria-hidden": "true" }, [a.emoji]),
          createElement("span", { class: "qa-slash-label" }, [a.label]),
          !!detail && createElement("span", { class: "qa-slash-body" }, [detail]),
        ],
      );
    }),
  );
  container.onclick = (e) => {
    const item = (e.target as HTMLElement).closest<HTMLElement>(".qa-slash-item");
    if (!item) return;
    const action = actions[Number(item.dataset.index)];
    if (action) onPick(action);
  };
  container.classList.toggle("hidden", actions.length === 0);
}

export function clearSlashMenu(container: HTMLElement): void {
  clearElement(container);
  container.onclick = null;
  container.classList.add("hidden");
}
