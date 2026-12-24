/**
 * Rule F13: every screen that shows a loaded chat opens it through
 * completeChatOpen (core/conversation-switch.ts).
 *
 * Program chats and the planner once had open paths of their own, and each
 * missed something opening a chat does: the draft, a reply still being
 * written, failed sends, older pages (seven fixes on Dec 21 2026). A core
 * module that draws messages with renderMessages(<messages>) must call it
 * too; one that only redraws the chat already open is listed with its reason.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const CORE = join(__dirname, '../../src/core');

/** Modules that redraw the chat already open, so there is nothing to open. */
const REDRAWS: Record<string, string> = {
  'reply-wait.ts': 'adds the awaited reply to the open chat',
  'search.ts': 'loads another part of the open chat around a search hit',
};

/** Whether the module draws a chat's messages (not an empty list) and whether it completes the open. */
function openPath(source: string): { draws: boolean; completes: boolean } {
  const found = { draws: false, completes: false };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const [first] = node.arguments;
      const clears = first !== undefined && ts.isArrayLiteralExpression(first) && first.elements.length === 0;
      if (node.expression.text === 'renderMessages' && !clears) found.draws = true;
      if (node.expression.text === 'completeChatOpen') found.completes = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('module.ts', source, ts.ScriptTarget.Latest));
  return found;
}

const modules = readdirSync(CORE, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts'))
  .map((name) => ({ name, ...openPath(readFileSync(join(CORE, name), 'utf8')) }));

describe('opening a chat (F13)', () => {
  it('every module that draws a chat completes its opening', () => {
    const missing = modules.filter((m) => m.draws && !m.completes && !(m.name in REDRAWS)).map((m) => m.name);
    expect(missing).toEqual([]);
  });

  it('the listed redraws still draw, and still open nothing', () => {
    const stale = Object.keys(REDRAWS).filter((name) => !modules.some((m) => m.name === name && m.draws && !m.completes));
    expect(stale).toEqual([]);
  });

  it('the scan sees a path that forgets it', () => {
    expect(openPath('renderMessages(chat.messages); restoreDraft(chat.id);')).toEqual({ draws: true, completes: false });
    expect(openPath('renderMessages(messages, { welcome: false }); completeChatOpen(chat);')).toEqual({ draws: true, completes: true });
    expect(openPath('renderMessages([]);')).toEqual({ draws: false, completes: false });
  });
});
