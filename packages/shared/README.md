# Shared package

`@technews/shared` contains the data types, Zod request schemas, ranking rules, retention rules, and safe fetching helpers used by the frontend, backend, and Temporal worker. Code here must be usable in both browser and Node.js contexts unless it is deliberately exposed through a Node-only subpath such as `@technews/shared/safe-fetch`.

Start at `src/index.ts` for the public exports. Add a shared rule here when two or more apps need the same contract or calculation.
