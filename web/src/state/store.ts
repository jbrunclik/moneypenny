import { create, type StateCreator } from 'zustand';
import { createJSONStorage, persist, subscribeWithSelector, type PersistStorage, type StorageValue } from 'zustand/middleware';
import { shallow } from 'zustand/shallow';
import { STORAGE_KEY_APP_STATE } from '../config';
import { createAgentsSlice, type AgentsSlice } from './slices/agents';
import { createArchiveSlice, type ArchiveSlice } from './slices/archive';
import { createTrashSlice, type TrashSlice } from './slices/trash';
import { createSelectionSlice, type SelectionSlice } from './slices/selection';
import { createAuthSlice, type AuthSlice } from './slices/auth';
import { createConversationsSlice, type ConversationsSlice } from './slices/conversations';
import { createLanguageSlice, type LanguageSlice } from './slices/language';
import { createMessagesSlice, type MessagesSlice } from './slices/messages';
import { createPlannerSlice, type PlannerSlice } from './slices/planner';
import { createProjectsSlice, type ProjectsSlice } from './slices/projects';
import { createSearchSlice, type SearchSlice } from './slices/search';
import { createSettingsSlice, type SettingsSlice } from './slices/settings';
import { createSportsSlice, type SportsSlice } from './slices/sports';
import { createUiSlice, type UiSlice } from './slices/ui';

/**
 * The whole app state: one Zustand store composed from per-domain slices
 * (see ./slices). Every slice sees the full AppState through set/get, so
 * cross-domain actions (logout, setActiveView) stay single atomic updates.
 */
export type AppState = AuthSlice &
  ConversationsSlice &
  MessagesSlice &
  UiSlice &
  SearchSlice &
  PlannerSlice &
  AgentsSlice &
  ArchiveSlice &
  TrashSlice &
  SelectionSlice &
  ProjectsSlice &
  SportsSlice &
  LanguageSlice &
  SettingsSlice;

/** A slice creator contributing `T` to AppState under this store's middleware. */
export type AppSlice<T> = StateCreator<
  AppState,
  [['zustand/subscribeWithSelector', never], ['zustand/persist', unknown]],
  [],
  T
>;

type PersistedState = Pick<AppState, 'token' | 'streamingEnabled' | 'conversationDrafts'>;

/**
 * localStorage, written only when a persisted value changed: `persist` saves
 * after every store update, so each streamed token wrote the token and all
 * drafts again. Only this tab's changes go in: the rest stays as another tab
 * saved it meanwhile.
 */
function changesOnlyStorage(): PersistStorage<PersistedState> | undefined {
  const storage = createJSONStorage<PersistedState>(() => localStorage);
  if (!storage) return undefined;
  // localStorage answers at once; the type also allows async storages
  const read = (name: string) => storage.getItem(name) as StorageValue<PersistedState> | null;
  let saved: PersistedState | null = null;
  return {
    ...storage,
    getItem: (name) => {
      const value = read(name);
      saved = value?.state ?? null;
      return value;
    },
    setItem: (name, value) => {
      if (saved && shallow(saved, value.state)) return;
      const stored = read(name)?.state;
      const state = saved && stored ? withChanges(stored, saved, value.state) : value.state;
      storage.setItem(name, { ...value, state });
      // After the write: one that failed (storage full) is tried again
      saved = value.state;
    },
  };
}

/** What is stored, with what changed in this tab between `before` and `now`. */
function withChanges(stored: PersistedState, before: PersistedState, now: PersistedState): PersistedState {
  const conversationDrafts = { ...stored.conversationDrafts };
  for (const id of Object.keys({ ...before.conversationDrafts, ...now.conversationDrafts })) {
    const draft = now.conversationDrafts[id];
    if (draft === before.conversationDrafts?.[id]) continue;
    if (draft === undefined) delete conversationDrafts[id];
    else conversationDrafts[id] = draft;
  }
  return {
    token: now.token === before.token ? stored.token : now.token,
    streamingEnabled: now.streamingEnabled === before.streamingEnabled ? stored.streamingEnabled : now.streamingEnabled,
    conversationDrafts,
  };
}

export const useStore = create<AppState>()(
  subscribeWithSelector(
    persist(
      (...a) => ({
        ...createAuthSlice(...a),
        ...createConversationsSlice(...a),
        ...createMessagesSlice(...a),
        ...createUiSlice(...a),
        ...createSearchSlice(...a),
        ...createPlannerSlice(...a),
        ...createAgentsSlice(...a),
        ...createArchiveSlice(...a),
        ...createTrashSlice(...a),
        ...createSelectionSlice(...a),
        ...createProjectsSlice(...a),
        ...createSportsSlice(...a),
        ...createLanguageSlice(...a),
        ...createSettingsSlice(...a),
      }),
      {
        name: STORAGE_KEY_APP_STATE,
        storage: changesOnlyStorage(),
        partialize: (state): PersistedState => ({
          token: state.token,
          streamingEnabled: state.streamingEnabled,
          // Persist composer drafts so they survive reloads
          conversationDrafts: state.conversationDrafts,
        }),
      }
    )
  )
);
