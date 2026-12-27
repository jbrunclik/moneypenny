/**
 * POST with an upload timer that knows the upload is moving, answered with a
 * streamed Response.
 *
 * fetch reports no upload progress, so its connect timer also counted the time
 * the files took to upload: a slow connection failed every send at 30 s. XHR
 * reports it; its growing response text is handed on as a body stream, so the
 * SSE reader works the same for both.
 */
import { API_CHAT_CONNECT_TIMEOUT_MS, API_UPLOAD_STALL_TIMEOUT_MS } from '../config';
import { ApiError } from './http';

/** What fetch rejects with, so callers classify both transports the same way. */
function abortError(): DOMException {
  return new DOMException('The upload was aborted.', 'AbortError');
}

function timeoutError(message: string): ApiError {
  return new ApiError(message, 0, { code: 'TIMEOUT', retryable: true, isTimeout: true });
}

/** The XHR's response text as a byte stream; `fail` ends it with an error. */
function responseBody(xhr: XMLHttpRequest): {
  stream: ReadableStream<Uint8Array>;
  flush: () => void;
  close: () => void;
  fail: (error: unknown) => void;
} {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let ended = false;
  let read = 0;
  const stream = new ReadableStream<Uint8Array>({
    start: (c) => {
      controller = c;
    },
    cancel: () => {
      ended = true;
      xhr.abort();
    },
  });
  const flush = (): void => {
    if (ended || xhr.responseText.length <= read) return;
    controller.enqueue(encoder.encode(xhr.responseText.slice(read)));
    read = xhr.responseText.length;
  };
  return {
    stream,
    flush,
    close: () => {
      flush();
      if (!ended) controller.close();
      ended = true;
    },
    fail: (error) => {
      if (!ended) controller.error(error);
      ended = true;
    },
  };
}

/**
 * Resolves with the response once its headers arrive. Times out when the
 * upload makes no progress for API_UPLOAD_STALL_TIMEOUT_MS, or when the server
 * doesn't answer within API_CHAT_CONNECT_TIMEOUT_MS of the finished upload.
 */
export function uploadForStream(
  url: string,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
  onUploaded?: () => void
): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const xhr = new XMLHttpRequest();
    const responseStream = responseBody(xhr);
    let timer: ReturnType<typeof setTimeout> | undefined;

    // Before the headers this rejects the request, after them it ends the body
    const fail = (error: unknown): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(error);
      responseStream.fail(error);
    };
    const onAbort = (): void => {
      fail(abortError());
      xhr.abort();
    };
    const failAfter = (ms: number, message: string): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        fail(timeoutError(message));
        xhr.abort();
      }, ms);
    };
    const awaitProgress = (): void => failAfter(API_UPLOAD_STALL_TIMEOUT_MS, 'The upload stopped moving.');

    xhr.open('POST', url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = awaitProgress;
    xhr.upload.onload = () => {
      onUploaded?.();
      failAfter(API_CHAT_CONNECT_TIMEOUT_MS, 'Request timed out before streaming started.');
    };
    xhr.onreadystatechange = () => {
      if (xhr.readyState !== XMLHttpRequest.HEADERS_RECEIVED) return;
      clearTimeout(timer);
      // An early rejection can come mid-upload: its progress must not re-arm the timer
      xhr.upload.onprogress = null;
      xhr.upload.onload = null;
      resolve(new Response(responseStream.stream, { status: xhr.status }));
    };
    xhr.onprogress = responseStream.flush;
    xhr.onload = () => {
      signal.removeEventListener('abort', onAbort);
      responseStream.close();
    };
    // fetch's shape for a lost connection
    xhr.onerror = () => fail(new TypeError('Load failed'));
    signal.addEventListener('abort', onAbort);

    awaitProgress();
    xhr.send(body);
  });
}
