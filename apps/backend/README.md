# Backend

This Node.js/Express process serves the `/api/v1` HTTP interface. It reads stories from MongoDB, ranked feed snapshots from Redis, verifies Firebase ID tokens, and calls Gemini for on-demand Ask, Watch, and Try it content. It starts a Temporal workflow when an authorized reader requests a manual pipeline run.

- `src/server.ts`: startup, database connections, and dependency wiring.
- `src/app.ts`: routes, limits, and HTTP behavior.
- `src/stores.ts` and `src/users.ts`: MongoDB and Redis persistence.
- `src/assist.ts` and `src/ai.ts`: on-demand AI features.
- `src/auth.ts` and `src/refresh.ts`: Firebase token verification and Temporal client.
- `integration/`: tests against a real MongoDB instance.

Run `npm run api` from the repository root. The default local URL is `http://localhost:4000/api/v1`; `GET /api/v1/health` reports MongoDB and Redis health. The production container runs compiled JavaScript on port 4000 behind Caddy.

See [the API guide](../../docs/02-api.md) and [account guide](../../docs/05-accounts.md).
