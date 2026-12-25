# AGENTS.md

## Verification

To prove a change works in the running app (UI or Convex behavior), use the `verify` skill: [`.agents/skills/verify/SKILL.md`](.agents/skills/verify/SKILL.md). It launches an isolated instance (a mirror of the working tree, a local Convex backend, and headless Chrome) without touching your own dev server or deployment, drives it like a user, and keeps evidence in `.context/verify/`. Per-feature recipes are in [`.agents/skills/verify/features/`](.agents/skills/verify/features/README.md).

## Worktrees (Orca)

[`orca.yaml`](orca.yaml) sets up each new Orca worktree. Orca copies `.env`, `.env.local`, `.env.verify.local` and `.env.sentry-build-plugin` from the primary checkout, then runs [`scripts/orca-setup.sh`](scripts/orca-setup.sh), which installs dependencies and compiles Paraglide. Re-run it by hand after a plain `git worktree add` or a lockfile change: `bash scripts/orca-setup.sh`. Setup never starts `convex dev`. Every worktree shares the dev deployment in `.env.local`, so `pnpm convex:dev` in a worktree pushes that worktree's `convex/` to the shared backend. A second `pnpm dev` needs `--port <n>`, and sign-in on that port fails unless `SITE_URL` (Convex env) and `VITE_SITE_URL` match it.

<!-- intent-skills:start -->

# Skill mappings - when working in these areas, load the linked skill file into context.

skills:

- task: "Setting up routes, navigation, and file-based routing"
  load: "node_modules/@tanstack/react-start/skills/react-start/SKILL.md"

- task: "Route data loading, loaders, and caching"

  # To load this skill, run: npx @tanstack/intent@latest list | grep data-loading

  # Package: @tanstack/router-core (transitive dep)

- task: "Server functions, data fetching, and API endpoints"

  # To load this skill, run: npx @tanstack/intent@latest list | grep server-functions

  # Package: @tanstack/start-client-core (transitive dep)

- task: "Deploying or configuring the Nitro server / Vercel preset"
  load: "node_modules/nitro/skills/nitro/SKILL.md"

- task: "Working with search params or route path params" # To load this skill, run: npx @tanstack/intent@latest list | grep search-params # Package: @tanstack/router-core (transitive dep)
<!-- intent-skills:end -->

<!-- convex-ai-start -->

This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read `convex/_generated/ai/guidelines.md` first** for important guidelines on how to correctly use Convex APIs and patterns. The file contains rules that override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running `npx convex ai-files install`.

<!-- convex-ai-end -->

Of the Convex agent skills, `convex-auth` (Convex Auth) and `convex-billing` (`@convex-dev/stripe`) do not apply to this app: auth is Better Auth (`convex/auth.ts`, `convex/betterAuth/`) and billing is the app's own Stripe integration (`convex/stripe.ts`, `src/routes/api/stripe/`). Don't follow them here.
