/** What a copied artifact says (src/artifact/readable.ts). */
import { beforeEach, describe, expect, it } from 'vitest';
import { readableHtml } from '@/artifact/readable';
import { htmlToPlainText } from '@/utils/html-to-markdown';

const read = (html: string): string => {
  document.body.innerHTML = html;
  return readableHtml(document);
};

beforeEach(() => document.documentElement.removeAttribute('data-theme'));

describe('readableHtml', () => {
  it('keeps words and links, drops scripts, pictures, buttons and attributes', () => {
    expect(
      read('<style>p{}</style><h2 class="x">Tip</h2><p style="color:red">See <a href="https://a.cz" class="y">this</a></p><svg><text>1</text></svg><button>Go</button><script>1</script>')
    ).toBe('<h2>Tip</h2><p>See <a href="https://a.cz">this</a></p>');
  });

  it('shows ticks and typed values as they stand now', () => {
    document.body.innerHTML =
      '<ul class="mp-checklist"><li><label><input type="checkbox"> Milk</label></li><li><label><input type="checkbox"> Eggs</label></li></ul><p>For <input type="number" value="4"> people</p>';
    document.querySelectorAll('input')[1]!.checked = true;
    document.querySelectorAll('input')[2]!.value = '6';
    expect(htmlToPlainText(readableHtml(document))).toBe('☐ Milk\n☑ Eggs\n\nFor 6 people');
  });

  it('gives a checklist its boxes and no bullets, so a paste shows one mark per item', () => {
    const html = read(
      '<ul class="mp-checklist"><li><label><input type="checkbox"> Milk</label></li><li><label><input type="checkbox"> Eggs</label></li></ul><ul><li>Plain</li></ul>'
    );
    expect(html).not.toMatch(/<ul>\s*<li>\s*(<label>)?\s*[☐☑]/);
    expect(html).toContain('<ul><li>Plain</li></ul>');
  });

  it('opens every tab under its name, but leaves out what is hidden', () => {
    const html = read(
      '<div class="mp-tabs"><input type="radio" name="t" id="a" checked><label for="a">One</label><input type="radio" name="t" id="b"><label for="b">Two</label>' +
        '<div class="mp-tab-panel">first</div><div class="mp-tab-panel" style="display:none">second</div></div><p style="display:none">The answer is 42</p>'
    );
    expect(htmlToPlainText(html)).toBe('One\n\nfirst\n\nTwo\n\nsecond');
  });

  it('keeps a label and its number apart', () => {
    expect(htmlToPlainText(read('<div class="mp-stat"><span>Tip</span><strong>42</strong></div>'))).toBe('Tip 42');
  });
});

describe('htmlToPlainText', () => {
  it('has no marks: headings, bold, links and tables as plain lines', () => {
    expect(
      htmlToPlainText(
        '<h1>Plan</h1><p>Be <strong>early</strong>, see <a href="https://a.cz/x">the map</a></p><table><tr><th>Day</th><th>Km</th></tr><tr><td>Mon</td><td>5</td></tr></table><ol><li>Pack</li><li>Go</li></ol>'
      )
    ).toBe('Plan\n\nBe early, see the map (https://a.cz/x)\n\nDay | Km\nMon | 5\n\n1. Pack\n2. Go');
  });
});
