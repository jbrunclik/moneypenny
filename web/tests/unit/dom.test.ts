/**
 * Unit tests for DOM utility functions
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  escapeHtml,
  getElementById,
  querySelector,
  querySelectorAll,
  createElement,
  autoResizeTextarea,
  isScrolledToBottom,
  distanceFromBottom,
  toggleClass,
  showElement,
  hideElement,
  clearElement,
} from '@/utils/dom';

describe('escapeHtml', () => {
  it('escapes HTML special characters', () => {
    expect(escapeHtml('<script>alert("xss")</script>')).toBe(
      '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'
    );
  });

  it('escapes ampersand', () => {
    expect(escapeHtml('foo & bar')).toBe('foo &amp; bar');
  });

  // The output goes into attributes too (alt="${...}", data-x="${...}"): an
  // unescaped quote there ends the attribute and lets the value add others
  it('escapes double and single quotes', () => {
    expect(escapeHtml(`say "hello" it's`)).toBe('say &quot;hello&quot; it&#39;s');
  });

  it('keeps a hostile value inside its attribute', () => {
    const div = document.createElement('div');
    div.innerHTML = `<span data-x="${escapeHtml('a" onclick="alert(1)')}"></span>`;
    const span = div.querySelector('span');
    expect(span?.getAttribute('onclick')).toBeNull();
    expect(span?.dataset.x).toBe('a" onclick="alert(1)');
  });

  it('handles empty string', () => {
    expect(escapeHtml('')).toBe('');
  });

  it('handles plain text without special characters', () => {
    expect(escapeHtml('Hello World')).toBe('Hello World');
  });

  it('handles multiple special characters', () => {
    expect(escapeHtml('<div class="test">&nbsp;</div>')).toBe(
      '&lt;div class=&quot;test&quot;&gt;&amp;nbsp;&lt;/div&gt;'
    );
  });
});

describe('getElementById', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="test-element">Test</div>';
  });

  it('returns element when found', () => {
    const element = getElementById<HTMLDivElement>('test-element');
    expect(element).not.toBeNull();
    expect(element?.textContent).toBe('Test');
  });

  it('returns null when not found', () => {
    const element = getElementById('nonexistent');
    expect(element).toBeNull();
  });
});

describe('querySelector', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div class="container">
        <span class="item">First</span>
        <span class="item">Second</span>
      </div>
    `;
  });

  it('returns first matching element', () => {
    const element = querySelector<HTMLSpanElement>('.item');
    expect(element).not.toBeNull();
    expect(element?.textContent).toBe('First');
  });

  it('returns null when not found', () => {
    const element = querySelector('.nonexistent');
    expect(element).toBeNull();
  });

  it('searches within parent when provided', () => {
    const container = querySelector<HTMLDivElement>('.container');
    const item = querySelector<HTMLSpanElement>('.item', container!);
    expect(item?.textContent).toBe('First');
  });
});

describe('querySelectorAll', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <ul>
        <li class="item">One</li>
        <li class="item">Two</li>
        <li class="item">Three</li>
      </ul>
    `;
  });

  it('returns all matching elements', () => {
    const items = querySelectorAll<HTMLLIElement>('.item');
    expect(items.length).toBe(3);
    expect(items[0]?.textContent).toBe('One');
    expect(items[2]?.textContent).toBe('Three');
  });

  it('returns empty NodeList when not found', () => {
    const items = querySelectorAll('.nonexistent');
    expect(items.length).toBe(0);
  });
});

describe('createElement', () => {
  it('creates element with tag', () => {
    const div = createElement('div');
    expect(div.tagName).toBe('DIV');
  });

  it('creates element with attributes', () => {
    const input = createElement('input', {
      type: 'text',
      placeholder: 'Enter text',
      'data-testid': 'my-input',
    });
    expect(input.type).toBe('text');
    expect(input.placeholder).toBe('Enter text');
    expect(input.dataset.testid).toBe('my-input');
  });

  it('creates element with text children', () => {
    const p = createElement('p', {}, ['Hello, ', 'World!']);
    expect(p.textContent).toBe('Hello, World!');
  });

  it('creates element with node children', () => {
    const span = createElement('span', {}, ['Text']);
    const div = createElement('div', {}, [span]);
    expect(div.children.length).toBe(1);
    expect(div.children[0]?.tagName).toBe('SPAN');
  });

  it('creates element with mixed children', () => {
    const span = createElement('span', {}, ['inside']);
    const p = createElement('p', {}, ['Before ', span, ' after']);
    expect(p.textContent).toBe('Before inside after');
  });

  it('creates element with class attribute', () => {
    const div = createElement('div', { class: 'foo bar' });
    expect(div.classList.contains('foo')).toBe(true);
    expect(div.classList.contains('bar')).toBe(true);
  });
});

describe('autoResizeTextarea', () => {
  it('sets height based on scrollHeight', () => {
    const textarea = document.createElement('textarea');
    textarea.value = 'Some text';
    document.body.appendChild(textarea);

    // Mock scrollHeight
    Object.defineProperty(textarea, 'scrollHeight', { value: 100 });

    autoResizeTextarea(textarea);

    expect(textarea.style.height).toBe('100px');

    document.body.removeChild(textarea);
  });

  it('leaves a hidden textarea at its rows instead of a 0px sliver', () => {
    // Hidden (display: none) it measures 0; a stale height of 0 stayed
    // when the input area was shown again
    const textarea = document.createElement('textarea');
    textarea.style.height = '80px';
    Object.defineProperty(textarea, 'scrollHeight', { value: 0 });

    autoResizeTextarea(textarea);

    expect(textarea.style.height).toBe('');
  });
});

describe('distanceFromBottom', () => {
  it('is how far the container sits above its bottom, never negative', () => {
    const list = document.createElement('div');
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 6000 });
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 800 });
    Object.defineProperty(list, 'scrollTop', { configurable: true, writable: true, value: 5150 });
    expect(distanceFromBottom(list)).toBe(50);
    list.scrollTop = 5300; // iOS rubber-band overscroll
    expect(distanceFromBottom(list)).toBe(0);
  });
});

describe('isScrolledToBottom', () => {
  it('returns true when at bottom', () => {
    const div = document.createElement('div');
    Object.defineProperty(div, 'scrollHeight', { value: 1000 });
    Object.defineProperty(div, 'scrollTop', { value: 500 });
    Object.defineProperty(div, 'clientHeight', { value: 500 });

    expect(isScrolledToBottom(div)).toBe(true);
  });

  it('returns true when within threshold of bottom', () => {
    const div = document.createElement('div');
    Object.defineProperty(div, 'scrollHeight', { value: 1000 });
    Object.defineProperty(div, 'scrollTop', { value: 450 });
    Object.defineProperty(div, 'clientHeight', { value: 500 });

    expect(isScrolledToBottom(div, 100)).toBe(true);
  });

  it('returns false when not at bottom', () => {
    const div = document.createElement('div');
    Object.defineProperty(div, 'scrollHeight', { value: 1000 });
    Object.defineProperty(div, 'scrollTop', { value: 0 });
    Object.defineProperty(div, 'clientHeight', { value: 500 });

    expect(isScrolledToBottom(div)).toBe(false);
  });

  it('uses default threshold of 100', () => {
    const div = document.createElement('div');
    Object.defineProperty(div, 'scrollHeight', { value: 1000 });
    Object.defineProperty(div, 'scrollTop', { value: 401 });
    Object.defineProperty(div, 'clientHeight', { value: 500 });

    // 1000 - 401 - 500 = 99 < 100, so should be true
    expect(isScrolledToBottom(div)).toBe(true);
  });
});

describe('toggleClass', () => {
  it('adds class when not present', () => {
    const div = document.createElement('div');
    const result = toggleClass(div, 'active');
    expect(result).toBe(true);
    expect(div.classList.contains('active')).toBe(true);
  });

  it('removes class when present', () => {
    const div = document.createElement('div');
    div.classList.add('active');
    const result = toggleClass(div, 'active');
    expect(result).toBe(false);
    expect(div.classList.contains('active')).toBe(false);
  });

  it('forces class on', () => {
    const div = document.createElement('div');
    div.classList.add('active');
    const result = toggleClass(div, 'active', true);
    expect(result).toBe(true);
    expect(div.classList.contains('active')).toBe(true);
  });

  it('forces class off', () => {
    const div = document.createElement('div');
    const result = toggleClass(div, 'active', false);
    expect(result).toBe(false);
    expect(div.classList.contains('active')).toBe(false);
  });
});

describe('showElement', () => {
  it('removes hidden class', () => {
    const div = document.createElement('div');
    div.classList.add('hidden');
    showElement(div);
    expect(div.classList.contains('hidden')).toBe(false);
  });

  it('does nothing if not hidden', () => {
    const div = document.createElement('div');
    showElement(div);
    expect(div.classList.contains('hidden')).toBe(false);
  });
});

describe('hideElement', () => {
  it('adds hidden class', () => {
    const div = document.createElement('div');
    hideElement(div);
    expect(div.classList.contains('hidden')).toBe(true);
  });

  it('keeps hidden class if already hidden', () => {
    const div = document.createElement('div');
    div.classList.add('hidden');
    hideElement(div);
    expect(div.classList.contains('hidden')).toBe(true);
  });
});

describe('clearElement', () => {
  it('removes all text content', () => {
    const div = document.createElement('div');
    div.textContent = 'Hello World';
    clearElement(div);
    expect(div.textContent).toBe('');
  });

  it('removes all child elements', () => {
    const div = document.createElement('div');
    div.innerHTML = '<span>Child 1</span><span>Child 2</span>';
    expect(div.children.length).toBe(2);
    clearElement(div);
    expect(div.children.length).toBe(0);
    expect(div.innerHTML).toBe('');
  });

  it('handles already empty elements', () => {
    const div = document.createElement('div');
    clearElement(div);
    expect(div.textContent).toBe('');
    expect(div.children.length).toBe(0);
  });

  it('removes nested content', () => {
    const div = document.createElement('div');
    div.innerHTML = '<div><span>Nested</span></div>';
    clearElement(div);
    expect(div.innerHTML).toBe('');
  });
});
