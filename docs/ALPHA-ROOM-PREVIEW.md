# Core Nexus alpha room preview

This branch exists to provide a stable, non-production Vercel preview deployment for the Core Nexus Android alpha and owner-approved agent room integrations.

- Source baseline: main commit `90996727c0459013638da27213dabd0be801a7bc`.
- Vercel environment: Preview only.
- Supabase project: dedicated non-production alpha project.
- Intended API origin: `https://core-nexus-git-alpha-room-preview-camplojack.vercel.app`.
- Do not configure production environment variables from this preview.
- Before use, verify `GET /api/v1/health` returns 200 and `GET /api/v1/agent/session` returns 401 without a credential (not 404 or 503).
- Room credentials remain individual, scoped, owner-approved, and revocable.

Keep this branch synchronized with main when the alpha backend changes. Do not use it for production releases.
