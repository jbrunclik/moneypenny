/**
 * Sharing a project: who has access (the owner first), each family member
 * with Add or Remove. The sheet stays open and a row flips in place once its
 * change went through.
 */
import type { Person } from '../types/api';
import { createUserAvatarElement } from '../utils/avatar';
import { createElement } from '../utils/dom';
import { openDialog } from './Dialog';

export interface ShareSheetOptions {
  projectName: string;
  owner: { name: string; picture?: string | null | undefined };
  /** The family members the project can be shared with (everyone but the owner) */
  people: Person[];
  memberIds: Set<string>;
  /** Resolve true once the change went through (false: declined or failed, row unchanged) */
  onAdd: (person: Person) => Promise<boolean>;
  onRemove: (person: Person) => Promise<boolean>;
}

function personRow(name: string, picture: string | null | undefined, status: string | null, action?: HTMLElement): HTMLElement {
  return createElement('li', { class: 'page-row share-sheet-row' }, [
    createUserAvatarElement(picture ?? undefined, name, 'share-sheet-avatar'),
    createElement('div', { class: 'share-sheet-text' }, [
      createElement('span', { class: 'share-sheet-name' }, [name]),
      status ? createElement('span', { class: 'share-sheet-status' }, [status]) : null,
    ]),
    action ?? null,
  ]);
}

function memberRow(person: Person, options: ShareSheetOptions): HTMLElement {
  const isMember = options.memberIds.has(person.id);
  const button = createElement(
    'button',
    { type: 'button', class: `btn btn-sm share-sheet-action ${isMember ? 'btn-secondary' : 'btn-primary'}` },
    [isMember ? 'Remove' : 'Add']
  );
  const row = personRow(person.name, person.picture, isMember ? 'Has access' : null, button);
  button.addEventListener('click', () => {
    button.disabled = true;
    const change = isMember ? options.onRemove(person) : options.onAdd(person);
    void change
      .catch(() => false)
      .then((done) => {
        if (!done) {
          button.disabled = false;
          return;
        }
        if (isMember) options.memberIds.delete(person.id);
        else options.memberIds.add(person.id);
        row.replaceWith(memberRow(person, options));
      });
  });
  return row;
}

export function openShareSheet(options: ShareSheetOptions): void {
  openDialog({
    id: 'share-sheet',
    title: `Share ${options.projectName}`,
    body: [
      createElement('p', { class: 'share-sheet-hint' }, [
        'The people you add share its instructions, memories and documents, and get a notification. Everyone’s chats stay their own.',
      ]),
      createElement('ul', { class: 'page-list' }, [
        personRow(`${options.owner.name} (you)`, options.owner.picture, 'Owner'),
        ...options.people.map((person) => memberRow(person, options)),
      ]),
    ],
  });
}
