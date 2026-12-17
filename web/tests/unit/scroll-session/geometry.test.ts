import { describe, expect, it } from 'vitest';
import { latestTop, reserveFor, turnExtra, turnTop } from '@/components/scroll-session/geometry';

// A phone: 800 high, the bar covers 80 and the composer 120, so 600 are readable
const band = { height: 800, top: 80, bottom: 120 };

describe('scroll geometry', () => {
  it('puts the end of the chat above the composer, and a short chat nowhere else', () => {
    expect(latestTop(3000, band)).toBe(2320);
    expect(latestTop(500, band)).toBe(0);
  });

  it('puts a turn under the bar', () => {
    expect(turnTop(2000, 2100, band)).toBe(1920);
  });

  it('keeps a message that fits whole, even with little room left for the reply', () => {
    expect(turnExtra(2000, 2600, band)).toBe(0);
  });

  it('shows the end of a message taller than the screen, with 160px of the reply', () => {
    expect(turnExtra(2000, 2601, band)).toBe(161);
    expect(turnTop(2000, 3000, band)).toBe(2480);
    // the reply's top ends 160px above the composer
    expect(3000 - 2480).toBe(band.height - band.bottom - 160);
  });

  it('reserves exactly the room a short reply leaves', () => {
    const y = turnTop(2000, 2100, band);
    const reserve = reserveFor(y, 2200, band);
    expect(2200 + band.bottom + reserve - band.height).toBe(y);
    expect(reserveFor(y, 9000, band)).toBe(0);
  });
});
