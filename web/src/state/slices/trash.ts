import type { Conversation, ConversationsPagination } from '../../types/api';
import type { AppSlice } from '../store';
import {
  appendSortedByUpdatedAt,
  emptyConversationsPagination,
  insertSortedByUpdatedAt,
  toConversationsPaginationState,
  type ConversationsPaginationState,
} from './conversationOrder';

export interface TrashData {
  trashedConversations: Conversation[];
  trashPagination: ConversationsPaginationState;
  isTrashView: boolean;
  /** The list could not be loaded: an empty one would be a lie */
  trashLoadFailed: boolean;
  /** Empty trash request in flight (a big trash takes a while) */
  isEmptyingTrash: boolean;
}

export interface TrashSlice extends TrashData {
  setTrashedConversations: (conversations: Conversation[], pagination: ConversationsPagination) => void;
  appendTrashedConversations: (conversations: Conversation[], pagination: ConversationsPagination) => void;
  removeTrashedConversation: (id: string) => void;
  addTrashedConversation: (conversation: Conversation) => void;
  clearTrash: () => void;
  setIsTrashView: (active: boolean) => void;
  setTrashLoadFailed: (failed: boolean) => void;
  setLoadingMoreTrash: (loading: boolean) => void;
  setEmptyingTrash: (busy: boolean) => void;
}

/** Initial trash state; also what logout resets to. */
export function initialTrashData(): TrashData {
  return {
    trashedConversations: [],
    trashPagination: emptyConversationsPagination(),
    isTrashView: false,
    trashLoadFailed: false,
    isEmptyingTrash: false,
  };
}

export const createTrashSlice: AppSlice<TrashSlice> = (set) => ({
  ...initialTrashData(),

  setTrashedConversations: (conversations, pagination) =>
    set({
      trashedConversations: conversations,
      trashLoadFailed: false,
      trashPagination: toConversationsPaginationState(pagination),
    }),
  appendTrashedConversations: (newConversations, pagination) =>
    set((state) => {
      const existingIds = new Set(state.trashedConversations.map((c) => c.id));
      const filtered = newConversations.filter((c) => !existingIds.has(c.id));
      return {
        trashedConversations: filtered.reduce(appendSortedByUpdatedAt, state.trashedConversations),
        trashPagination: toConversationsPaginationState(pagination),
      };
    }),
  removeTrashedConversation: (id) =>
    set((state) => ({
      trashedConversations: state.trashedConversations.filter((c) => c.id !== id),
      trashPagination: {
        ...state.trashPagination,
        totalCount: Math.max(0, state.trashPagination.totalCount - 1),
      },
    })),
  addTrashedConversation: (conversation) =>
    set((state) => ({
      trashedConversations: insertSortedByUpdatedAt(state.trashedConversations, conversation),
      trashPagination: {
        ...state.trashPagination,
        totalCount: state.trashPagination.totalCount + 1,
      },
    })),
  clearTrash: () => set({ trashedConversations: [], trashPagination: emptyConversationsPagination() }),
  setIsTrashView: (isTrashView) => set({ isTrashView }),
  setTrashLoadFailed: (trashLoadFailed) => set({ trashLoadFailed }),
  setEmptyingTrash: (isEmptyingTrash) => set({ isEmptyingTrash }),
  setLoadingMoreTrash: (loading) =>
    set((state) => ({
      trashPagination: {
        ...state.trashPagination,
        isLoadingMore: loading,
      },
    })),
});
