import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FEED_NAMES, TERMS_VERSION, type StoryCard } from '@technews/shared';
import { useAuth } from './auth';
import { fetchCapabilities, fetchMe } from './api';
import { AppearanceSettings } from './appearance';
import { useBookmarks } from './bookmarks';
import { CATEGORY_LABEL } from './format';
import { useReadTracking } from './history';
import { readStoryFilters, readView, useReaderFeed, viewHref, type View } from './readerFeed';
import { guestHasEntered, Link, navigate, readAuthMode, rememberGuest, safeNext, signInHref, storyHref, useLocation } from './router';
import { ViewTabs, type Tab } from './components/ViewTabs';
import { clearFeedPosition, Feed } from './components/Feed';
import { AskPanel } from './components/AskPanel';
import { AccountMenu } from './components/AccountMenu';
import { SignInPage } from './components/SignInPage';
import { SavedPage } from './components/SavedPage';
import { HistoryPage } from './components/HistoryPage';
import { ProfilePage } from './components/ProfilePage';
import { AdminPage, WelcomePage } from './components/ReaderPages';
import { ArticleReader } from './components/ArticleReader';
import { LandingPage, LegalLinks, LegalPage, TermsGate } from './components/AccessPages';
import { Icon } from './components/Icon';
import { StorySearch } from './components/StorySearch';

const EMPTY_STACK: string[] = [];

function readerOrigin(raw: string | null): URL {
  const from = new URL(safeNext(raw), location.origin);
  return ['/', '/saved', '/history'].includes(from.pathname) ? from : new URL('/', location.origin);
}

export function App() {
  const auth = useAuth();
  const { user, token } = auth;
  const { page, params, href } = useLocation();
  const [entered, setEntered] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [focus, setFocus] = useState<StoryCard | null>(null);
  const me = useQuery({ queryKey: ['me', user?.uid], queryFn: async () => fetchMe(await token()), enabled: Boolean(user), refetchOnWindowFocus: true });
  const accountReady = Boolean(user && me.data?.termsAcceptance?.version === TERMS_VERSION);
  const needsTopics = accountReady && !me.data?.onboardingCompleted;
  const capabilities = useQuery({ queryKey: ['capabilities', user?.uid], queryFn: async () => fetchCapabilities(await token()), enabled: accountReady });
  const accessFlow = Boolean(user && !accountReady);
  const storyPage = page === 'story';
  const accountPage = page === 'saved' || page === 'history' || page === 'profile' || page === 'admin' || page === 'welcome';
  const showLanding = href === '/' && auth.ready && !user && !entered && !guestHasEntered();
  const authMode = readAuthMode(params);
  const authNext = safeNext(params.get('next'));
  const showFeed = page === 'feed' && auth.ready && !accessFlow && !needsTopics && !showLanding;
  const from = readerOrigin(params.get('from'));
  const feedParams = storyPage ? from.searchParams : params;
  const view = readView(feedParams);
  const filters = readStoryFilters(feedParams);
  const filtered = view !== 'foryou' && Boolean(filters.q || filters.publisher);
  const activeView = storyPage && view === 'foryou' && !accountReady ? 'all' : view;
  const feedHref = viewHref(activeView, filters);
  const readerBack = from.pathname === '/' ? feedHref : from.pathname + from.search;
  const stack = me.data?.stack ?? EMPTY_STACK;
  const feed = useReaderFeed(activeView, stack, (showFeed || storyPage) && (activeView !== 'foryou' || accountReady), filters);
  const reads = useReadTracking(accountReady);
  const bookmark = useBookmarks(accountReady);
  const stories = feed.query.data?.pages.flatMap((part) => part.data) ?? [];
  const id = params.get('id') ?? '';
  const index = stories.findIndex((story) => story.id === id);

  useEffect(() => {
    if (page === 'feed' && params.get('view') === 'saved') navigate('/saved', { replace: true });
  }, [page, href]);
  useEffect(() => {
    if (auth.ready && !user && accountPage) navigate(signInHref(href), { replace: true });
  }, [auth.ready, user, accountPage, href]);

  const label = filtered ? 'Search results' : activeView === 'foryou' ? 'For You' : activeView === 'all' ? 'Latest stories' : `${CATEGORY_LABEL[activeView]} stories`;
  useEffect(() => {
    if (storyPage) return;
    const title = showLanding ? 'Welcome' : page === 'feed'
      ? (activeView === 'all' && !filtered ? 'All stories' : label)
      : { saved: 'Saved stories', history: 'Reading history', profile: 'Profile', signin: authMode === 'signup' ? 'Create account' : authMode === 'reset' ? 'Reset password' : 'Sign in', admin: 'Admin dashboard', welcome: 'Welcome', terms: 'Terms of Use', privacy: 'Privacy Policy', settings: 'Settings' }[page];
    document.title = `${title} · TechNews`;
  }, [page, storyPage, showLanding, activeView, label, authMode, filtered]);

  const changeView = (next: string) => {
    rememberGuest();
    setFocus(null);
    feed.clearMessage();
    navigate(viewHref(next as View, filters));
  };
  const refreshFeed = () => feed.refresh(true, () => clearFeedPosition(feedHref));
  const showLatest = async () => {
    if (await refreshFeed() && location.pathname + location.search === href) {
      rememberGuest();
      navigate(feedHref);
    }
  };

  const keyRefresh = useEffectEvent((event: KeyboardEvent) => {
    if (event.key.toLowerCase() !== 'r' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.repeat || event.defaultPrevented) return;
    if (event.target instanceof HTMLElement && event.target.closest('input, select, textarea, [contenteditable]')) return;
    if (document.querySelector('dialog[open], [popover]:popover-open')) return;
    if (!showFeed && !storyPage) return;
    event.preventDefault();
    if (storyPage) void feed.refresh(false);
    else void refreshFeed();
  });
  useEffect(() => {
    window.addEventListener('keydown', keyRefresh);
    return () => window.removeEventListener('keydown', keyRefresh);
  }, []);

  const tabs: Tab[] = [
    ...(accountReady ? [{ id: 'foryou', label: 'For You' }] : []),
    ...FEED_NAMES.map((name) => ({ id: name, label: CATEGORY_LABEL[name] })),
  ];
  const openAsk = (story: StoryCard | null) => {
    setFocus(story);
    setAskOpen(true);
  };
  const stepArticle = async (delta: -1 | 1) => {
    const target = index + delta;
    let next: StoryCard | undefined = stories[target];
    if (!next && delta === 1 && feed.query.hasNextPage) {
      const result = await feed.query.fetchNextPage();
      if (location.pathname + location.search !== href) return;
      next = result.data?.pages.flatMap((part) => part.data)[target];
    }
    if (next) navigate(storyHref(next.id, readerBack), { replace: true });
  };

  let content: ReactNode;
  if (page === 'terms' || page === 'privacy') {
    content = <LegalPage privacy={page === 'privacy'} from={params.get('from')} />;
  } else if (storyPage) {
    content = <ArticleReader id={id} returnTo={readerBack} preview={stories[index]} canGoBack={index > 0}
      canGoNext={index + 1 < stories.length || Boolean(feed.query.hasNextPage)}
      loadingNext={feed.query.isFetchingNextPage} onStep={(delta) => void stepArticle(delta)}
      onAsk={openAsk} save={bookmark(id)} onRead={reads.markRead && ((watched) => reads.markRead?.(id, watched))} read={reads.readIds?.has(id)} />;
  } else if (!auth.ready || (!user && accountPage) || (accessFlow && me.isPending)) {
    content = <p className="page" role="status">Loading…</p>;
  } else if (accessFlow && me.isError) {
    content = <section className="page access-page"><h2>Could not load your account</h2><p role="alert">{me.error.message}</p>
      <button type="button" className="primary" onClick={() => void me.refetch()}>Try again</button></section>;
  } else if (accessFlow) {
    content = <TermsGate />;
  } else if (showLanding) {
    content = <LandingPage next={href} onGuest={() => { rememberGuest(); setEntered(true); }} />;
  } else if (page === 'settings') {
    content = <div className="scroll"><div className="page"><h2>Settings</h2><AppearanceSettings /><LegalLinks /></div></div>;
  } else if (user && (page === 'welcome' || needsTopics)) {
    content = <div className="scroll"><WelcomePage next={page === 'signin' ? authNext : href} /></div>;
  } else if (page === 'signin') {
    content = <div className="scroll"><SignInPage key={authNext} next={authNext} mode={authMode} /></div>;
  } else if (page !== 'feed') {
    let inner: ReactNode;
    if (!user) inner = null;
    else if (page === 'saved') inner = <SavedPage user={user} />;
    else if (page === 'history') inner = <HistoryPage user={user} filter={params.get('filter') === 'watched' ? 'watched' : 'all'} />;
    else if (page === 'admin') inner = capabilities.isPending ? <p className="page" role="status">Checking access…</p>
      : capabilities.data?.admin ? <AdminPage /> : <p className="page">Administrator access required.</p>;
    else inner = <ProfilePage user={user} />;
    content = <div className="scroll">{inner}</div>;
  } else if (view === 'foryou' && !accountReady) {
    content = <div className="page access-page"><h2>Your personalized feed</h2><p>{auth.enabled ? 'Sign in to follow the technologies you use.' : 'Personalized feeds are unavailable here.'}</p><div className="access-actions">
      {auth.enabled && <><Link className="primary" href={signInHref(href, 'signup')}>Create account</Link><Link href={signInHref(href)}>Sign in</Link></>}
      <Link href="/" onClick={rememberGuest}>Browse all stories</Link>
    </div></div>;
  } else {
    content = <Feed key={feedHref} query={feed.query} label={label} feedHref={feedHref} scrollReset={feed.scrollReset} readIds={reads.readIds} onRefresh={() => void refreshFeed()}
      search={view !== 'foryou' && <StorySearch category={view} returnTo={feedHref} filters={filters} clearHref={viewHref(view)} onSearch={(nextFilters) => {
        rememberGuest();
        feed.clearMessage();
        navigate(viewHref(view, nextFilters));
      }} />}
      empty={view === 'foryou' ? <><p>{stack.length ? 'Nothing new in your stack.' : 'Choose the technologies you want to follow.'}</p><Link className="primary" href="/profile#stack">Edit your stack</Link></>
        : filtered ? <p>No stories match these filters. Try a different search or publisher.</p>
          : <p>No stories here yet. The news feed checks sources every five minutes.</p>} />;
  }

  const showFeedActions = showFeed && (view !== 'foryou' || accountReady);
  return (
    <div className={`app${storyPage ? ' app-reader' : ''}`}>
      <header className="topbar">
        <div className="topbar-row">
          <h1 className="brand"><Link href="/" className="brand-link"><span className="brand-mark" aria-hidden="true">T</span>TechNews</Link></h1>
          <div className="topbar-actions">
            {showFeedActions && <>
              <button type="button" className="ask-top" aria-label="Refresh stories" title="Check for new stories (R)" disabled={feed.refreshing} onClick={() => void refreshFeed()}><Icon name="replay" /><span>Refresh</span></button>
              <button type="button" className="ask-top" aria-label="Ask the feed" aria-haspopup="dialog" onClick={() => openAsk(null)}><Icon name="ask" /><span>Ask the feed</span></button>
            </>}
            {!user && <Link href="/settings" className="icon-button" aria-label="Settings" title="Settings"><Icon name="settings" /></Link>}
            {accountReady ? <AccountMenu user={user!} admin={capabilities.data?.admin ?? false} />
              : auth.enabled && auth.ready && !user && !showLanding && page !== 'signin' && <Link className="signin" href={signInHref(href)}>Sign in</Link>}
          </div>
        </div>
        {showFeedActions && <ViewTabs tabs={tabs} value={view} onChange={changeView} />}
      </header>
      <main className="main">
        {(showFeedActions || storyPage) && feed.hasNewStories && <div className="new-stories" role="region" aria-label="Feed update">
          <button type="button" className="text-button" disabled={feed.refreshing} onClick={() => void showLatest()}><Icon name="spark" /> New stories available</button>
          <button type="button" className="icon-button" aria-label="Dismiss new stories notice" onClick={feed.dismiss}><Icon name="close" /></button>
        </div>}
        {(showFeedActions || storyPage) && (feed.refreshing || feed.message) && <p className="reader-refresh-note" role="status">{feed.refreshing ? 'Checking stories…' : feed.message}</p>}
        {showFeedActions && feed.showingOlderFeed && <p className="reader-refresh-note" role="status">
          Showing the last available stories. Latest update: <time dateTime={feed.lastFeedUpdate}>{new Date(feed.lastFeedUpdate).toLocaleString()}</time>.
        </p>}
        {content}
      </main>
      <AskPanel open={askOpen} onClose={() => setAskOpen(false)} stories={focus ? [focus, ...stories.filter((s) => s.id !== focus.id)] : stories}
        focus={focus} onClearFocus={() => setFocus(null)} onShowStory={(storyId) => {
          setAskOpen(false);
          navigate(storyHref(storyId, storyPage ? readerBack : feedHref));
        }} />
    </div>
  );
}
