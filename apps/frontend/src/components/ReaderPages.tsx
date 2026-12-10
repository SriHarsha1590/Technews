import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PublisherHealth } from '@technews/shared';
import { useAuth } from '../auth';
import { fetchAdmin } from '../api';
import { navigate } from '../router';
import { StackSettings } from './AccountSettings';
import { RefreshButton } from './RefreshButton';

export function WelcomePage({ next }: { next?: string }) {
  return <div className="page access-page"><h2>Make TechNews yours</h2><p>Choose the technologies you want to follow. You can change these in your profile anytime.</p>
    <StackSettings onContinue={(topics) => navigate(next && next !== '/' && next !== '/welcome' ? next : topics ? '/?view=foryou' : '/', { replace: true })} />
  </div>;
}

export function AdminPage() {
  const { user, token } = useAuth();
  const status = useQuery({ queryKey: ['admin', user?.uid], queryFn: async () => fetchAdmin(await token()), refetchInterval: 10_000 });
  return <div className="page"><h2>Admin dashboard</h2><p>Monitor feed delivery and manage a pipeline refresh.</p>{status.isPending ? <p role="status">Loading service status…</p> : status.isError ? <p role="alert">{status.error.message}</p> : <>
    <dl className="admin-status">
      <dt>MongoDB</dt><dd>{status.data.mongo ? 'Available' : 'Unavailable'}</dd>
      <dt>Redis</dt><dd>{status.data.redis ? 'Available' : 'Unavailable'}</dd>
      <dt>Pipeline</dt><dd>{status.data.pipeline.state}</dd>
      <dt>Last started</dt><dd>{displayTime(status.data.pipeline.startedAt)}</dd>
      <dt>Last finished</dt><dd>{displayTime(status.data.pipeline.finishedAt)}</dd>
      <dt>Feed published</dt><dd>{status.data.feedVersion ? displayTime(status.data.feedVersion) : 'No snapshot'}</dd>
    </dl>
    <RefreshButton onUpdate={() => { void status.refetch(); }} />
    <PublisherHealthTable publishers={status.data.publishers} now={status.dataUpdatedAt} />
  </>}</div>;
}

const displayTime = (value: string | number | null) => value ? new Date(value).toLocaleString() : 'Never';

function publisherStatus(publisher: PublisherHealth, now: number) {
  if (publisher.lastFailureAt && publisher.lastFailureAt > (publisher.lastSuccessAt ?? '')) return 'Fetch failed';
  if (!publisher.lastSuccessAt) return 'Waiting for first fetch';
  return now - Date.parse(publisher.lastSuccessAt) > 30 * 60_000 ? 'Fetch overdue' : 'Healthy';
}

function PublisherHealthTable({ publishers, now }: { publishers: PublisherHealth[] | null; now: number }) {
  return <section className="settings-section">
    <h3 id="publisher-health">Publisher health</h3>
    {publishers === null ? <p>Publisher health is temporarily unavailable.</p> : !publishers?.length ? <p>Publisher activity appears after the next pipeline run.</p> : <div className="publisher-health" tabIndex={0}>
      <table aria-labelledby="publisher-health">
        <thead><tr><th scope="col">Publisher</th><th scope="col">Status</th><th scope="col">Last successful fetch</th><th scope="col">Last new article</th></tr></thead>
        <tbody>{publishers.map((publisher) => <tr key={publisher.id}>
          <th scope="row">{publisher.name}</th><td>{publisherStatus(publisher, now)}</td><td>{displayTime(publisher.lastSuccessAt)}</td><td>{displayTime(publisher.lastNewArticleAt)}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </section>;
}

interface InstallEvent extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }
export function InstallApp() {
  const [note, setNote] = useState('');
  return <section className="settings-section"><h3>Install TechNews</h3><p>On iPhone, open Safari’s Share menu and choose Add to Home Screen. On Android or desktop, use your browser’s Install app option.</p><button type="button" className="secondary" onClick={async () => {
    const event = (window as Window & { technewsInstall?: InstallEvent }).technewsInstall;
    if (!event) { setNote('Use your browser menu to add TechNews to your home screen.'); return; }
    await event.prompt(); await event.userChoice;
    delete (window as Window & { technewsInstall?: InstallEvent }).technewsInstall;
  }}>Install app</button><p role="status">{note}</p></section>;
}
