/**
 * Trace lookups shared by the live indicator (components/ThinkingIndicator.ts)
 * and the per-stream state (core/thinking-state.ts).
 */
import type { ThinkingTraceItem } from '../types/api';

/**
 * The running row of `tool` a tool_detail belongs to: the first one still
 * without a detail, else the first one running. Streamed calls (OpenAI) start
 * without detail and get it in call order, so parallel calls of one tool
 * each keep their own (Dec 2026).
 */
export function toolRowForDetail(trace: ThinkingTraceItem[], tool: string | undefined): ThinkingTraceItem | undefined {
  const running = trace.filter((item) => item.type === 'tool' && item.label === tool && !item.completed);
  return running.find((item) => !item.detail) ?? running[0];
}
