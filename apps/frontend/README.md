# Frontend

The browser app is a React 19 progressive web app built with Vite. It renders the story feed, Try it, Watch, Ask, sign-in, saved stories, history, and account settings.

- `src/App.tsx` and `src/router.tsx`: top-level UI and navigation.
- `src/components/`: reader-facing views.
- `src/api.ts` and `src/auth.tsx`: HTTP requests and Firebase sign-in.
- `public/`: PWA manifest, icon, and service worker.
- `e2e/`: Playwright browser tests.

Run `npm run web` from the repository root. The default local URL is `http://localhost:5173`; the API defaults to `http://localhost:4000/api/v1`. Production builds static files served by Nginx behind Caddy. Browser settings use the `VITE_*` variables in the root environment file.

See [the web guide](../../docs/03-web.md) and [account guide](../../docs/05-accounts.md).
