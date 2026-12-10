# Scenario testing

The regular Playwright suite runs the React app against controlled API responses. It covers sign-in, save and remove, history, personalized feeds, category navigation, Try it, Watch, Ask, and error recovery. Run it with:

```bash
npm run e2e -w @technews/frontend
```

The additional scenarios in `apps/frontend/e2e/scenarios.spec.ts` check that Watch can recover after an invalid AI result and that refusing notification permission on one device leaves the digest schedule intact. They use controlled responses, so they run in CI without a provider, account, or database.

## Public deployment smoke tests

Run the GET-only smoke suite against a deployed site after releasing a build:

```bash
TECHNEWS_SMOKE_URL=https://news.example.com TECHNEWS_EXPECTED_SHA=FULL_TESTED_COMMIT_SHA npm run e2e:smoke -w @technews/frontend
```

It checks the HTTPS browser context, production HTML, the release manifest's full commit SHA, feed and story API, service health, required reader controls, and viewport fit on desktop and mobile. It never signs in or starts a pipeline. A failed check is a release finding, not a reason to weaken the assertion. A proxy-restricted test runner can set `TECHNEWS_SMOKE_DIRECT=1` to launch Chromium without a proxy.

The site must serve the API at `/api/v1` on the same origin. The production build writes `/release.json` from `RELEASE_SHA`; the smoke suite rejects a different or missing SHA.

## Real AI check on isolated staging

After deploying the intended commit to isolated staging with disposable data and an AI budget, run one live-provider scenario:

```bash
TECHNEWS_STAGING_URL=https://staging.example.com TECHNEWS_ALLOW_PROVIDER_WRITES=1 npm run e2e:provider -w @technews/frontend
```

`TECHNEWS_PROVIDER_STORY_ID` selects a specific story; otherwise the suite uses the first feed card. The check requests Watch and Try it guides and sends one Ask question. These requests can consume AI quota and persist generated content, so this suite does not run against the public site or in the regular CI job. Capture the failing story ID and response when provider validation fails.

The API check above can read previously generated Watch content. To verify a fresh Gemini response through the production Watch prompt and validator, run the backend scenario with a real key. It uses an in-memory store and makes no writes to staging:

```bash
TECHNEWS_STAGING_URL=https://staging.example.com GEMINI_API_KEY=YOUR_KEY npm run test:provider -w @technews/backend
```

Set `TECHNEWS_PROVIDER_STORY_ID` to reproduce a specific feed story. The scenario fails if both provider responses are invalid and Watch uses its summary fallback. It consumes up to two Gemini requests. Obtain the key from the staging secret store rather than putting it in shell history.

## Coverage and remaining setup

| Finding or journey | Scenario coverage |
| --- | --- |
| Public HTTP and Vite development server | Deployment smoke suite asserts a secure context and built HTML. |
| Watch AI validation failure | Controlled retry scenario plus one real-provider staging check. |
| Missing Refresh stories control | Deployment smoke suite asserts the control is visible. |
| Ask scope mismatch | A backend scenario checks the wider search and citation behavior; the README now describes that behavior. |
| Sign-in, saved stories, history, personalized feed | Existing `accounts.spec.ts` scenarios use a controlled signed-in reader and API. |
| Digest permission refusal | Controlled browser scenario checks the setting and absence of a server write. |
| MongoDB retention and reader collections | Backend integration tests require local MongoDB; CI provides it. |

The mocked account tests cover the UI. The Firebase scenario below uses disposable accounts to verify signup, sign-in, and delivery of a password-reset email.

## Story discovery and publisher health

The browser suite checks keyword and publisher filters together, returning from a story to the same results, AI brief labels, and finding the publisher link, Save, and Try it. The backend MongoDB suite checks credited publishers, retention, and pagination. The worker integration suite checks unchanged feeds, a single publisher failing while another succeeds, and recovery. The admin dashboard shows the last successful fetch and the last newly ingested article for each publisher. A successful fetch can have zero new articles.

## Real Firebase check on isolated staging

Enable Email/Password and the required password policy in the staging Firebase project. Use a disposable TechNews database. Route a dedicated catch-all test email domain into a Mailpit inbox so the Firebase reset email is delivered there. Put these values in the staging test runner environment:

| Variable | Value |
| --- | --- |
| `TECHNEWS_STAGING_URL` | The isolated HTTPS staging site |
| `TECHNEWS_ALLOW_PROVIDER_WRITES` and `TECHNEWS_AUTH_STAGING` | `1` when this staging run may create and reset a disposable account |
| `TECHNEWS_AUTH_WEB_API_KEY` | The staging Firebase web API key used by the site |
| `TECHNEWS_AUTH_ACTION_HOST` | The expected Firebase hosted reset-link hostname |
| `TECHNEWS_AUTH_INBOX_URL` and `TECHNEWS_AUTH_INBOX_DOMAIN` | HTTPS Mailpit URL or local tunnel, and the catch-all email domain |
| `TECHNEWS_AUTH_INBOX_AUTHORIZATION` | Mailpit Authorization header if required by the inbox |

```bash
npm run e2e:provider -w @technews/frontend -- --grep 'live email signup'
```

The scenario checks server password settings and attempts a weak signup directly against Firebase. It signs up through the app, verifies the address using the code delivered to Mailpit, requests a password reset, and signs in through the app with the replacement password. It deletes the disposable Firebase user after the check. Reset the isolated TechNews database and inbox according to their staging retention schedules. Separately, use a dedicated Google test account to open the actual Google sign-in picker, finish onboarding, sign out, and sign back in on staging. [Firebase Auth REST API](https://firebase.google.com/docs/reference/rest/auth/) · [Mailpit test inbox](https://mailpit.axllent.org/docs/integration/)

## Staging feed and MongoDB recovery

Run the backend and worker integration suites against a disposable MongoDB instance with `MONGO_TEST_URL`. CI runs both suites on each change. The tests create and drop temporary databases.

On isolated staging, run the scheduled refresh against two controlled feeds. Confirm both publishers are visible in the feed and search. Make one feed fail and keep serving the other. Confirm the working publisher still updates, the failing publisher is reported in the dashboard, and `TechNewsPublisherFetchFailed` fires if the failure persists across three five-minute check times. Restore the feed and confirm the dashboard and alert recover, even if the feed returns zero new articles. Separately, make the staging feed API temporarily unavailable after loading the reader and verify that the last available cards and update time stay visible.

Restore a staging MongoDB backup into a fresh staging database and start the app against it. Verify a test reader’s saved story and settings, and inspect the content TTL and story search indexes. Record the backup date, restore duration, deployed revision, and outcomes.

## Physical phone check

On iPhone Safari and Android Chrome, start as a guest, use both story filters, open a result, and tap **Read on [publisher]**. Return to TechNews, sign in and use **Save** and **Try it**. Check that the original article opens, the controls are easy to find, and **Back to feed** restores the filters and position. Record the phone model, OS/browser version, and any step that required help. Run this on the intended release rather than inferring device behavior from the emulated Chromium tests.

Repeat the search and reading journey with keyboard only, then with VoiceOver on iPhone and TalkBack on Android. Check focus on the article headline, the reading order of publisher, publication time and AI brief label, and accessible names for Save, Try it and the original publisher link.
