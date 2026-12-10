import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TERMS_VERSION } from '@technews/shared';
import { acceptTerms } from '../api';
import { useAuth } from '../auth';
import { Link, navigate, rememberGuest, safeNext, signInHref, useLocation } from '../router';
import { Icon } from './Icon';

export function LegalLinks({ returnTo }: { returnTo?: string } = {}) {
  const { href } = useLocation();
  const search = new URLSearchParams({ from: returnTo ?? href });
  return <nav className="legal-links" aria-label="Policies"><Link href={`/terms?${search}`}>Terms of Use</Link><Link href={`/privacy?${search}`}>Privacy Policy</Link></nav>;
}

export function LandingPage({ next, onGuest }: { next: string; onGuest: () => void }) {
  const { enabled } = useAuth();
  return (
    <div className="scroll">
      <div className="landing">
        <section className="landing-intro" aria-labelledby="landing-title">
          <h2 id="landing-title">Tech news from across the web</h2>
          <p>Catch up on tech news and read it at the source.{enabled && ' Create an account to save stories and follow topics.'}</p>
        </section>
        <section className="landing-entry" aria-label="Start reading">
          {enabled && <>
            <Link className="primary" href={signInHref(next, 'signup')}>Create account <Icon name="next" /></Link>
            <Link className="secondary" href={signInHref(next)}>Sign in</Link>
          </>}
          <button type="button" className={enabled ? 'text-button' : 'primary'} onClick={onGuest}>Continue as guest</button>
          <LegalLinks />
        </section>
      </div>
    </div>
  );
}

export function TermsGate() {
  const auth = useAuth();
  const qc = useQueryClient();
  const [checked, setChecked] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const acceptance = useMutation({
    mutationFn: async () => acceptTerms(await auth.token()),
    onSuccess: (account) => qc.setQueryData(['me', account.uid], account),
  });

  return (
    <div className="scroll"><section className="page access-page">
      <h2>Review the Terms of Use</h2>
      <p>Accept the current Terms to use your TechNews account.</p>
      <LegalLinks />
      <form onSubmit={(event) => { event.preventDefault(); if (checked) acceptance.mutate(); }}>
        <label className="check"><input type="checkbox" required checked={checked} onChange={(event) => setChecked(event.target.checked)} /> I accept the Terms of Use.</label>
        <button type="submit" className="primary" disabled={!checked || acceptance.isPending || leaving}>{acceptance.isPending ? 'Saving…' : 'Accept and continue'}</button>
      </form>
      {acceptance.isError && <p role="alert" className="form-error">{acceptance.error.message}</p>}
      <button type="button" className="text-button" disabled={acceptance.isPending || leaving} onClick={async () => {
        setLeaving(true);
        try {
          await auth.signOut();
          rememberGuest();
          navigate('/');
        } finally {
          setLeaving(false);
        }
      }}>Sign out and read as a guest</button>
    </section></div>
  );
}

export function LegalPage({ privacy, from }: { privacy: boolean; from: string | null }) {
  const title = privacy ? 'Privacy Policy' : 'Terms of Use';
  const signInReturn = from === '/signin' || from?.startsWith('/signin?');
  const destination = signInReturn && from && !from.includes('\\') ? from : safeNext(from);

  return (
    <div className="scroll"><article className="page access-page legal-page">
      <Link className="text-button" href={destination}>Back to TechNews</Link>
      <h2>{title}</h2>
      <p className="hint">Draft for review · Version {TERMS_VERSION}</p>
      {privacy ? <>
        <h3>Account and reading activity</h3>
        <p>Firebase handles sign-in and provides account details such as your display name, email address, and profile photo. TechNews stores your Firebase user ID with your topics, saved stories, reading and viewing history, and Terms acceptance. You can remove entries or clear your reading history in the app.</p>
        <h3>Device settings and notifications</h3>
        <p>TechNews remembers guest entry and appearance on this device. If you enable the daily digest, it stores your preferred hour and time zone and registers each browser you choose to receive it on. You can turn the digest off or disable a device in Settings.</p>
        <h3>AI and publisher sites</h3>
        <p>When you use Ask, the AI provider receives your question and relevant news context. Watch and Try it can send story text and source material to generate an explainer or guide. Publisher links and images may connect you to other sites, which have their own privacy practices.</p>
      </> : <>
        <h3>Using TechNews</h3>
        <p>TechNews summarizes and organizes technology news. You can browse as a guest or sign in to save stories, keep reading history, follow topics, and receive an optional daily digest. Keep your account credentials secure and use the service without disrupting access for others.</p>
        <h3>Stories and AI features</h3>
        <p>Summaries, explainers, and guides can omit context or contain errors. Check the original publisher and official documentation before relying on details or following instructions. Publishers control their articles, images, and linked services.</p>
        <h3>Changes to these Terms</h3>
        <p>If these Terms change, TechNews can ask account holders to accept the new version before using account features.</p>
      </>}
      <LegalLinks returnTo={destination} />
    </article></div>
  );
}
