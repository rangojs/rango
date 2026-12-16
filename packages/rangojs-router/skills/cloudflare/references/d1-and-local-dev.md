# D1, KV, and local parity

Provisioning D1/KV bindings, applying migrations, loading local secrets, and
testing that `vite dev` and `vite preview` behave like the deployed Worker.

## Contents

- [Provision bindings](#provision-bindings)
- [Apply D1 migrations](#apply-d1-migrations)
- [Use bindings](#use-bindings)
- [Load local secrets](#load-local-secrets)
- [Test dev and production-shaped preview](#test-dev-and-production-shaped-preview)

## Provision bindings

Create real resource IDs before the first deploy:

```bash
pnpm exec cf auth login
pnpm exec cf d1 create --name my-app
pnpm exec cf kv namespaces create --title CACHE_KV
```

Copy the returned IDs into `cloudflare.config.ts`:

```typescript
import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    // name, entrypoint, compatibility settings...
    env: {
      DB: bindings.d1({ name: "my-app", id: "<d1-id>" }),
      CACHE_KV: bindings.kv({ id: "<kv-id>" }),
    },
  },
});
```

Do not deploy placeholder IDs. Keep binding names identical in
`cloudflare.config.ts` and `AppBindings`; `ctx.env.DB` is the configured binding, not a global.

## Apply D1 migrations

```bash
# Generate SQL with your migration tool first, then:
pnpm exec cf d1 migrations apply <d1-id> --local
pnpm exec cf d1 migrations apply <d1-id>
```

The command takes the database ID, not its name, and reads `./migrations`
(`--dir` changes that). Without `--local` it changes the remote database.

The Cloudflare Vite plugin and `cf ... --local` share the project's local state.
A migration applied through the CLI is therefore visible to both `vite dev` and
`vite preview`; treat the internal `.cloudflare/state` layout as an
implementation detail. Local data from `@cloudflare/vite-plugin` 1 stays in
`.wrangler/state` and is not carried over: apply the migrations again.

Add a real handler probe while setting up the binding, then remove it after the
first production-shaped test. `path.json` is a response route (`/response-routes`):
return a value and it is serialized as JSON.

```typescript
// inside urls(({ path }) => [ ... ])
path.json("/__db-check", async (ctx) => {
  const row = await ctx.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM users",
  ).first<{
    n: number;
  }>();
  return { ok: true, users: row?.n ?? 0 };
});
```

## Use bindings

Handlers, loaders, and middleware all receive the same typed bindings on
`ctx.env`:

```typescript
import {
  cookies,
  createLoader,
  redirect,
  type Middleware,
} from "@rangojs/router";

export const UserLoader = createLoader(async (ctx) =>
  ctx.env.DB.prepare("SELECT * FROM users WHERE id = ?")
    .bind(ctx.params.id)
    .first(),
);

export const requireSession: Middleware = async (ctx, next) => {
  const token = cookies().get("session")?.value;
  const session = token
    ? await ctx.env.DB.prepare("SELECT * FROM sessions WHERE token = ?")
        .bind(token)
        .first()
    : null;
  if (!session) return redirect("/login");
  return next();
};
```

D1 has no Postgres RLS. Moving from an RLS-backed database requires an
authorization-aware data-access layer that checks actor/tenant membership as
part of every query. Do not translate SQL tables while silently dropping RLS.

## Load local secrets

Keep `.dev.vars` out of git and commit `.dev.vars.example` with names only:

```dotenv
SESSION_SECRET=
STRIPE_WEBHOOK_SECRET=
```

Declare every secret in `cloudflare.config.ts`:

```typescript
env: {
  SESSION_SECRET: bindings.secret(),
  STRIPE_WEBHOOK_SECRET: bindings.secret(),
},
```

A name in `.dev.vars` that the config does not declare never reaches `ctx.env`,
and nothing warns about it. A declared secret with no value prints a "Missing
required secrets" warning in `vite dev`.

`vite dev` and `vite preview` both read the project's `.dev.vars` when they
start; restart preview after changing it. With `@cloudflare/vite-plugin` 1,
preview reads a copy made during the last build, so rebuild instead.

Set a production secret with
`pnpm exec cf workers secrets update NAME --worker my-rango-app --type secret_text`,
which asks for the value or reads it from stdin. `.dev.vars` is local only.

Keep behavior-forcing e2e flags separate from a developer's default local
profile. A copied `.dev.vars.example` that enables every production gate makes
the documented "easy local dev" mode false.

## Test dev and production-shaped preview

Run the same behavior suite twice:

1. `vite dev` against the source/module-runner path.
2. `vite build`, then `vite preview` against the bundled Worker in workerd.

Seed external-provider state offline where possible. For example, sign a test
webhook with a fixed local webhook secret and assert the real D1 effect instead
of provisioning a live payment account.

When Playwright manages the servers, run dev and preview sequentially if they
share the build directory or local D1 state. Set `inspectorPort: false` in the
Cloudflare plugin for automated runs that do not use the debugger, or assign
explicit distinct ports.
