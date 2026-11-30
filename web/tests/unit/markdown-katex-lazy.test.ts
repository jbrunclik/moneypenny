/**
 * KaTeX loads on the first formula, not with the app (519 KB out of the
 * startup bundle, Nov 30 2026). Until it arrives a formula shows as its
 * TeX; a failed load retries on the next formula. The failure cases run
 * first: once loaded, the module stays loaded for this file.
 */
import { describe, it, expect, vi } from 'vitest';
import { ensureKatex, renderMarkdown, _setKatexLoader } from '@/utils/markdown';
import { setSanitizedHtml } from '@/utils/dom';
import { KATEX_RETRY_AFTER_MS } from '@/config';

describe('KaTeX before it has loaded', () => {
  it('a failed load leaves the TeX visible and retries only after a pause', async () => {
    // A streaming reply renders every frame: without the pause a missing
    // chunk would be requested at frame rate for the rest of the reply
    vi.useFakeTimers({ toFake: ['Date'] });
    const failing = vi.fn(() => Promise.reject(new Error('chunk 404 after a deploy')));
    _setKatexLoader(failing);
    const html = renderMarkdown('Area $x^2$ here');
    expect(html).toContain('math-pending');
    expect(html).toContain('$x^2$');
    expect(html).not.toContain('class="katex"');
    await expect(ensureKatex()).resolves.toBeUndefined();
    renderMarkdown('Again $y$');
    renderMarkdown('Again $y$ and more');
    expect(failing).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + KATEX_RETRY_AFTER_MS);
    renderMarkdown('Later $z$');
    expect(failing).toHaveBeenCalledTimes(2);
    await ensureKatex();
    _setKatexLoader();
    vi.useRealTimers();
  });

  it('escapes the TeX it shows', () => {
    _setKatexLoader(() => new Promise(() => {})); // never arrives
    const html = renderMarkdown('$<img src=x onerror=alert(1)>$');
    expect(html).not.toContain('<img');
    _setKatexLoader();
  });
});

describe('KaTeX once loaded', () => {
  it('turns the formulas already on screen into math, in place', async () => {
    // A finished streamed reply keeps its last frame: only its TeX changes
    document.body.innerHTML = '<div id="reply"></div><div id="note">kept</div>';
    setSanitizedHtml(document.getElementById('reply')!, renderMarkdown('Inline $x^2$ and $$y_1$$'));
    expect(document.querySelectorAll('.math-pending')).toHaveLength(2);
    await ensureKatex();
    expect(document.querySelectorAll('.math-pending')).toHaveLength(0);
    expect(document.querySelectorAll('#reply .katex')).toHaveLength(2);
    expect(document.querySelector('#reply .katex-display')).not.toBeNull();
    expect(document.getElementById('note')?.textContent).toBe('kept');
  });

  it('renders the same text as math once loaded (a streaming reply’s next frame)', () => {
    const html = renderMarkdown('Streaming $x^2$');
    expect(html).toContain('class="katex"');
    expect(html).not.toContain('math-pending');
  });
});
