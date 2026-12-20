/**
 * What an artifact says, as plain HTML for the clipboard: the page as it
 * stands now (ticks, typed values, text its scripts wrote), every tab, and
 * nothing that is hidden (a quiz's answers), drawn or only pressed.
 */
const DROP = 'script, style, noscript, template, svg, canvas, button, img, video, audio, iframe, object';
/** Children these lay out side by side would run together as text */
const ROWS = '.mp-stat, .mp-row';

const isHidden = (el: Element, win: Window): boolean =>
  !el.matches('.mp-tab-panel') && win.getComputedStyle(el).display === 'none';

function controlText(el: Element): string {
  if (el instanceof HTMLSelectElement) return el.selectedOptions[0]?.textContent?.trim() ?? '';
  if (el instanceof HTMLTextAreaElement) return el.value;
  if (!(el instanceof HTMLInputElement)) return '';
  if (el.type === 'checkbox') return el.checked ? '☑ ' : '☐ ';
  return ['text', 'number', 'range', 'date', 'time'].includes(el.type) ? el.value : '';
}

const BOXED = /^\s*[☐☑]/;

/** A list whose every item starts with a box: a bullet beside it is a second mark */
function unbulletChecklists(root: Element): void {
  for (const list of root.querySelectorAll('ul')) {
    const items = [...list.children];
    if (!items.length || !items.every((li) => li.tagName === 'LI' && BOXED.test(li.textContent ?? ''))) continue;
    const lines = document.createElement('p');
    items.forEach((li, i) => {
      if (i) lines.append(document.createElement('br'));
      lines.append(...li.childNodes);
    });
    list.replaceWith(lines);
  }
}

/** Each tab's name becomes the heading of its panel. */
function unfoldTabs(root: Element): void {
  for (const tabs of root.querySelectorAll('.mp-tabs')) {
    const labels = [...tabs.children].filter((el) => el.tagName === 'LABEL');
    const panels = [...tabs.children].filter((el) => el.matches('.mp-tab-panel'));
    labels.forEach((label, i) => {
      const heading = document.createElement('h3');
      heading.textContent = label.textContent;
      panels[i]?.prepend(heading);
      label.remove();
    });
  }
}

export function readableHtml(doc: Document): string {
  const win = doc.defaultView;
  const copy = doc.body.cloneNode(true) as HTMLElement;
  // The clone has no layout and no live values: both are read from the page
  const live = [...doc.body.querySelectorAll('*')];
  const drop: Element[] = [];
  [...copy.querySelectorAll('*')].forEach((el, i) => {
    const source = live[i];
    if (!source || !win) return;
    if (el.matches(DROP) || isHidden(source, win)) drop.push(el);
    else if (el.matches('input, select, textarea')) el.replaceWith(controlText(source));
  });
  for (const el of drop) el.remove();
  unfoldTabs(copy);
  unbulletChecklists(copy);
  for (const row of copy.querySelectorAll(ROWS)) for (const child of [...row.children]) child.after(' ');
  for (const el of copy.querySelectorAll('*')) {
    for (const { name } of [...el.attributes]) if (name !== 'href') el.removeAttribute(name);
  }
  return copy.innerHTML.trim();
}
