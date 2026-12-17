import type { SearchResult } from '../../types/api';
import type { AppSlice } from '../store';

export interface SearchData {
  searchQuery: string;
  searchResults: SearchResult[];
  searchTotal: number;
  isSearching: boolean;
  /** The last search could not be answered */
  searchFailed: boolean;
  isSearchActive: boolean; // True when search UI is shown (even with empty query)
  viewedSearchResultId: number | null; // Index of currently viewed search result (unique per result list)
}

export interface SearchSlice extends SearchData {
  setSearchQuery: (query: string) => void;
  setSearchResults: (results: SearchResult[], total: number) => void;
  /** Deleted chats leave the results with everything found in them */
  removeSearchResults: (conversationIds: readonly string[]) => void;
  setIsSearching: (searching: boolean) => void;
  setSearchFailed: (failed: boolean) => void;
  activateSearch: () => void;
  deactivateSearch: () => void;
  clearSearch: () => void;
  setViewedSearchResult: (resultIndex: number | null) => void;
}

/** Initial search state; also what logout resets to. */
export function initialSearchData(): SearchData {
  return {
    searchQuery: '',
    searchResults: [],
    searchTotal: 0,
    isSearching: false,
    searchFailed: false,
    isSearchActive: false,
    viewedSearchResultId: null,
  };
}

export const createSearchSlice: AppSlice<SearchSlice> = (set) => ({
  ...initialSearchData(),

  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setSearchResults: (searchResults, searchTotal) => set({ searchResults, searchTotal, searchFailed: false }),
  removeSearchResults: (ids) =>
    set((state) => {
      const searchResults = state.searchResults.filter((r) => !ids.includes(r.conversation_id));
      const gone = state.searchResults.length - searchResults.length;
      if (gone === 0) return {};
      // The mark is a place in the list, and the list has moved
      return { searchResults, searchTotal: Math.max(0, state.searchTotal - gone), viewedSearchResultId: null };
    }),
  setIsSearching: (isSearching) => set({ isSearching }),
  setSearchFailed: (searchFailed) => set({ searchFailed }),
  activateSearch: () => set({ isSearchActive: true }),
  deactivateSearch: () =>
    set({ isSearchActive: false, searchQuery: '', searchResults: [], searchTotal: 0, viewedSearchResultId: null }),
  clearSearch: () =>
    set({ searchQuery: '', searchResults: [], searchTotal: 0, isSearching: false, searchFailed: false, isSearchActive: false, viewedSearchResultId: null }),
  setViewedSearchResult: (viewedSearchResultId) => set({ viewedSearchResultId }),
});
