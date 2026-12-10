# Scenario testing

The regular Playwright suite runs the React app against controlled API responses. It covers sign-in, save and remove, history, personalized feeds, category navigation, Try it, Watch, Ask, and error recovery. Run it with:

```bash
npm run e2e -w @technews/frontend
```

The additional scenarios in `apps/frontend/e2e/scenarios.spec.ts` check that Watch can recover after an invalid AI result and that refused notification permission leaves the digest off without writing account settings. They use controlled responses, so they run in CI without a provider, account, or database.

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

The mocked account tests verify the UI contract, not Firebase or push delivery. A full staging account journey needs disposable Firebase users and a cleanup path before it can safely become automated.
