# Temporal worker

This Node.js process executes scheduled background jobs. Temporal coordinates the workflows; the activities do network and database work. The worker ingests curated RSS feeds, groups articles, calls Gemini for summaries and Try it classification, stores stories in MongoDB, and publishes ranked feeds in Redis.

The scheduled refresh ingests feeds concurrently, then processes up to two independent 10-story child workflows at once. Each child publishes its cards before checking Try it links. Gemini activities share the rate-limited `llm` task queue, so increasing child concurrency overlaps page, image, and link work but does not raise the configured AI request rate.

- `src/worker.ts`: worker startup and Temporal task queues.
- `src/workflows.ts`: orchestration and retry behavior.
- `src/activities/`: feed, AI, image, link, and digest operations.
- `src/schedules.ts`: pipeline every 5 minutes, link recheck daily, digest hourly.
- `src/sources.ts`: curated RSS source list.
- `src/run-once.ts`: manual job commands.
- `integration/`: Temporal integration tests.

Run `npm run worker` from the repository root. Local Compose provides a Temporal development server; production requires a managed Temporal namespace. The worker has no public HTTP port.

See [the setup guide](../../docs/GUIDE.md) and [deployment guide](../../docs/06-deploy.md).
