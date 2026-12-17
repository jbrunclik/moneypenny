/** A ```draft block: a text to send, in its own block, copied exactly as written. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { copyInlineContent } from '@/core/file-actions';
import { renderMarkdown } from '@/utils/markdown';

const TEXT =
  'V sobotu otevíráme v Karlíně. Stavte se na kávu & "koláč".\n\nOd devíti jsme tu pro vás.\n- <b>Tým</b>';

beforeEach(() => {
  document.body.innerHTML = renderMarkdown(`Čas otevření jsem přesunula.\n\n\`\`\`draft\n${TEXT}\n\`\`\``);
});

describe('a draft', () => {
  it('reads as prose beside the words about it', () => {
    const draft = document.querySelector('.draft')!;
    expect(draft.querySelectorAll('.draft-body > p').length).toBeGreaterThan(1);
    expect(draft.querySelector('pre, b')).toBeNull();
    expect(draft.textContent).not.toContain('přesunula');
  });

  it('copies its source byte for byte', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await copyInlineContent(document.querySelector<HTMLButtonElement>('.draft .inline-copy-btn')!);
    expect(writeText).toHaveBeenCalledWith(TEXT);
    vi.unstubAllGlobals();
  });
});
