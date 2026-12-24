import { create, type StateCreator } from 'zustand';
import { createJSONStorage, persist, subscribeWithSelector, type PersistStorage } from 'zustand/middleware';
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
 * drafts again - over whatever another tab had saved meanwhile.
 */
function changesOnlyStorage(): PersistStorage<PersistedState> | undefined {
  const storage = createJSONStorage<PersistedState>(() => localStorage);
  if (!storage) return undefined;
  let saved: PersistedState | null = null;
  return {
    ...storage,
    setItem: (name, value) => {
      if (saved && shallow(saved, value.state)) return;
      saved = value.state;
      return storage.setItem(name, value);
    },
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
