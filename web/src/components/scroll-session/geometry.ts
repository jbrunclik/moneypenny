/**
 * Where the list should stand, as arithmetic on measured heights. Everything
 * is in the list's own scroll coordinates; nothing here reads the page.
 */
import { TURN_REPLY_MIN_VISIBLE_PX } from '../../config';

/** The visible list: its height, and what the top bar and the composer cover. */
export interface Band {
  height: number;
  top: number;
  bottom: number;
}

/** The position that puts the end of the content just above the composer. */
export function latestTop(contentEnd: number, band: Band): number {
  return Math.max(0, contentEnd + band.bottom - band.height);
}

/**
 * How far below the turn's top its view starts: 0, or more when the message
 * is taller than the band, so that the start of the reply stays in view.
 */
export function turnExtra(turnTop: number, replyTop: number, band: Band): number {
  const visible = band.height - band.top - band.bottom;
  const message = replyTop - turnTop;
  if (message <= visible) return 0;
  return message + Math.min(TURN_REPLY_MIN_VISIBLE_PX, Math.max(0, visible)) - visible;
}

/** The position that puts the turn right under the top bar. */
export function turnTop(turnStart: number, replyTop: number, band: Band): number {
  return Math.max(0, turnStart + turnExtra(turnStart, replyTop, band) - band.top);
}

/** The empty room needed below the content for `target` to be reachable. */
export function reserveFor(target: number, contentEnd: number, band: Band): number {
  return Math.max(0, Math.ceil(target + band.height - contentEnd - band.bottom));
}
