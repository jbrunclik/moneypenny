/**
 * E2E tests for file attachments, image loading scroll, and upload progress
 */
import {
  test,
  expect,
  pngBase64,
  disableStreaming,
  setBatchDelay,
  resetBatchDelay,
} from './fixtures';
import { Buffer } from 'buffer';
import { appReady, nextFrames, scrollSettled } from '../waits';

test.describe('Chat - Image Loading Scroll', () => {
  /**
   * REGRESSION TEST: Image at top of conversation causing scroll issues
   *
   * Bug: When loading a conversation with an image at the TOP (above viewport),
   * the image loading would increase scrollHeight, making it appear the user
   * had scrolled away from the bottom. The position-based scroll listener
   * would then disable auto-scroll before the final smooth scroll could run.
   *
   * Fix: Changed setupUserScrollListener to use direction-based detection
   * (like streaming scroll listener). Only disables scroll mode when scrollTop
   * DECREASES (user actually scrolled up), not when distanceFromBottom increases
   * due to images loading above viewport.
   */
  test('scrolls to bottom when conversation has image at top', async ({ page }) => {
    // Create a conversation with many messages and an image in the first message
    // The image will be above the viewport when we scroll to bottom

    // Create messages: first one has an image, then several text messages
    const messages = [
      {
        role: 'user',
        content: 'Here is an image',
        files: [
          {
            name: 'test-image.png',
            type: 'image/png',
            data: pngBase64,
          },
        ],
      },
      { role: 'assistant', content: 'I see the image you shared.' },
    ];

    // Add more messages to ensure the image is above the viewport
    for (let i = 0; i < 10; i++) {
      messages.push({ role: 'user', content: `Follow-up message ${i + 1}` });
      messages.push({
        role: 'assistant',
        content: `This is a response to follow-up ${i + 1}. It has some content to take up space.`,
      });
    }

    // Seed the conversation via test API
    const response = await page.request.post('/test/seed', {
      data: {
        conversations: [{ title: 'Image at Top Test', messages }],
      },
    });
    expect(response.ok()).toBe(true);

    // Navigate to the app
    await page.goto('/');
    await appReady(page);

    // Click on the seeded conversation
    const conversationItem = page.locator('.conversation-item-wrapper').first();
    await expect(conversationItem).toBeVisible({ timeout: 5000 });
    await conversationItem.click();

    // Wait for messages to load
    await page.waitForSelector('.message.user', { timeout: 10000 });

    // Wait for image to load (this is the key part of the test)
    // The image loading above viewport should not prevent final scroll
    const messageImage = page.locator('.message-image');
    await expect(messageImage).toBeVisible({ timeout: 10000 });

    // Verify we end up at the bottom after everything loads. The scroll is
    // scheduled via double-RAF after render, so on a slow CI VM it can land
    // well after a fixed delay — poll the condition instead of sampling once.
    // If the original regression existed (image load above the viewport
    // disabling auto-scroll), the container would settle short of the bottom
    // and this poll would time out.
    const messagesContainer = page.locator('#messages');
    await expect
      .poll(
        () =>
          messagesContainer.evaluate(
            (el) => el.scrollHeight - el.scrollTop - el.clientHeight
          ),
        { timeout: 10000 }
      )
      .toBeLessThan(50);
  });

  test('user can still scroll up to disable auto-scroll with images', async ({ page }) => {
    // Create a conversation with an image and enough content to scroll

    const messages = [
      {
        role: 'user',
        content: 'Here is an image',
        files: [{ name: 'test.png', type: 'image/png', data: pngBase64 }],
      },
      { role: 'assistant', content: 'I see the image.' },
    ];

    for (let i = 0; i < 10; i++) {
      messages.push({ role: 'user', content: `Message ${i + 1}` });
      messages.push({ role: 'assistant', content: `Response ${i + 1} with content.` });
    }

    await page.request.post('/test/seed', {
      data: { conversations: [{ title: 'User Scroll Test', messages }] },
    });

    await page.goto('/');
    await appReady(page);

    const conversationItem = page.locator('.conversation-item-wrapper').first();
    await conversationItem.click();

    await page.waitForSelector('.message.user', { timeout: 10000 });

    // Wait for all images to load completely
    const images = page.locator('.message-image');
    const imageCount = await images.count();
    for (let i = 0; i < imageCount; i++) {
      await images.nth(i).evaluate((img: HTMLImageElement) => {
        return new Promise<void>((resolve) => {
          if (img.complete) {
            resolve();
          } else {
            img.onload = () => resolve();
            img.onerror = () => resolve();
          }
        });
      });
    }

    const messagesContainer = page.locator('#messages');

    // The open-conversation path pins to the bottom once the visible images
    // have loaded (scheduled over several frames + retries), so poll for it
    // rather than sleeping a fixed time a loaded webkit runner can exceed
    const distanceFromBottom = () =>
      messagesContainer.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    await expect.poll(distanceFromBottom, { timeout: 10000 }).toBeLessThan(100);
    // ...then let that pin finish: it is a smooth scroll (up to 600ms) and a
    // scroll-up landing inside it is treated as the app's own scroll
    await scrollSettled(page);

    // Scroll up (this should disable auto-scroll)
    await messagesContainer.evaluate((el) => {
      el.scrollTo({ top: 0, behavior: 'instant' });
    });

    // Wait for scroll event to be processed - webkit needs more time
    await nextFrames(page);

    // Verify we're still at the top (not scrolled back to bottom)
    const scrollTop = await messagesContainer.evaluate((el) => el.scrollTop);
    expect(scrollTop).toBeLessThan(50); // Allow some tolerance

    // If we stayed at top, auto-scroll was correctly disabled
    // (If the bug existed, we would have been scrolled back to bottom)
  });
});

test.describe('Chat - Upload Progress', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');
  });

  test('send button has no upload ring initially', async ({ page }) => {
    const sendBtn = page.locator('#send-btn');

    await expect(sendBtn).toBeAttached();
    await expect(sendBtn).not.toHaveClass(/uploading/);

    // The old upload progress strip must not come back - it caused
    // layout shift in the input area on mobile
    await expect(page.locator('#upload-progress')).not.toBeAttached();
  });

  test('upload ring shows on send button when sending message with files', async ({ page }) => {
    const sendBtn = page.locator('#send-btn');

    // Upload an image
    const fileChooserPromise = page.waitForEvent('filechooser');
    await page.click('#attach-btn');
    const fileChooser = await fileChooserPromise;

    const pngBuffer = Buffer.from(pngBase64, 'base64');
    await fileChooser.setFiles({
      name: 'test-image.png',
      mimeType: 'image/png',
      buffer: pngBuffer,
    });

    // Verify file preview is shown
    const filePreview = page.locator('#file-preview');
    await expect(filePreview).not.toHaveClass(/hidden/, { timeout: 3000 });

    // Add a batch delay to slow down the response so we can observe the progress
    await setBatchDelay(page, 1000);

    // Set up a MutationObserver before clicking send to catch the upload state
    const ringWasShown = page.evaluate(() => {
      return new Promise<boolean>((resolve) => {
        const btn = document.getElementById('send-btn');
        if (!btn) {
          resolve(false);
          return;
        }

        // If already in upload state, we caught it
        if (btn.classList.contains('uploading')) {
          resolve(true);
          return;
        }

        // Watch for the uploading class to be added
        const observer = new MutationObserver(() => {
          if (btn.classList.contains('uploading')) {
            observer.disconnect();
            resolve(true);
          }
        });

        observer.observe(btn, { attributes: true, attributeFilter: ['class'] });

        // Timeout after 5 seconds
        setTimeout(() => {
          observer.disconnect();
          resolve(false);
        }, 5000);
      });
    });

    // Click send to start the upload
    await page.click('#send-btn');

    // Check if the ring was shown during the request
    const wasShown = await ringWasShown;
    expect(wasShown).toBe(true);

    // Wait for the message to complete
    const assistantMessage = page.locator('.message.assistant');
    await expect(assistantMessage).toBeVisible({ timeout: 10000 });

    // Ring should be gone after completion
    await expect(sendBtn).not.toHaveClass(/uploading/);

    // Reset batch delay
    await resetBatchDelay(page);
  });

  test('upload ring is removed after completion', async ({ page }) => {
    const sendBtn = page.locator('#send-btn');

    // Upload an image
    const fileChooserPromise = page.waitForEvent('filechooser');
    await page.click('#attach-btn');
    const fileChooser = await fileChooserPromise;

    const pngBuffer = Buffer.from(pngBase64, 'base64');
    await fileChooser.setFiles({
      name: 'test-image.png',
      mimeType: 'image/png',
      buffer: pngBuffer,
    });

    // Send the message
    await page.click('#send-btn');

    // Wait for the message to complete
    const assistantMessage = page.locator('.message.assistant');
    await expect(assistantMessage).toBeVisible({ timeout: 10000 });

    // Ring should be gone after completion
    await expect(sendBtn).not.toHaveClass(/uploading/);
  });
});

test.describe('Chat - Upload Progress Mobile Layout', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  /**
   * REGRESSION TEST: Upload indicator causing input area layout shift
   *
   * Bug: Upload progress rendered as a strip inserted above the input
   * container, growing/shrinking the input area when it appeared and
   * disappeared - on mobile the whole layout visibly jumped twice per send.
   *
   * Fix: Progress renders as a ring inside the send/stop button, which is
   * always present, so entering/leaving the upload state moves nothing.
   */
  test('upload ring causes no layout shift on mobile', async ({ page }) => {
    await page.goto('/');
    // On mobile the sidebar is off-canvas; the chat input is visible directly
    await page.waitForSelector('#input-container');

    const inputBefore = await page.locator('#input-container').boundingBox();
    const btnBefore = await page.locator('#send-btn').boundingBox();

    // Enter the upload state the same way showUploadProgress() /
    // updateUploadProgress() do
    await page.evaluate(() => {
      const btn = document.getElementById('send-btn');
      btn?.classList.add('uploading');
      btn?.style.setProperty('--progress', '40%');
    });

    const inputDuring = await page.locator('#input-container').boundingBox();
    const btnDuring = await page.locator('#send-btn').boundingBox();

    // The processing state (indeterminate spin at 100%) must not shift either
    await page.evaluate(() => {
      document.getElementById('send-btn')?.classList.add('processing');
    });
    const inputProcessing = await page.locator('#input-container').boundingBox();

    expect(inputBefore).not.toBeNull();
    expect(inputDuring).not.toBeNull();
    expect(inputProcessing).not.toBeNull();
    expect(btnBefore).not.toBeNull();
    expect(btnDuring).not.toBeNull();

    // Nothing in the input area moves when the upload state toggles
    expect(inputDuring).toEqual(inputBefore);
    expect(inputProcessing).toEqual(inputBefore);
    expect(btnDuring).toEqual(btnBefore);

    // No horizontal page overflow
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe('Chat - Narrow Viewport Toolbar', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test('all toolbar buttons stay within the viewport on narrow screens', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#input-container');

    const attachBox = await page.locator('#attach-btn').boundingBox();
    expect(attachBox).not.toBeNull();
    // The right-most toolbar button must be fully visible, not clipped
    expect(attachBox!.x + attachBox!.width).toBeLessThanOrEqual(320);
    expect(attachBox!.x).toBeGreaterThanOrEqual(0);

    // The voice button is hidden when speech recognition is unsupported
    // (e.g. Linux WebKit on CI) — only assert on it when present
    const voiceBox = await page.locator('#voice-btn').boundingBox();
    if (voiceBox !== null) {
      expect(voiceBox.x + voiceBox.width).toBeLessThanOrEqual(320);
    }
  });
});

test.describe('Chat - Video Upload', () => {
  const attachVideo = async (page: import('@playwright/test').Page) => {
    const { readFileSync } = await import('fs');
    const mp4Buffer = readFileSync('../tests/fixtures/tiny.mp4');
    const fileChooserPromise = page.waitForEvent('filechooser');
    await page.click('#attach-btn');
    const fileChooser = await fileChooserPromise;
    await fileChooser.setFiles({
      name: 'clip.mp4',
      mimeType: 'video/mp4',
      buffer: mp4Buffer,
    });
  };

  test('user can attach and send a video', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');
    await disableStreaming(page);

    await attachVideo(page);

    // Pending chip appears with the file name
    await expect(page.locator('#file-preview')).toContainText('clip.mp4');

    await page.fill('#message-input', 'what is in this video?');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // The sent user message renders a playable video (local preview URL)
    const video = page.locator('.message.user .message-video video');
    await expect(video).toBeVisible();

    // The player must actually load its blob source: a CSP without a blob:
    // media-src (or a revoked preview URL) leaves an empty 0:00 player
    await expect
      .poll(() => video.evaluate((el: HTMLVideoElement) => el.readyState))
      .toBeGreaterThanOrEqual(1); // HAVE_METADATA
  });

  test('a historical video plays after tap-to-load', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');
    await disableStreaming(page);

    await attachVideo(page);
    await page.fill('#message-input', 'what is in this video?');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // After a reload the local preview is gone: the video is tap-to-load
    await page.reload();
    const loadButton = page.locator('.message.user .message-video-load');
    await expect(loadButton).toBeVisible();
    await loadButton.click();

    // Fetched blob plays from an object URL (needs a blob: media-src)
    const video = page.locator('.message.user .message-video video');
    await expect(video).toBeVisible();
    await expect
      .poll(() => video.evaluate((el: HTMLVideoElement) => el.readyState))
      .toBeGreaterThanOrEqual(1); // HAVE_METADATA
  });

  test.describe('with route mocking', () => {
    test('oversized video is rejected with a toast', async ({ page }) => {
      // Shrink the server-driven limit below the fixture size via route mock
      await page.route('**/api/config/upload', async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        json.maxVideoFileSize = 10; // bytes — smaller than tiny.mp4
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(json),
        });
      });

      // Wait for the (mocked) config to land in the store before attaching
      const configResponse = page.waitForResponse('**/api/config/upload');
      await page.goto('/');
      await configResponse;
      await appReady(page);
      await page.click('#new-chat-btn');

      await attachVideo(page);

      await expect(page.locator('.toast:has-text("is too big")')).toBeVisible();
      // Nothing was added to the pending preview
      await expect(page.locator('#file-preview')).not.toContainText('clip.mp4');
    });
  });
});

test.describe('Chat - Thinking Gated on Upload', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');
  });

  /**
   * The assistant "thinking" bubble must not appear while the user's
   * attachment is still uploading (the multipart request body is in
   * flight) — nothing is thinking server-side yet. The user message's
   * attachment chips carry the uploading state instead; the assistant
   * bubble appears once the server's first stream event arrives.
   */
  test('thinking indicator waits for server ack when sending files', async ({ page }) => {
    // Hold the streaming request to simulate a slow attachment upload
    let releaseUpload: () => void = () => {};
    const uploadGate = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    await page.route('**/chat/stream', async (route) => {
      await uploadGate;
      await route.continue();
    });

    // Attach an image
    const fileChooserPromise = page.waitForEvent('filechooser');
    await page.click('#attach-btn');
    const fileChooser = await fileChooserPromise;
    await fileChooser.setFiles({
      name: 'test-image.png',
      mimeType: 'image/png',
      buffer: Buffer.from(pngBase64, 'base64'),
    });
    await expect(page.locator('#file-preview')).not.toHaveClass(/hidden/, { timeout: 3000 });

    await page.fill('#message-input', 'look at this');
    await page.click('#send-btn');

    // While the request is held: user bubble shows uploading state,
    // no assistant thinking bubble is visible
    await expect(page.locator('.message.user.uploading')).toBeVisible();
    await expect(page.locator('.message.assistant')).toBeHidden();
    await expect(page.locator('.thinking-indicator')).toBeHidden();

    // Release the "upload" - assistant response streams in normally
    releaseUpload();
    await expect(page.locator('.message.assistant')).toBeVisible({ timeout: 10000 });

    // Uploading state cleared once the server acked
    await expect(page.locator('.message.user.uploading')).toHaveCount(0);
  });

  test('text-only send still shows thinking immediately', async ({ page }) => {
    // Hold the request the same way - WITHOUT files the assistant bubble
    // should appear right away (no upload phase to wait for)
    await page.route('**/chat/stream', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 800));
      await route.continue();
    });

    await page.fill('#message-input', 'just text');
    await page.click('#send-btn');

    await expect(page.locator('.message.assistant.streaming')).toBeVisible({ timeout: 2000 });
    await expect(page.locator('.message.user.uploading')).toHaveCount(0);
  });
});

test.describe('Chat - Client-side Image Compression', () => {
  test('large images are downscaled and re-encoded before upload', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');
    await disableStreaming(page);

    // Generate a large noisy JPEG in the browser (compresses poorly at q1.0,
    // so the 2048px/q0.85 re-encode must shrink it substantially)
    const bigJpegBase64 = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 4000;
      canvas.height = 3000;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#888';
      ctx.fillRect(0, 0, 4000, 3000);
      for (let i = 0; i < 5000; i++) {
        ctx.fillStyle = `hsl(${(i * 37) % 360}, 80%, ${30 + ((i * 13) % 40)}%)`;
        ctx.fillRect(((i * 761) % 4000), ((i * 977) % 3000), 80, 80);
      }
      const payload = canvas.toDataURL('image/jpeg', 1.0).split(',')[1];
      if (payload === undefined) throw new Error('canvas produced no data URL payload');
      return payload;
    });
    const originalChars = bigJpegBase64.length;
    expect(originalChars).toBeGreaterThan(400_000); // sanity: fixture is big

    // Capture the chat request body to inspect what actually gets uploaded
    let uploadedFile: { name: string; type: string; data: string } | null = null;
    await page.route('**/chat/batch', async (route) => {
      const body = route.request().postDataJSON() as {
        files?: { name: string; type: string; data: string }[];
      };
      uploadedFile = body.files?.[0] ?? null;
      await route.continue();
    });

    const fileChooserPromise = page.waitForEvent('filechooser');
    await page.click('#attach-btn');
    const fileChooser = await fileChooserPromise;
    await fileChooser.setFiles({
      name: 'huge-photo.jpeg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from(bigJpegBase64, 'base64'),
    });

    await expect(page.locator('#file-preview')).not.toHaveClass(/hidden/, { timeout: 10000 });

    await page.fill('#message-input', 'What is in this photo?');
    await page.click('#send-btn');
    await expect(page.locator('.message.assistant')).toBeVisible({ timeout: 20000 });

    expect(uploadedFile).not.toBeNull();
    // Renamed to .jpg, still a JPEG, and meaningfully smaller than the original
    expect(uploadedFile!.name).toBe('huge-photo.jpg');
    expect(uploadedFile!.type).toBe('image/jpeg');
    expect(uploadedFile!.data.length).toBeLessThan(originalChars * 0.5);
  });
});

/**
 * REGRESSION TEST: attachments past the box edge were unreachable
 *
 * Bug: the composer strip was one nowrap row with a hidden scrollbar, so the
 * fourth photo was cut off at the box edge with nothing saying more files were
 * there, and a mouse wheel could not reach the rest.
 *
 * Fix: photo chips are a thumbnail and a remove button (the name stays for
 * screen readers), document chips keep their names, and the chips wrap.
 */
for (const [label, viewport, photosPerRow] of [
  ["desktop", { width: 1280, height: 800 }, 8],
  ["mobile", { width: 390, height: 844 }, 4],
] as const) {
  test.describe(`Chat - Many Attachments (${label})`, () => {
    test.use({ viewport });

    test("every attached file stays in view and removable", async ({ page }) => {
      await page.goto("/");
      await appReady(page);

      const png = Buffer.from(pngBase64, "base64");
      const photos = Array.from({ length: 8 }, (_, i) => ({
        name: `WhatsApp Image 2026-12-21 at 09.4${i}.png`,
        mimeType: "image/png",
        buffer: png,
      }));
      const pdf = {
        name: "school-report.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-1.4\n%%EOF\n"),
      };
      await page.setInputFiles("#file-input", [...photos, pdf]);
      await expect(page.locator(".file-preview-item")).toHaveCount(9);
      await expect(page.locator(".file-preview-image img")).toHaveCount(8);

      const strip = await page.locator(".composer-strip").boundingBox();
      expect(strip).not.toBeNull();
      const boxes = await page.locator(".file-preview-item").evaluateAll((els) =>
        els.map((e) => {
          const r = e.getBoundingClientRect();
          return { x: r.x, y: r.y, right: r.right };
        }),
      );
      // No chip runs past the side of the strip
      for (const b of boxes) {
        expect(b.x).toBeGreaterThanOrEqual(strip!.x - 0.5);
        expect(b.right).toBeLessThanOrEqual(strip!.x + strip!.width + 0.5);
      }
      // Photos are compact: a full row of them fits side by side
      const rowYs = boxes.slice(0, photosPerRow).map((b) => b.y);
      expect(new Set(rowYs).size).toBe(1);

      // Photo names are not shown, but each chip still says what it removes
      const nameWidth = await page
        .locator(".file-preview-image .file-preview-name")
        .first()
        .evaluate((e) => e.getBoundingClientRect().width);
      expect(nameWidth).toBeLessThanOrEqual(1);
      await expect(
        page.getByRole("button", { name: "Remove WhatsApp Image 2026-12-21 at 09.47.png" }),
      ).toBeAttached();
      // The document keeps its visible name
      await expect(page.locator(".file-preview-doc .file-preview-name")).toBeVisible();
    });
  });
}
