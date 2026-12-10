# TechNews

Short, trustworthy tech news cards, with a **Try it** button that actually works.

Each feed card shows the full 60–100 word news brief. The headline opens a reader with publisher attribution and three tools:

- **Try it**: verified official links and AI-written steps (steps are never links).
- **Watch**: a 30-60 second explainer using the article image and the browser's own free voice.
- **Ask**: a chatbot that answers news questions from the stories on screen and other recent stories it finds, and explains tech words in plain language.

Readers can sign in to save stories, see their reading history, and get a push digest.

**New here? Follow [docs/GUIDE.md](docs/GUIDE.md) step by step.**

## Quick start

Requires Node 24.12+ and Docker.

```bash
cp .env.example .env              # add your GEMINI_API_KEY
npm install
docker compose up -d              # MongoDB, Redis, Temporal (UI: http://localhost:8233)
npm run worker                    # keep running: it also sets up the 5-minute pipeline schedule
npm run api                       # API on http://localhost:4000
npm run web                       # web app (Vite dev server)
npm run refresh                   # optional: run the pipeline once right now
```

While the worker is running, the `pipeline` schedule runs `refreshWorkflow` **every 5 minutes**:
ingest every feed -> group -> summarize -> card images -> Try it links -> re-rank. The reader checks
the current feed for new publications and shows a **New stories available** notice. Readers can also
reload published cards with **Refresh**, a pull-down gesture at the top of the feed, or **R**.

The admin dashboard's **Run news pipeline** button does the same as `npm run refresh`: it starts
`refreshWorkflow` through the API (`POST /api/v1/refresh`). Only the user IDs in
`REFRESH_ADMIN_UIDS` can start that run because it fetches sources and spends AI quota. If a run is
already active, the dashboard follows its status and does not start another one.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run worker` | Start the Temporal worker |
| `npm run api` / `npm run web` | Start the API / web dev server |
| `npm run refresh` | Run the full pipeline once |
| `npm run ingest` / `summarize` / `try-links` / `digest` | Run a single pipeline step once |
| `npm run schedules` | Register the schedules (hourly digest) |
| `npm test` / `npm run typecheck` | Tests / type checks in every workspace
| `npm run lint` / `npm run format:check` / `npm run coverage` | Static checks and coverage gate |

## Repository map

| Directory | Responsibility | Start here |
| --- | --- | --- |
| [`apps/frontend`](apps/frontend/README.md) | React/Vite reader app and browser tests | `src/App.tsx` |
| [`apps/backend`](apps/backend/README.md) | Express HTTP API, authentication, reader data, and on-demand AI | `src/server.ts` |
| [`apps/temporal-worker`](apps/temporal-worker/README.md) | Scheduled news ingestion, summarization, ranking, link checks, and digests | `src/worker.ts` |
| [`packages/shared`](packages/shared/README.md) | Types, schemas, and rules used across the three apps | `src/index.ts` |
| [`deploy`](deploy/README.md) | Reverse proxy, database initialization, backups, and monitoring configuration | `Caddyfile` |
| [`docs`](docs/GUIDE.md) | Setup, feature, and deployment guides | `GUIDE.md` |

The request path is **browser → Caddy (production) → Express API → MongoDB/Redis**. The Temporal worker runs independently, fetches curated RSS feeds, calls Gemini, stores stories in MongoDB, and publishes ranked feed snapshots in Redis. The API also calls Gemini for Ask, Watch, and Try it guides. Firebase provides reader authentication; Web Push sends digests. There is no separate AI-agent process in this repository.

```mermaid
flowchart LR
  Browser[Browser] --> Proxy[Caddy HTTPS]
  Proxy --> Web[Nginx static frontend]
  Web --> Browser
  Proxy --> API[Express backend]
  API --> Mongo[(MongoDB)]
  API --> Redis[(Redis)]
  API --> Gemini[Gemini]
  API --> Temporal[Temporal]
  Temporal --> Worker[Temporal worker]
  Worker --> Feeds[RSS sources]
  Worker --> Gemini
  Worker --> Mongo
  Worker --> Redis
```

Local infrastructure is defined in [`docker-compose.yml`](docker-compose.yml). The production stack is defined in [`docker-compose.prod.yml`](docker-compose.prod.yml) and built by [`Dockerfile`](Dockerfile). Environment variable templates are [`.env.example`](.env.example) and [`.env.production.example`](.env.production.example).

## Docs

- [GUIDE.md](docs/GUIDE.md): setup from scratch
- [02-api.md](docs/02-api.md), [03-web.md](docs/03-web.md): API and web app
- [04-try-it.md](docs/04-try-it.md): how Try it links are verified
- [05-accounts.md](docs/05-accounts.md): sign-in (Firebase) and push notifications
- [06-deploy.md](docs/06-deploy.md): deploy to AWS EC2 or another Linux server with HTTPS
- [ec2-launch-runbook.md](docs/ec2-launch-runbook.md): detailed EC2 setup, verification, backup and rollback steps
- [scenario-testing.md](docs/scenario-testing.md): repeatable browser scenarios, deployment smoke checks, and staging AI checks

## Status

- [x] Monorepo + shared types
- [x] Ingestion from ~50 curated English-language feeds with trust tiers
- [x] Grouping the same event across sources
- [x] AI news briefs (60–100 words, enforced), with daily cost cap and rate limit
- [x] Ranked feed snapshots in Redis
- [x] API + card UI
- [x] Try it, Ask and Watch on every card
- [x] Sign-in, bookmarks, history, push digest
- [x] Production deployment configuration (Docker Compose, Caddy HTTPS, off-host Mongo backups)
- [ ] Live EC2 deployment, restore drill, and alert delivery verified
