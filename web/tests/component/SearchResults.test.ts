/**
 * Search results are an HTML string: the ids and texts a result carries must
 * stay inside their attributes and elements (F3).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@/state/store';
import { renderSearchResults } from '@/components/SearchResults';
import type { SearchResult } from '@/types/api';

const QUOTED = 'c1" data-evil="1';

describe('renderSearchResults', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="conversations-list"></div>';
  });

  it('keeps ids with quotes inside their attributes', () => {
    const result: SearchResult = {
      conversation_id: QUOTED,
      conversation_title: '<img src=x onerror="alert(1)">',
      message_id: `m${QUOTED}`,
      message_snippet: 'a [[HIGHLIGHT]]<b>hit</b>[[/HIGHLIGHT]]',
      match_type: 'message',
      created_at: null,
      match_mode: 'all',
      project_name: null,
    };
    useStore.setState({
      isSearchActive: true,
      isSearching: false,
      searchQuery: 'hit',
      searchResults: [result],
      searchTotal: 1,
      viewedSearchResultId: null,
    });

    renderSearchResults();

    expect(document.querySelector('[data-evil], img, b')).toBeNull();
    const item = document.querySelector<HTMLElement>('.search-result-item');
    expect(item?.dataset.convId).toBe(QUOTED);
    expect(item?.dataset.messageId).toBe(`m${QUOTED}`);
    expect(document.querySelector('mark')?.textContent).toBe('<b>hit</b>');
  });

  it('marks the searched words in a title, whatever their case or accents', () => {
    const result: SearchResult = {
      conversation_id: 'c1', conversation_title: 'Večeře na víkend', message_id: null, message_snippet: null,
      match_type: 'conversation', created_at: null, match_mode: 'all', project_name: null,
    };
    useStore.setState({
      isSearchActive: true, isSearching: false, searchQuery: 'vecere VÍK', searchResults: [result], searchTotal: 1, viewedSearchResultId: null,
    });
    renderSearchResults();
    expect([...document.querySelectorAll('.search-result-title mark')].map((m) => m.textContent)).toEqual(['Večeře', 'vík']);
    expect(document.querySelector('.search-result-title')?.textContent).toBe('Večeře na víkend');
  });

  it('labels any-word fallback hits as partial matches', () => {
    const base: SearchResult = {
      conversation_id: 'c1',
      conversation_title: 'Škola',
      message_id: 'm1',
      message_snippet: '[[HIGHLIGHT]]olympiády[[/HIGHLIGHT]]',
      match_type: 'message',
      created_at: null,
      match_mode: 'all',
      project_name: null,
    };
    useStore.setState({
      isSearchActive: true,
      isSearching: false,
      searchQuery: 'olympiáda',
      searchResults: [
        { ...base, match_mode: 'all' },
        { ...base, conversation_id: 'c2', message_id: 'm2', match_mode: 'any' },
      ],
      searchTotal: 2,
      viewedSearchResultId: null,
    });

    renderSearchResults();

    const labels = [...document.querySelectorAll('.search-result-type')].map((el) => el.textContent);
    expect(labels).toEqual(['Message', 'Partial match']);
  });

  it('shows an artifact hit with its highlighted title, labelled Artifact', () => {
    useStore.setState({
      isSearchActive: true,
      isSearching: false,
      searchQuery: 'wiring',
      searchResults: [
        {
          conversation_id: 'c1',
          conversation_title: 'Garage',
          message_id: 'm1',
          message_snippet: 'Wallbox [[HIGHLIGHT]]wiring[[/HIGHLIGHT]] diagram',
          match_type: 'artifact',
          created_at: null,
          match_mode: 'all',
          project_name: null,
        },
      ],
      searchTotal: 1,
      viewedSearchResultId: null,
    });

    renderSearchResults();

    expect(document.querySelector('mark')?.textContent).toBe('wiring');
    expect(document.querySelector('.search-result-type')?.textContent).toBe('Artifact');
  });

  it("names the project a result's chat is in", () => {
    const base: SearchResult = {
      conversation_id: 'c1',
      conversation_title: 'Wallbox',
      message_id: 'm1',
      message_snippet: '[[HIGHLIGHT]]garage[[/HIGHLIGHT]]',
      match_type: 'message',
      created_at: null,
      match_mode: 'all',
      project_name: 'Home',
    };
    useStore.setState({
      isSearchActive: true,
      isSearching: false,
      searchQuery: 'garage',
      searchResults: [base, { ...base, conversation_id: 'c2', message_id: 'm2', project_name: null }],
      searchTotal: 2,
      viewedSearchResultId: null,
    });

    renderSearchResults();

    const labels = [...document.querySelectorAll('.search-result-item')].map(
      (el) => el.querySelector('.conversation-project')?.textContent?.trim() ?? null,
    );
    expect(labels).toEqual(['Home', null]);
  });
});
