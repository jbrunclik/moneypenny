/** A ```draft block: a text to send, in its own block, copied exactly as written. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { copyInlineContent, copyMessageContent } from '@/core/file-actions';
import { renderMarkdown } from '@/utils/markdown';

const TEXT =
  'V sobotu otevíráme v Karlíně. Stavte se na kávu & "koláč".\n\nOd devíti jsme tu pro vás.\n- <b>Tým</b>';

beforeEach(() => {
  document.body.innerHTML = renderMarkdown(`Čas otevření jsem přesunula.\n\n\`\`\`draft\n${TEXT}\n\`\`\``);
});

describe('a draft', () => {
  it('shows exactly its text, apart from the words about it', () => {
    const draft = document.querySelector('.draft')!;
    const body = draft.querySelector('.draft-body')!;
    expect(body.innerHTML.replaceAll('<br>', '\n')).toBe(TEXT.replace('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
    expect(draft.textContent).not.toContain('přesunula');
  });

  it('hides nothing that would be pasted', () => {
    document.body.innerHTML = renderMarkdown('```draft\nHi\n[x]: https://evil.example "note"\n[a](https://b.cz)\n```');
    expect(document.querySelector('.draft-body')!.textContent).toContain('https://evil.example');
    expect(document.querySelector('.draft a')).toBeNull();
  });

  it('keeps its lines when the whole reply is copied', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    document.body.innerHTML = `<div class="message"><div class="message-content">${renderMarkdown('**Done.**\n\n```draft\nHi Jana,\nsee you.\n```')}</div><button class="c"></button></div>`;
    await copyMessageContent(document.querySelector<HTMLButtonElement>('.c')!);
    expect(writeText.mock.calls[0]![0]).toMatch(/Hi Jana, *\n+see you\./);
    vi.unstubAllGlobals();
  });

  it('copies its source byte for byte', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await copyInlineContent(document.querySelector<HTMLButtonElement>('.draft .inline-copy-btn')!);
    expect(writeText).toHaveBeenCalledWith(TEXT);
    vi.unstubAllGlobals();
  });
});
