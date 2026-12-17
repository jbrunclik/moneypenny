import { beforeEach, describe, expect, it, vi } from 'vitest';
import { onVerticalScrollInput } from '@/utils/scroll-gesture';

describe('onVerticalScrollInput', () => {
  let list: HTMLElement;
  const handler = vi.fn();
  const touch = (type: string, x: number, y: number): void => {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, 'touches', { value: [{ clientX: x, clientY: y }] });
    list.dispatchEvent(event);
  };

  beforeEach(() => {
    handler.mockClear();
    list = document.createElement('div');
  });

  it('hears a wheel up or down, not sideways', () => {
    onVerticalScrollInput(list, handler);
    list.dispatchEvent(new WheelEvent('wheel', { deltaX: 40, deltaY: 3 }));
    expect(handler).not.toHaveBeenCalled();
    list.dispatchEvent(new WheelEvent('wheel', { deltaX: 3, deltaY: -40 }));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('hears a finger moving up or down, not across a wide table', () => {
    onVerticalScrollInput(list, handler);
    touch('touchstart', 100, 100);
    touch('touchmove', 60, 96);
    expect(handler).not.toHaveBeenCalled();
    touch('touchstart', 100, 100);
    touch('touchmove', 96, 60);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('stops after the cleanup', () => {
    onVerticalScrollInput(list, handler)();
    list.dispatchEvent(new WheelEvent('wheel', { deltaY: 40 }));
    expect(handler).not.toHaveBeenCalled();
  });
});
