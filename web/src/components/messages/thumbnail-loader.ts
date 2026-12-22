/**
 * Thumbnail lazy loading: an IntersectionObserver hands images that scroll
 * into view to a concurrency-limited fetch queue, which sets a blob URL and
 * marks the image loaded or errored.
 */
import { files } from '../../api/files';
import { createLogger } from '../../utils/logger';
import { trackBlobUrl, untrackBlobUrl } from '../../utils/thumbnail-blob-urls';
import {
    THUMBNAIL_MAX_CONCURRENT_FETCHES,
    INTERSECTION_OBSERVER_ROOT_MARGIN,
    INTERSECTION_OBSERVER_THRESHOLD,
} from '../../config';

const log = createLogger('thumbnail-loader');
const loadingQueue: Array<() => Promise<void>> = [];
// UI-local (F2): the fetch queue's concurrency and deferral
let activeFetches = 0;

// While a list is drawn, its images are not observed until it stands where it
// should: the ones passed on the way are not fetched
let deferImageObservation = false;

/** Hold back observing new images (renderMessages observes them itself afterwards). */
export function setDeferImageObservation(defer: boolean): void {
    deferImageObservation = defer;
}
/**
 * Process the loading queue with concurrency limit
 */
function processQueue(): void {
    while (activeFetches < THUMBNAIL_MAX_CONCURRENT_FETCHES && loadingQueue.length > 0) {
        const task = loadingQueue.shift();
        if (task) {
            activeFetches++;
            void task().finally(() => {
                activeFetches--;
                processQueue();
            });
        }
    }
}

/**
 * Queue a thumbnail load with concurrency limiting
 */
function queueLoad(loadFn: () => Promise<void>): void {
    loadingQueue.push(loadFn);
    processQueue();
}

/**
 * Create an Intersection Observer for lazy loading images
 */
export function createThumbnailObserver(): IntersectionObserver {
    return new IntersectionObserver(
        (entries) => {
            entries.forEach((entry) => {
                if (entry.isIntersecting) {
                    loadVisibleThumbnail(entry.target as HTMLImageElement);
                }
            });
        },
        {
            rootMargin: INTERSECTION_OBSERVER_ROOT_MARGIN,
            threshold: INTERSECTION_OBSERVER_THRESHOLD,
        }
    );
}

/** An observed image scrolled into view: queue its fetch and stop observing it. */
function loadVisibleThumbnail(img: HTMLImageElement): void {
    const messageId = img.dataset.messageId;
    const fileIndex = img.dataset.fileIndex;

    if (messageId && fileIndex) {
        queueLoad(() => loadThumbnail(img, messageId, fileIndex));
    }

    // Stop observing this image
    thumbnailObserver?.unobserve(img);
}

/** Fetch a thumbnail into `img` and mark it loaded - or errored. */
async function loadThumbnail(img: HTMLImageElement, messageId: string, fileIndex: string): Promise<void> {
    try {
        const blob = await files.fetchThumbnail(
            messageId,
            parseInt(fileIndex, 10)
        );
        const url = URL.createObjectURL(blob);
        img.src = url;

        // Track blob URL for cleanup on conversation switch
        trackBlobUrl(messageId, url);

        // Wait for the image to actually load and render
        await imageRendered(img);

        // Remove loading state from wrapper (if exists) or image
        const wrapper = img.closest('.message-image-wrapper');
        if (wrapper) {
            wrapper.classList.remove('loading');
        }
        img.classList.remove('loading');
        img.classList.add('loaded');

        revokeWhenRemoved(img, messageId, url);
    } catch (error) {
        log.error('Failed to load thumbnail', { error });
        // Remove loading state from wrapper (if exists) or image
        const wrapper = img.closest('.message-image-wrapper');
        if (wrapper) {
            wrapper.classList.remove('loading');
            wrapper.classList.add('error');
        }
        img.classList.remove('loading');
        img.classList.add('error');
    }
}

/** Resolves once `img` has loaded (or failed to). */
function imageRendered(img: HTMLImageElement): Promise<void> {
    return new Promise<void>((resolve) => {
        if (img.complete && img.naturalHeight !== 0) {
            // Image already loaded
            resolve();
        } else {
            img.addEventListener('load', () => resolve(), { once: true });
            img.addEventListener('error', () => resolve(), { once: true });
        }
    });
}

/** Revoke the thumbnail's blob URL once `img` is removed from the DOM. */
function revokeWhenRemoved(img: HTMLImageElement, messageId: string, url: string): void {
    // Clean up blob URL when image is removed from DOM
    const cleanup = () => {
        untrackBlobUrl(messageId, url);
        URL.revokeObjectURL(url);
    };

    // Use MutationObserver to detect removal
    const parent = img.parentElement;
    if (parent) {
        const mutationObserver = new MutationObserver((mutations) => {
            if (removesNode(mutations, img)) {
                cleanup();
                mutationObserver.disconnect();
            }
        });
        mutationObserver.observe(parent, { childList: true, subtree: true });
    }
}

/** Whether these mutations removed `img` (itself or an ancestor). */
function removesNode(mutations: MutationRecord[], img: HTMLImageElement): boolean {
    for (const mutation of mutations) {
        for (let i = 0; i < mutation.removedNodes.length; i++) {
            const node = mutation.removedNodes[i];
            if (node === img || (node as Element).contains?.(img)) {
                return true;
            }
        }
    }
    return false;
}

let thumbnailObserver: IntersectionObserver | null = null;

/**
 * Get or create the thumbnail observer
 */
export function getThumbnailObserver(): IntersectionObserver {
    if (!thumbnailObserver) {
        thumbnailObserver = createThumbnailObserver();
    }
    return thumbnailObserver;
}

/**
 * Observe an image element for lazy loading
 */
export function observeThumbnail(img: HTMLImageElement): void {
    // If observation is deferred, don't observe yet
    // It will be observed later after counting in renderMessages()
    if (deferImageObservation) {
        return;
    }
    getThumbnailObserver().observe(img);
}
