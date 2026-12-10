import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { SEARCH_LENGTH, type FeedName, type StoryFilters } from '@technews/shared';
import { fetchFeed, fetchPublishers } from '../api';
import { Link, rememberGuest, storyHref } from '../router';

export function StorySearch({ category, returnTo, filters, clearHref, onSearch }: {
  category: FeedName; returnTo: string; filters: StoryFilters; clearHref: string; onSearch: (filters: StoryFilters) => void;
}) {
  const publishers = useQuery({ queryKey: ['publishers'], queryFn: fetchPublishers, staleTime: 120_000 });
  const [draft, setDraft] = useState(filters.q);
  const [settled, setSettled] = useState('');
  const term = draft.trim();
  const showSuggestions = term.length >= 2 && term !== filters.q;
  useEffect(() => {
    if (!showSuggestions) return;
    const timer = setTimeout(() => setSettled(term), 300);
    return () => clearTimeout(timer);
  }, [showSuggestions, term]);
  const titles = useQuery({
    queryKey: ['search-suggestions', category, settled],
    queryFn: ({ signal }) => fetchFeed(category, undefined, false, { q: settled, publisher: '' }, 4, signal),
    enabled: showSuggestions && settled === term,
    staleTime: 60_000,
    retry: false,
  });
  const options = publishers.data ?? [];
  const suggestedStories = showSuggestions && settled === term ? titles.data?.data ?? [] : [];

  return <form className="story-search" role="search" aria-label="Find stories" onSubmit={(event) => {
    event.preventDefault();
    onSearch({ q: term, publisher: '' });
  }}>
    <label className="form-field">Search stories
      <input type="search" name="q" value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={SEARCH_LENGTH} />
    </label>
    <div className="form-field"><label htmlFor="story-publisher">Publisher</label>
      <select id="story-publisher" value={filters.publisher} onChange={(event) => onSearch({ q: filters.q, publisher: event.target.value })}>
        <option value="">All publishers</option>
        {filters.publisher && !options.includes(filters.publisher) && <option value={filters.publisher}>{filters.publisher}</option>}
        {options.map((publisher) => <option key={publisher} value={publisher}>{publisher}</option>)}
      </select>
    </div>
    <button type="submit" className="primary">Search</button>
    {(filters.q || filters.publisher) && <Link href={clearHref} onClick={rememberGuest}>Clear filters</Link>}
    {publishers.isError && <button type="button" className="text-button" onClick={() => void publishers.refetch()}>Reload publishers</button>}
    {showSuggestions &&
      <ul className="story-suggestions" aria-label="Search suggestions">
        <li><button type="submit" className="text-button">Search for {term} across publishers</button></li>
        {suggestedStories.map((story) => <li key={story.id}>
          <Link href={storyHref(story.id, returnTo)} onClick={rememberGuest}>{story.title}</Link>
        </li>)}
      </ul>}
  </form>;
}
