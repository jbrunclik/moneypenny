/**
 * File actions module.
 * Handles file download, preview, and clipboard operations.
 */

import { createLogger } from '../utils/logger';
import { artifactCopyText } from '../components/messages/artifacts';
import { conversations } from '../api/conversations';
import { documents } from '../api/documents';
import { files } from '../api/files';
import { showToast, toast } from '../components/Toast';
import { CHECK_ICON, setIcon } from '../utils/icons';
import { hapticTick } from '../utils/haptics';
import { htmlToMarkdown } from '../utils/html-to-markdown';

const log = createLogger('file-actions');

function isStandaloneApp(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    Boolean(window.matchMedia?.('(display-mode: standalone)').matches)
  );
}

/** Touch devices that can share files get the share sheet instead of a download. */
function prefersShareSheet(file: File): boolean {
  return Boolean(window.matchMedia?.('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] }));
}

/**
 * Open the share sheet for a file. iOS only allows it within a tap, and the
 * fetch before it can outlast that window: then a Save button offers a fresh
 * tap. Cancelling the sheet is not an error.
 */
async function shareFile(file: File): Promise<void> {
  try {
    await navigator.share({ files: [file] });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      showToast({
        type: 'info',
        message: `${file.name} is ready.`,
        action: { label: 'Save', onClick: () => void navigator.share({ files: [file] }).catch(() => undefined) },
      });
      return;
    }
    throw error;
  }
}

/**
 * Open a file in a new browser tab (for preview).
 */
export async function openFileInNewTab(
  messageId: string,
  fileIndex: number,
  fileName: string,
  fileType: string
): Promise<void> {
  try {
    const blob = await files.fetchFile(messageId, fileIndex);
    // The installed app opens window.open(blob) in an in-app browser that
    // can't read the app's blob URLs - a blank sheet. Hand the file over.
    const file = new File([blob], fileName, { type: blob.type || fileType });
    if (isStandaloneApp() && prefersShareSheet(file)) {
      await shareFile(file);
      return;
    }
    const url = URL.createObjectURL(blob);

    // Open in new tab
    const newTab = window.open(url, '_blank');

    // Clean up URL after a delay (give time for the tab to load)
    // For PDFs and other documents, the browser needs the URL to remain valid
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 60000); // Keep URL valid for 1 minute

    if (!newTab) {
      toast.warning('The browser blocked the preview. Allow pop-ups to see files.');
    }
  } catch (error) {
    log.error('Failed to open file', { error, messageId, fileIndex, fileName, fileType });
    toast.error('Couldn’t open the file.');
  }
}

/**
 * Download a file with correct filename.
 */
export async function downloadFile(messageId: string, fileIndex: number, fileName: string): Promise<void> {
  try {
    await saveBlob(await files.fetchFile(messageId, fileIndex), fileName);
  } catch (error) {
    log.error('Failed to download file', { error, messageId, fileIndex, fileName });
    toast.error('Couldn’t download the file.');
  }
}

/** Download a saved document (the Library) with its file name. */
export async function downloadDocument(documentId: string, fileName: string): Promise<void> {
  try {
    await saveBlob(await documents.fetchFile(documentId), fileName);
  } catch (error) {
    log.error('Failed to download document', { error, documentId });
    toast.error('Couldn’t download the document.');
  }
}

/** Hand the user a file: the share sheet where a download goes nowhere, else a download. */
async function saveBlob(blob: Blob, fileName: string): Promise<void> {
  const file = new File([blob], fileName, { type: blob.type });
  // The installed iPhone app has no download manager: <a download> on a
  // blob URL does nothing there. The share sheet has "Save to Files".
  if (prefersShareSheet(file)) {
    await shareFile(file);
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** Download the conversation as a Markdown file named after its title. */
export async function exportConversation(convId: string): Promise<void> {
  try {
    const { blob, fileName } = await conversations.exportMarkdown(convId);
    await saveBlob(blob, fileName);
  } catch (error) {
    log.error('Failed to export conversation', { error, conversationId: convId });
    toast.error('Couldn’t export the chat.');
  }
}

/**
 * Copy message content to clipboard with rich text support.
 */
export async function copyMessageContent(button: HTMLButtonElement): Promise<void> {
  const messageEl = button.closest('.message');
  const contentEl = messageEl?.querySelector('.message-content');

  if (!contentEl) return;

  // Clone the content and remove non-response elements (files, thinking/tool traces, inline copy buttons)
  const clone = contentEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.message-files').forEach((el) => el.remove());
  clone.querySelectorAll('.thinking-indicator').forEach((el) => el.remove());
  clone.querySelectorAll('.inline-copy-btn, .inline-tool-btn, .draft-label').forEach((el) => el.remove());
  clone.querySelectorAll('.code-language').forEach((el) => el.remove());

  // textContent drops <br> (user bubbles render newlines that way); keep them
  // as \n in the plain text, leaving the HTML copy untouched
  // Grounding source numbers are UI, not text
  clone.querySelectorAll('sup.claim-cite').forEach((el) => el.remove());
  const textClone = clone.cloneNode(true) as HTMLElement;
  textClone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  // Artifacts live outside the text: name them so the copy is complete
  const artifacts = messageEl ? artifactCopyText(messageEl) : '';
  // The plain text is the reply's Markdown (headings, lists, links, bold
  // survive a paste into a plain-text editor); unformatted text as is
  const body = htmlToMarkdown(clone.innerHTML) ?? textClone.textContent?.trim();
  const textContent = [body, artifacts].filter(Boolean).join('\n\n');
  if (!textContent) return;

  try {
    // Copy as both plain text and HTML for rich text support
    await copyWithRichText(clone.innerHTML, textContent);
    showCopySuccess(button);
  } catch (error) {
    log.error('Failed to copy to clipboard', { error });
    toast.error('Couldn’t copy that.');
  }
}

/**
 * Copy inline content (code blocks, tables) to clipboard.
 */
export async function copyInlineContent(button: HTMLButtonElement): Promise<void> {
  const wrapper = button.closest('.copyable-content');
  if (!wrapper) return;

  const isCodeBlock = wrapper.classList.contains('code-block-wrapper');
  const isTable = wrapper.classList.contains('table-wrapper');

  let textContent: string;
  let htmlContent: string;

  if (isCodeBlock) {
    // For code blocks, copy plain text only (no formatting needed)
    const codeEl = wrapper.querySelector('code');
    textContent = codeEl?.textContent?.trim() || '';
    htmlContent = `<pre><code>${textContent}</code></pre>`;
  } else if (isTable) {
    // For tables, copy with HTML formatting
    const tableEl = wrapper.querySelector('table');
    if (!tableEl) return;
    textContent = tableToPlainText(tableEl);
    htmlContent = tableEl.outerHTML;
  } else if (wrapper.classList.contains('draft')) {
    const body = wrapper.querySelector('.draft-body')?.cloneNode(true) as HTMLElement | undefined;
    htmlContent = body?.innerHTML ?? '';
    body?.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    textContent = body?.textContent ?? '';
  } else {
    return;
  }

  if (!textContent) return;

  try {
    await copyWithRichText(htmlContent, textContent);
    showCopySuccess(button);
  } catch (error) {
    log.error('Failed to copy to clipboard', { error });
    toast.error('Couldn’t copy that.');
  }
}

/**
 * Copy content with both HTML and plain text formats.
 */
async function copyWithRichText(html: string, plainText: string): Promise<void> {
  // Try to use the modern clipboard API with multiple formats
  if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
    try {
      const htmlBlob = new Blob([html], { type: 'text/html' });
      const textBlob = new Blob([plainText], { type: 'text/plain' });
      const clipboardItem = new ClipboardItem({
        'text/html': htmlBlob,
        'text/plain': textBlob,
      });
      await navigator.clipboard.write([clipboardItem]);
      return;
    } catch {
      // Fall back to plain text if ClipboardItem fails
    }
  }

  // Fallback to plain text only
  await navigator.clipboard.writeText(plainText);
}

/**
 * Convert table to plain text with tab-separated values.
 */
function tableToPlainText(table: HTMLTableElement): string {
  const rows: string[] = [];

  table.querySelectorAll('tr').forEach((tr) => {
    const cells: string[] = [];
    tr.querySelectorAll('th, td').forEach((cell) => {
      cells.push((cell.textContent || '').trim());
    });
    rows.push(cells.join('\t'));
  });

  return rows.join('\n');
}

/**
 * Show copy success feedback on button.
 */
function showCopySuccess(button: HTMLButtonElement): void {
  hapticTick();
  const originalContent = Array.from(button.childNodes);
  const label = button.querySelector('.inline-copy-label');
  // A worded button keeps its width: only the word changes
  button.style.minWidth = label ? `${button.offsetWidth}px` : '';
  setIcon(button, CHECK_ICON);
  if (label) button.append('Copied');
  button.classList.add('copied');

  setTimeout(() => {
    button.replaceChildren(...originalContent);
    button.style.minWidth = '';
    button.classList.remove('copied');
  }, 2000);
}
