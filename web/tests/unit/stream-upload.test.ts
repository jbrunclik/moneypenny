/**
 * Streaming sends with files: the upload may take as long as it keeps moving.
 */
import { ReadableStream } from 'node:stream/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chat } from '@/api/chat';
import type { FileUpload, StreamEvent } from '@/types/api';

const FILES: FileUpload[] = [{ name: 'a.pdf', type: 'application/pdf', data: 'QUJD' }];

/** An XMLHttpRequest whose upload and response the test drives. */
class FakeXhr {
  static last: FakeXhr;
  static HEADERS_RECEIVED = 2;
  readyState = 0;
  status = 0;
  responseText = '';
  upload: { onprogress: (() => void) | null; onload: (() => void) | null } = { onprogress: null, onload: null };
  onreadystatechange: (() => void) | null = null;
  onprogress: (() => void) | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  open = vi.fn();
  setRequestHeader = vi.fn();
  send = vi.fn();
  abort = vi.fn();

  constructor() {
    FakeXhr.last = this;
  }

  respond(status: number): void {
    this.status = status;
    this.readyState = FakeXhr.HEADERS_RECEIVED;
    this.onreadystatechange?.();
  }

  receive(text: string): void {
    this.responseText += text;
    this.onprogress?.();
  }
}

describe('stream() with files', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    vi.stubGlobal('ReadableStream', ReadableStream); // jsdom has none
    // The old path: a fetch that answers only when aborted
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
            );
          })
      )
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function start(controller = new AbortController()): AsyncGenerator<StreamEvent> {
    return chat.stream('conv-1', 'hi', FILES, undefined, controller);
  }

  it('lets a slow upload that keeps moving run past the connect timeout', async () => {
    const events = start();
    const first = events.next();
    first.catch(() => {});
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(20_000);
      FakeXhr.last?.upload.onprogress?.();
    }
    const xhr = FakeXhr.last;
    xhr.upload.onload?.();
    await vi.advanceTimersByTimeAsync(20_000);
    xhr.respond(200);
    xhr.receive('data: {"type":"token","text":"Př"}\n\nda');
    await expect(first).resolves.toMatchObject({ value: { type: 'token', text: 'Př' } });

    xhr.receive('ta: {"type":"token","text":"b"}\n\n');
    xhr.onload?.();
    await expect(events.next()).resolves.toMatchObject({ value: { type: 'token', text: 'b' } });
    await expect(events.next()).resolves.toMatchObject({ done: true });
  });

  it('times out an upload that stops moving', async () => {
    const assertion = expect(start().next()).rejects.toMatchObject({
      isTimeout: true,
      message: 'The upload stopped moving.',
    });
    await vi.advanceTimersByTimeAsync(20_000);
    FakeXhr.last.upload.onprogress?.();
    await vi.advanceTimersByTimeAsync(31_000);
    await assertion;
    expect(FakeXhr.last.abort).toHaveBeenCalled();
  });

  it('times out when the server does not answer after the upload', async () => {
    const assertion = expect(start().next()).rejects.toMatchObject({
      isTimeout: true,
      message: 'Request timed out before streaming started.',
    });
    await vi.advanceTimersByTimeAsync(0);
    FakeXhr.last.upload.onload?.();
    await vi.advanceTimersByTimeAsync(31_000);
    await assertion;
  });

  it('a Stop during the upload aborts it as the user, not as a timeout', async () => {
    const controller = new AbortController();
    const assertion = expect(start(controller).next()).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await assertion;
    expect(FakeXhr.last.abort).toHaveBeenCalled();
  });

  it('a Stop while the reply streams ends the reader with an AbortError', async () => {
    const controller = new AbortController();
    const events = start(controller);
    const first = events.next();
    await vi.advanceTimersByTimeAsync(0);
    FakeXhr.last.respond(200);
    FakeXhr.last.receive('data: {"type":"token","text":"a"}\n\n');
    await first;
    const assertion = expect(events.next()).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await assertion;
  });

  it('a lost connection is a network error', async () => {
    const assertion = expect(start().next()).rejects.toMatchObject({ isNetworkError: true });
    await vi.advanceTimersByTimeAsync(0);
    FakeXhr.last.onerror?.();
    await assertion;
  });

  it('keeps the status and message of a rejected send', async () => {
    const assertion = expect(start().next()).rejects.toMatchObject({ status: 409, message: 'Already sent' });
    await vi.advanceTimersByTimeAsync(0);
    FakeXhr.last.respond(409);
    FakeXhr.last.receive('{"error":{"message":"Already sent"}}');
    FakeXhr.last.onload?.();
    await assertion;
  });
});
