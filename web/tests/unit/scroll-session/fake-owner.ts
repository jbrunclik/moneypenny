/** A list owner that only records what it is told (the real one: components/scroll-session). */
import { vi } from 'vitest';
import type { ScrollOwner } from '@/utils/scroll-owner';

export function fakeScrollOwner(overrides: Partial<ScrollOwner> = {}): ScrollOwner {
  return {
    follow: vi.fn(),
    goTo: vi.fn(),
    startTurn: vi.fn(),
    reset: vi.fn(),
    reconcile: vi.fn(),
    shiftBy: vi.fn(),
    takeOver: vi.fn(),
    cancelGlide: vi.fn(),
    isGliding: () => false,
    isFollowing: () => false,
    hasTurn: () => false,
    turnDrift: () => null,
    turnExtra: () => null,
    ...overrides,
  };
}
