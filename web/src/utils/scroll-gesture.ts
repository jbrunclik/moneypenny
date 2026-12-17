/**
 * The user scrolling a list themselves: a wheel or a finger moving mostly up
 * or down. A wide table or code block scrolled sideways inside the list is
 * reading, not leaving - it must not pause following or stop a glide.
 */

/** Call `handler` for each up-or-down wheel or touch move; returns the cleanup. */
export function onVerticalScrollInput(container: HTMLElement, handler: () => void): () => void {
  const controller = new AbortController();
  const options = { passive: true, signal: controller.signal };
  let start: { x: number; y: number } | null = null;

  container.addEventListener(
    'touchstart',
    (event) => {
      const touch = event.touches?.[0];
      start = touch ? { x: touch.clientX, y: touch.clientY } : null;
    },
    options
  );
  container.addEventListener(
    'touchmove',
    (event) => {
      const touch = event.touches?.[0];
      if (touch && start && Math.abs(touch.clientX - start.x) > Math.abs(touch.clientY - start.y)) return;
      handler();
    },
    options
  );
  container.addEventListener(
    'wheel',
    (event) => {
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      handler();
    },
    options
  );
  return () => controller.abort();
}
