---
name: client-urls
description: Define client-component route groups with clientUrls() in a "use client" module — no handlers, useLoader at read sites, server-run revalidate predicates, loader-thrown notFound/redirect, loader handle writes and client pushes (usePushHandle), and the ssr:"await" SSR-completeness opt-in. Use when a route group's pages are client components, when building high-navigation-speed UIs (dashboards, admin panels, settings) where transitions must feel instant, when moving data reads from handler ctx.use() to useLoader at consumption sites, or when asking how routes defined in a "use client" file work.
argument-hint: "[setup]"
---

# Client route groups with clientUrls()

`clientUrls()` defines a route group inside a `"use client"` module. The
components are client components, and there are **no handlers at all** — every
data read is `useLoader` at the consumption site, waiting is scoped by the
inline `<Suspense>` above each read, and per-loader `revalidate()` predicates
run on the server (the build moves them out of the `"use client"` module).
The server shop pattern — `await ctx.use(ProductLoader)` in
a handler — is pipeline-blocking by contract: no pending UI can ever cover that
latency. `clientUrls()` makes that shape unrepresentable.

This is the fastest-transition shape Rango has, and the natural fit for
dashboard / admin / settings-style apps — high navigation frequency inside one
layout, mostly tab/param/filter switches. Three things compound: the
definition also matches in the browser, so a soft navigation renders the
destination component immediately (loader reads suspend into `loading()` or
an inline `<Suspense>`; `useOutlet().pending` flips for chrome) with no server
round-trip to start; per-loader `revalidate()` predicates, run on the server
with the same arguments as in `urls()`, HOLD data across navigations that
don't invalidate it (a tab switch re-runs nothing); and any read that does refresh streams behind its
own inline boundary instead of gating the commit. Add per-Link prefetch
(`/links`) and a warmed click lands the complete page instantly.

## Not this skill if…

- You are defining server routes with handlers — that is `urls()`: see
  `/route`.
- You want loader mechanics (createLoader, caching a loader, fetchable
  loaders) — see `/loader`. This skill covers what is _different_ inside
  `clientUrls()`.
- You want `useOutlet`/`useLoader`/`useHandle` reference — see `/hooks`.

## The shape

A `clientUrls()` module never ships route-definition code to the server as
code. The Vite plugin discovers the module (it must be `"use client"`, contain
`clientUrls(`, and **default-export** the result), evaluates it, and serializes
a JSON **projection**: patterns, names, options, loader ids, which loaders are
flagged, loading/transition presence. The server tree materializes real routes
from that projection — loader stubs resolved by id from the server loader
registry, your client components referenced but never executed server-side as
route code. In the browser the same definition matches locally, so soft
navigations inside the group present optimistic pending UI
(`useOutlet().pending`) while the canonical partial Flight settles.

Consequences you will hit:

- **Components must be named function values.** `path("/x", HomePage)`, not
  `path("/x", <HomePage />)` and not an inline arrow — the projection stores a
  component reference, and an anonymous value throws
  (`clientUrls() path() expects a named client component value`).
- **Loaders must be `createLoader()` definitions.** They execute on the
  server, addressed by id; the client module only imports the definition
  object. Do NOT put a `"use server"` directive in the body — it is not
  needed, and the build rejects it (see `/loader` → "Creating a Loader").
- **Everything in the definition must be JSON-projectable.** That is why the
  unsupported helpers below are rejected rather than silently dropped.

## Defining and mounting

```tsx
// src/urls/shop.client.tsx
"use client";

import { Suspense } from "react";
import { clientUrls, useLoader, Link } from "@rangojs/router/client";
import { ProductsLoader, ProductLoader } from "@/loaders/products.js";

function ShopLayout() {
  /* useOutlet().content + chrome */
}
function ShopIndex() {
  /* <Suspense><Grid/></Suspense> */
}
function ProductPage() {
  /* useLoader(ProductLoader) under Suspense */
}

export default clientUrls(({ path, layout, loader, revalidate }) => [
  layout(ShopLayout, () => [
    path("/", ShopIndex, { name: "index" }, () => [loader(ProductsLoader)]),
    path("/product/:slug", ProductPage, { name: "product" }, () => [
      loader(ProductLoader, () => [
        revalidate(
          ({
            isAction,
            currentParams,
            nextParams,
            defaultShouldRevalidate,
          }) => {
            if (isAction()) return false;
            return currentParams.slug !== nextParams.slug
              ? defaultShouldRevalidate
              : false;
          },
        ),
      ]),
    ]),
  ]),
]);
```

Mount it from the server tree like any module:

```tsx
// src/urls/index.tsx (server)
import shopUrls from "./shop.client.js";

include("/shop", shopUrls, { name: "shop" });
```

The async form works without a server wrapper module too:
`include("/shop", () => import("./shop.client.js"), { name: "shop" })` — same
behavior, no startup win, uniform with code-split server groups.

Route names compose through the include (`shop.index`, `shop.product`) and
flow into the generated route map, so `href()`, `ctx.reverse()` and
`RouteParams<"shop.product">` typing work exactly as for server routes
(`/typesafety`). `rango generate` also writes a per-module `.gen.ts` for a
`clientUrls()` module, so components inside the group can link with
`useReverse(routes)` (`/links`).

## Helpers: what exists inside clientUrls()

| Helper         | Notes                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `path()`       | Options are `name`, `search`, `trailingSlash`, `ppr` (shell caching — see `/ppr` → The loader lane rule); no response variants. Use callback may contain `loader()`, `loading()`, `transition()` |
| `layout()`     | `layout(Component, () => [...])` — children are required and must contain at least one `path()`; may also hold `loader()`, `loading()`, `intercept()`, nested `layout()`                         |
| `loader()`     | `loader(Def, use?)` or `loader(Def, { ssr: "await", prefetch: false \| "intent" }, use?)` — see below                                                                                            |
| `loading()`    | Route-level boundary around the optimistic render; inline `<Suspense>` at read sites keeps the destination's chrome visible while only the reads wait                                            |
| `revalidate()` | Valid **inside a loader() use callback only**; runs on the server (the build hoists it out of the `"use client"` module)                                                                         |
| `transition()` | Inside a `path()` use callback only (at most one). ViewTransition config plus a browser-run `when` predicate (see `/view-transitions`); same-route navs in a group already hold without it       |
| `intercept()`  | Dot-local named target in the SAME definition; use may contain `loader()`/`loading()`                                                                                                            |

At the top level of the builder only `path()`, `layout()` and `intercept()`
are accepted, and the builder must define at least one `path()`. Any helper
name not in this table throws (`clientUrls() has no route() helper`).

`loader`, `loading`, `revalidate` and `transition` are also exported from
`@rangojs/router/client`, the same functions the builder hands out, for a
component's own items (next section).

## A component's own items: `Component.use`

A page, layout or intercept component can carry its own items, as a server
handler does with `.use` (`/handler-use`): its loaders, its skeleton and its
revalidation rules travel with it instead of being repeated at every `path()`
that mounts it. Build them with the helpers from `@rangojs/router/client`. The
component's module needs no `clientUrls()`, and no `"use client"` of its own
when a group imports it.

```tsx
// src/dash/Dashboard.tsx
"use client";
import { loader, loading, revalidate, useLoader } from "@rangojs/router/client";
import * as StatsActions from "./stats.actions";
import { StatsLoader } from "./stats.loader";

export function Dashboard() {
  const { data } = useLoader(StatsLoader);
  return <StatsView stats={data} />;
}
Dashboard.use = () => [
  loader(StatsLoader, () => [
    revalidate(({ isAction }) => isAction(StatsActions)),
  ]),
  loading(<DashboardSkeleton />),
];
```

```tsx
// src/urls/app.client.tsx
"use client";
import { clientUrls } from "@rangojs/router/client";
import { Dashboard } from "../dash/Dashboard";

export default clientUrls(({ path }) => [
  path("/dash", Dashboard, { name: "dash" }),
]);
```

| Component mounted by | Its `.use` may return                            |
| -------------------- | ------------------------------------------------ |
| `path()`             | `loader()`, `loading()`, `transition()`          |
| `layout()`           | `loader()`, `loading()`                          |
| `intercept()`        | `loader()` (without `ssr: "await"`), `loading()` |

- **Merge order is the server's.** The component's items come first and the
  mount site's own items second: an explicit `loading()` or `transition()`
  wins, loaders accumulate (the same definition in both gives two loaders, as
  `loader(Def)` twice does). A layout component's loaders are layout loaders,
  shared by every route below it.
- **No routes inside `.use`.** `path()`, `layout()` and `intercept()` there
  throw (`clientUrls() does not support path() inside Dashboard.use`): route
  types and the generated `.gen.ts` are read from the builder's own items.
  Unlike a server layout handler's `.use`, a client layout's cannot add
  routes.
- **`.use` runs when the group is defined**, once per mount site (in the
  browser, during SSR and in discovery), never at render. The error for an
  item the site does not take names the component.
- **A predicate in `.use` runs on the server,** as one in the builder does:
  the build hoists it out of the component's module with the rules below,
  and it registers when a group whose routes use the component loads on the
  server, wherever the module sits: behind barrels or in another workspace
  package. A predicate in `node_modules` is not hoisted,
  and route discovery fails naming its loader.
- **Import the helpers from `@rangojs/router/client`.** The same names from
  `@rangojs/router` are the server DSL's; called in a client module they
  throw, pointing to `@rangojs/router/client`.
- In dev, an edit of a component's `.use` refreshes its groups' projections
  and predicates, as an edit of the group does.
- Under `isolatedDeclarations` (a library's sources), an exported function
  cannot take an assigned property: declare the component unexported,
  assign `.use`, and export it through a const typed `ClientUrlComponent`.
- A `createLoader()` definition's own `.use` (`Def.use`) is not read inside
  `clientUrls()` yet: put its `revalidate()` on the `loader()` call.

`include`, `parallel`, `cache`, `middleware`, `errorBoundary`,
`notFoundBoundary` **throw** — and that is a design position, not a gap.
Client route groups are a PERFORMANCE surface (instant presentation, held
data, streaming reads), not full-feature routing; the server tree around the
mount is the full-feature router. Put those helpers at or around the
`include()` mount in the server `urls()` tree: middleware wrapping the mount
runs for every route in the group; a `notFoundBoundary()` on an enclosing
server layout catches loader-thrown `notFound()` from the group. (Caching
still reaches the group's data the right way: `"use cache"` inside a loader
body — the loaders stay the live layer, the expensive function is what
caches.)

Boundaries are a deliberate exclusion, not a projection limitation: the
server-tree boundary around the mount gives group-scoped custom UI with the
uniform server-resolved envelope (PE/no-JS correct), and INSIDE the group
plain React error boundaries just work — every component is a client
component, and a streamed loader rejection throws to the boundary above its
`useLoader` read (siblings keep reading it from `error`). Per-read boundary +
inline Suspense is the clientUrls idiom; a route-level DSL boundary would be
the same regression `loading()` is relative to inline Suspense.

## Outer layouts and middleware across group navigations

With the common shape — `layout(<AdminRscLayout />, () => [middleware(requireAdmin), include("/admin", adminUrls)])` — middleware and layout handlers ride
DIFFERENT schedules:

- **Middleware runs on EVERY canonical request**, not just the first
  encounter. Every navigation inside the group — including a tab switch whose
  loaders all hold — still sends the canonical partial request (it commits
  URL/history, and the server runs each loader's `revalidate()` while it
  handles it), and middleware wraps
  each one: `requireAdmin` re-authorizes every navigation, and its
  `ctx.set()` variables are fresh for the group's loaders on every pass. The
  instant feel comes from held data and optimistic presentation, not from
  skipping the server.
- **The outer layout handler does NOT re-run on within-group navigations by
  default** — partial rendering holds its segment (and the parent chain skips
  on actions by default). Chrome that must track the group opts in with
  `revalidate()` on that layout (below). Middleware `ctx.set()` is fresh on
  every pass, but it reaches the screen only through a handler or loader that
  re-runs.
- The only thing that precedes middleware is the optimistic branch
  (destination `loading()` / `useOutlet().pending`) — presentation, never
  authorization.

All three pinned by dev + production e2e in the router repository (a
middleware-stamped header per request, a layout run-count stamp held across
navigations).

### Opting the outer layout in: `revalidate()`

`revalidate()` on the server layout around the group re-runs its handler on
the requests its predicate names. The new output lands in the canonical
commit with the URL and `pending`, and reconciles in place: no remount of the
layout, the group or the route, and no fallback. Write the rule once, in a
module without `"use client"`, and import it in the layout's `revalidate()`
and in the group loader that feeds the same chrome, so both re-run on the
same requests:

```ts
// chrome-rules.ts (no "use client")
import type { Revalidate } from "@rangojs/router";
import * as CartActions from "./actions/cart";

export const cartChromeChanged: Revalidate = ({ isAction, toRouteName }) =>
  isAction() ? isAction(CartActions) : toRouteName === "shop.cart";

// server urls: layout(<ShopChrome />, () => [revalidate(cartChromeChanged), include("/shop", shopUrls, { name: "shop" })])
// the group:   layout(ShopLayout, () => [loader(CartLoader, () => [revalidate(cartChromeChanged)]), ...])
```

What it costs:

- The handler runs to its end before the group's loaders start, so its time
  adds to every response it re-runs on (a 300 ms handler over 300 ms of
  loaders: about 605 ms against 305 ms).
- A re-run loader the chrome reads (on the outer layout, or the group
  `layout()`'s own) sits in content already on screen, so it holds the whole
  canonical commit: the destination's ready data waits behind its
  `loading()` until the chrome loader lands. Keep it fast; never key a
  boundary per navigation to dodge the hold.
- `revalidate(() => true)` re-runs it on every action too. Scope it with
  `isAction(ref)` for actions and `nextParams` / `toRouteName` for
  navigations.

## Revalidation runs on the server

A `clientUrls()` loader's `revalidate()` runs only on the server, with exactly
the arguments and type of a `urls()` loader's (`ShouldRevalidateFn` from
`@rangojs/router`): `currentParams`, `currentUrl`, `nextParams`, `nextUrl`,
`defaultShouldRevalidate`, `context` (the handler context, so
`context.get(var)` works), `segmentType`, `actionId`, `isAction(...refs)`,
`actionUrl`, `actionResult`, `formData`, `method`,
`routeName`/`fromRouteName`/`toRouteName`, and `stale`. Nothing runs in the
browser before the request goes out; there is no client-computed decision and
no hybrid. A predicate that reads `currentParams` or `fromRouteName` and
keeps its segment shares a prefetch of that answer only between the pages
with equal values of what it read, and one that reads `currentUrl` makes it
page-only, as in `urls()` (`/links` → "Shared prefetches and
`prefetchKey`").

You still write the predicate in the `"use client"` module, or in a
component's `.use`. The rango Vite plugin hoists each `revalidate()` argument
into a server-only module, leaves a key in the browser and SSR copies, and
registers the predicate when the group's module loads on the server, with
those of the modules it imports (a lazy `include()` stays lazy). The cost
is a rule: **the argument may reference imports and globals only.** Anything
else is a build error naming `file:line:column`, starting
`[rango] clientUrls() revalidate() at ...: revalidate() runs on the server; ...`.

- Accepted: an inline arrow or function expression, an imported predicate
  (`revalidate(isCartAction)`), a namespace member (`P.cart`), a call of an
  imported factory (`makePredicate("cart")`), and globals such as `URL`,
  `Boolean` and `import.meta.env`.
- `revalidate(true)` / `revalidate(false)`, shorthand for `() => true` /
  `() => false`: a boolean LITERAL stays in place (nothing to hoist). Any
  other argument is hoisted whatever it evaluates to, because the build cannot
  tell an imported boolean from an imported predicate: the server evaluates
  it, and a boolean result is the same constant answer
  (`revalidate(HOLD_SESSION)` with an imported flag works). A value that is
  neither fails when the server mounts the group, naming the route and
  loader.
- A binding declared in the same `"use client"` module is rejected: move the
  predicate to its own module without `"use client"` and import it, or write it
  inline. A binding of an enclosing function is rejected: read it from the
  predicate's argument. So are `this`, `arguments`, `super`, `new.target`,
  `import()` and `import.meta` other than `import.meta.env`.
- A browser-only global (`window`, `document`, `navigator`, `localStorage`,
  `sessionStorage`, `location`, `history`) is rejected: put the input on the
  request (a cookie or a search param) and read it from the argument, or
  refresh with `useRefreshLoaders`.
- An `async` or generator function, a spread, a second argument, no argument,
  or a literal that is neither a function nor a boolean (object, array,
  string, number or `null`) is rejected.
- An import of `client-only`, or of a module whose directive prologue is
  `"use client"`, is rejected (on the server its exports are client
  references). A `"use server"` import is fine: on the server it is the real
  action, which `isAction(ref)` matches. `server-only` and `node:` imports work
  on the server, but the import also stays in the `"use client"` module
  (imports are not pruned from the browser bundle), so it must still load in
  the browser.

Per request: a JS action POST runs the predicate with `method: "POST"`,
`actionId`, `actionResult` (the action's return value), `formData` (the last
`FormData` argument) and `actionUrl`; the default is true. An in-group
navigation GET defaults to true when params or search changed. A prefetch
partial runs the predicate, so a prefetched in-group navigation honours it. A
stale back/forward revalidation sees `stale: true` and takes an action's
defaults (the default is true). Document requests and
no-JS form posts hold no segments, so every loader renders whatever a predicate
says. On the action-triggered refetch GET (consolidation) `isAction()` is false,
as for `urls()`. `currentParams`/`nextParams` are the server's route params,
including the `include()` mount's params, and `actionId` is the server's
`src/...#export` form; match actions with `isAction(ref)` rather than a
substring. Vitest does not run the plugin, so in unit tests the predicate stays
a plain function: test it with `runRevalidate` (`/testing`).

```ts
import { addToCart, removeFromCart } from "./actions/cart";
import * as CartActions from "./actions/cart";

// After an action, re-run only for cart actions; on navigation, keep the default.
revalidate(({ isAction }) => (isAction() ? isAction(CartActions) : undefined));

// Decide on what the action returned (actionResult is visible on the server):
revalidate((ctx) =>
  ctx.isAction(checkout) ? ctx.actionResult?.ok === true : undefined,
);

// Matcher forms (each returns a boolean):
isAction(); // any action
isAction(addToCart); // one action
isAction(addToCart, removeFromCart); // several
isAction(CartActions); // import * as
isAction({ addToCart, removeFromCart }); // object
```

Bare `isAction()` is "is this an action at all?". `actionId` stays as the
string escape hatch. A group loader's locked default already re-runs after
every action, so `isAction(refs) || undefined` changes nothing there; narrow
with the ternary above instead (same rule as a server-tree loader). A bare
`isAction(refs)` is a hard `false` on navigation too, so the loader stops
refetching when params change.

`intercept()` loaders inside `clientUrls()` take `revalidate()` the same way:
the build moves the predicate to the server, and it runs there with the same
arguments, `actionResult` included, so an action from the modal re-runs only
the loaders whose predicate says so.

A group `layout()` loader revalidates as a server layout's loader does. With no
`revalidate()` a navigation keeps it, whichever route of the layout it goes to
and whatever params or search change (a same-route param navigation too), and
an action re-runs it. Its `revalidate()` decides on every navigation and
action, with that default as `defaultShouldRevalidate`: a shop layout's
`loader(CartLoader, () => [revalidate(({ isAction }) => isAction(CartActions))])`
runs on the document request and then only on cart actions, and the page
commits without waiting for it. A navigation into the layout runs it. A layout
loader that reads the route's params needs a rule that re-runs it:
`revalidate(({ currentParams, nextParams, defaultShouldRevalidate }) =>
currentParams.slug !== nextParams.slug ? true : defaultShouldRevalidate)`.

Two scars worth copying:

- A blunt `revalidate(false)` keeps serving the OLD product on product→product
  navigations (same route, new param). Make predicates param-sensitive:
  return `defaultShouldRevalidate` when the identifying param changed.
- One action, per-loader outcomes: a cart badge loader revalidates on cart
  actions (`isAction(CartActions)`) while product/related loaders hold —
  three freshness outcomes in a single commit, decided per loader.

## After an action: what the server decides

The browser sends the action with the ids of the segments the page holds.
Everything after that is decided on the server, while it handles that request:

- **The action** runs there, and its return value is what the call resolves
  with (`await action()`, `useActionState`).
- **Which loaders rerun.** Each group loader's own `revalidate()` answers, with
  the action's `actionResult` and `formData` (above). A loader that holds keeps
  the data the page shows.
- **The browser's caches.** When the response arrives the browser marks its
  history cache and its prefetches stale, unless the action called
  `keepClientCache()` (`/server-actions` → "Client Cache After an Action").
- **A loader that fails on its rerun** reaches your `onError` on the server,
  and in the browser it throws at its read, below.

A form's React state survives an action's revalidation in a group, as on a
`urls()` route: the commit renders into the mounted page instead of remounting
it, so a controlled input keeps what the user typed.

### A loader that fails on its rerun

The action has already run when its loaders rerun, so a loader that throws
there does not undo it. It behaves as on a navigation, on every route (a group
route or a `urls()` route, with or without `loading()`), and whether the
action was called directly or from `<form action>`, `useActionState` or
`useTransition`:

- **The call resolves** with the action's return value.
- **The loader throws in place,** at its `useLoader` read. The nearest
  boundary to the read catches it: your own React error boundary around the
  read, else the `errorBoundary()` around the group's `include()` mount (or
  the route's, in `urls()`), else the router's root error boundary.
- **Everything outside that boundary stays,** with its React state: a form
  next to the failed list keeps what the user typed. Loaders that reran
  without error commit their new data in the same commit.
- **The error is reported**: to your `onError` on the server (phase
  `"loader"`), and in the browser as `revalidationError` on the action's
  `useAction()` state. `error` stays `null` there and `result` holds the
  action's return value, so "saved, but the list could not refresh" reads
  apart from "the save failed".
- **A later rerun that succeeds clears it.** An `errorBoundary()` fallback
  clears on the next action or navigation that reruns the loader without
  error. Your own boundary resets by its own rule: key the reset on data that
  reruns with the loader and is read outside the boundary, so the reset lands
  in the same render as the new data. A reset when the action settles can run
  before React rendered the commit and catch the old failure again.

```tsx
// in the group's "use client" module
function StockPanel() {
  // Reruns with every save and never throws.
  const { data: status } = useLoader(SaveStatusLoader);
  return (
    <StockBoundary resetKey={status.version}>
      <StockList /> {/* useLoader(StockLoader) throws here on a failed rerun */}
    </StockBoundary>
  );
}

function SaveStock({ sku }: { sku: string }) {
  // Kept until the next save starts.
  const { revalidationError } = useAction(saveStock);
  return (
    <form action={saveStock.bind(null, sku)}>
      <button>Save</button>
      {revalidationError != null && (
        <p role="status">Saved. The stock count could not be refreshed.</p>
      )}
    </form>
  );
}
```

`StockBoundary` is an ordinary React error boundary whose
`getDerivedStateFromProps` clears its error when `resetKey` changes. A loader
that throws `notFound()` or `redirect()` is not a failure and keeps its path:
a `redirect()` (a deleted record's page) replaces the route's content and
navigates, and the layouts above keep their instance. A no-JS form post
renders the whole document after the action, so a loader that throws there
behaves as on a page load. Every refetch the router runs for an action
follows the same rule (after several actions at once, after a navigation
during it), and the action that ran it reports the error as its
`revalidationError`; with several actions at once, that is the one whose
refetch covers them all. Not covered yet: an `intercept()`'s loaders, and a
parallel slot's loaders under its own `loading()`, decoded above the slot's
content, so a boundary inside the slot does not see the error.

For a failure the user should see in place of the data without an error
boundary (a flaky upstream, a
rate limit), return it as data instead of throwing, and render it where the
data goes:

```tsx
// stock.loader.ts
export const StockLoader = createLoader(async (ctx) => {
  try {
    return { ok: true as const, stock: await inventory.count(ctx.params.sku) };
  } catch {
    return { ok: false as const, reason: "Stock is unavailable. Try again." };
  }
});

// in the group's "use client" module
function Stock() {
  const { data } = useLoader(StockLoader);
  return data.ok ? (
    <p>{data.stock} in stock</p>
  ) : (
    <p role="status">{data.reason}</p>
  );
}
```

The next action or navigation that reruns the loader replaces the message.

A failure returned as data is an ordinary value, so whatever stores the
loader's value stores it too: a `cache()` on the loader serves it for its TTL,
a `ppr` shell bakes an `ssr: "await"` loader's value, and a prerender stores it
at build time. A thrown error is never stored (a stale entry keeps serving).
To cache the expensive part, cache the call the loader makes (`"use cache"` on
that function: a call that throws stores nothing) and turn the throw into
data in a loader that is not cached itself.

Pinned by dev + production e2e in the router repository (a group, its `urls()`
twin, each with and without `loading()`, and the group under an
`errorBoundary()`), and by `serveShellRequest({ action })` tests whose
`readAction()` reads the call's answer as the browser does: the result and
the `revalidationError`.

## Loaders are full citizens: signals and handles

Everything a DSL loader can do in the server tree works here — the loader body
is server code either way.

**Authority signals.** A loader may call `notFound()` (it throws) or
`throw redirect(url)`:

```ts
import { createLoader, notFound, redirect } from "@rangojs/router";

export const ProductLoader = createLoader(async (ctx) => {
  const moved = LEGACY_SLUGS[ctx.params.slug];
  if (moved) throw redirect(ctx.reverse("shop.product", { slug: moved }));
  if (!(await exists(ctx.params.slug))) notFound(`No "${ctx.params.slug}"`);
  return getProduct(ctx.params.slug);
});
```

On a document load, `notFound()` streams the resolved not-found UI in the
envelope and _opportunistically_ sets a real 404 status — the status write only
wins if the rejection settles before the document Response is constructed (a
fast, pre-fetch existence check usually wins; see `ssr: "await"` below
for the deterministic version). On navigations the 404 UI swaps in with the
URL preserved. A loader `redirect()` is always a client-side navigate — there
is no document-lane 302 from loaders; pre-stream redirect authority belongs to
middleware.

**Handle writes.** `ctx.use(Handle)` from the loader body is the WRITE, with
handler parity — `ctx.use(Meta)({ title })` pushes exactly like a handler
push. Reads moved to `ctx.get(handle)`, gated behind `await ctx.rendered()`.
Delivery follows the race model: pushes that settle before the handler barrier
ride the SSR handle snapshot; later ones stream and apply post-hydration
(document loads) or progressively (navigations). On a `ppr` shell HIT a loader
without `ssr: "await"` never ran during the capture, so its pushes are never in
the shell and always apply client-side. See `/loader` for the full contract.

**Client pushes.** A group has no handlers, so a handle value has two
writers: the group's loaders, and the components that read them. Push from
the loader when the value comes from the loader's data: registered with
`ssr: "await"` it is in the document, and every read of the loader (a
navigation, `load()`, a group refresh) brings the new one. Push with `usePushHandle` beside the
`useLoader` read when the value comes from what the client holds (a draft,
a count, a selection): it shows after the loader's values in the same
segment, so a `Meta` title or a `Breadcrumbs` crumb for the same `href` takes
the client's value while the component pushes it. One worked example of
each, and the rule against pushing one value from both:
[hooks → "Where should a handle value come from?"](../hooks/handle-and-actions.md#in-a-clienturls-group).

## `ssr: "await"` — the SSR-completeness opt-in

By default every loader streams on every render, so nothing a slow loader
produces is _guaranteed_ to be in the SSR'd HTML — data SSRs as the Suspense
fallback, a late handle push applies post-hydration, a late `notFound()` loses
the status race. When the loader feeds something that must exist in the
document — `<head>` meta via a handle, or a real 404 status — flag it:

```ts
path("/product/:slug", ProductPage, { name: "product" }, () => [
  loader(ProductLoader, { ssr: "await" }, () => [
    revalidate(({ currentParams, nextParams, defaultShouldRevalidate }) =>
      currentParams.slug !== nextParams.slug ? defaultShouldRevalidate : false,
    ),
  ]),
  loader(RelatedLoader),   // untouched: still streams behind its boundary
]),
```

The value says what the server render does with the loader: `"stream"` (the
default) streams it, `"await"` awaits it. Document renders await a flagged
loader before first flush (data settled — no fallback
paints; handle pushes beat the barrier snapshot; a thrown `notFound()` is a
deterministic real 404, no warm-up race); client navigations stream exactly as
before. Scoped per loader — the flagged loader awaits only itself, siblings
keep streaming.

Constraints:

- A flagged loader must not `await ctx.rendered()` (or read handles via
  `ctx.get(handle)`, which rendered() gates) — the document render awaits the
  loader _before_ the render barrier resolves, so that wait is a cycle by
  construction. It throws a deadlock error naming the fix.
- `intercept()` loaders reject the flag — intercepts render on client
  navigations only, so a document-render await can never apply.
- Under a `ppr` group route the flag is the bake lane, exactly as on a server
  route (`/ppr` → The loader lane rule).

Every document render that is not a `ppr` shell HIT pays the flagged
loader's latency before first byte — that is the point, but it is a real cost.
On a shell HIT the shell flushes first: a flagged loader whose value has no
promises is served from the shell and does not run (unless the capture marked
it to run: see `/ppr` → On a shell HIT), and one whose value
carries promises runs on every HIT to fill its holes. Keep flagged loaders
fast (existence checks before expensive fetches) and flag the loaders that
need it, not the route.

Pinned end to end by dev + production e2e in the router repository.

**Without JavaScript.** A boundary that is not complete at the first flush
ships its fallback and swaps the content in with a script, which a browser
without JavaScript never runs. That includes a client component a loader's
answer draws under an inline `<Suspense>`: a fast loader's answer usually
makes the first flush, and `ssr: "await"` guarantees the loader's data does. It
does not cover the client component's module: the first document a build's
fresh server renders can still be waiting for it. The dev server matches a
build here: when the shell is ready, it waits for the client components the
payload has named and that are still loading, and for nothing else. On a
document with an `ssr: "await"` loader, a part React finishes a moment after the
shell, such as a `useActionState` form (React suspends it once to encode its
action), is in the first flush too: the router gives React up to three more
turns before it, and none when the document is already complete.

## `prefetch: false` — keep a loader out of prefetches

A `<Link>` prefetch of a group route runs its loaders. Flag the expensive one
`prefetch: false` and every prefetch skips it. Flag it `prefetch: "intent"`
and only a viewport or render prefetch skips it: a hover prefetch, and
`useRouter().prefetch()`, is intent to click, runs it, and the click sends
no fill for it (`/loader` → "`prefetch: false`").

```tsx
path("/product/:slug", ProductPage, { name: "product" }, () => [
  loader(PriceLoader),
  loader(RelatedLoader, { prefetch: "intent" }), // kept out of viewport prefetches
  loader(ReviewsLoader, { prefetch: false }), // kept out of every prefetch
  loading(<ProductSkeleton />),
]),
```

A click inside the group still shows the destination at once. With a
prefetch received, the URL and the other loaders' data move with the click
too, `useOutlet().pending` ends with that commit, and one follow-up request
(the fill) runs only the loaders it skipped. Read the flagged loader inside its
own `<Suspense>` to show the page and that fallback at once; with no boundary
React holds the page being left until the fill answers, as it would with no
prefetch. Same rules as on a server route (`/loader` → "`prefetch: false`"):
the flag skips a loader in a prefetch only when the loader is new to the page.
A loader already on screen is never deferred: if its revalidation (its
`revalidate()` or the default) re-runs it, it runs in the prefetch with the
rest of the destination; otherwise it is held. A same-route click
(`/product/a` to `/product/b`) is the familiar case.

- A group `layout()` loader is on screen on every route of its layout: a
  prefetch between two of them defers nothing for it (its `revalidate()`
  decides, and with no rule it is held), and a prefetch that enters the
  layout defers it.
- A flagged `loader()` on a server layout above the group is deferred while
  that layout is new to the page (entering the group from outside).
- `loading()` in `clientUrls()` takes no options, and a flagged `loading()`
  on a server layout above the group defers nothing for the group's routes.
- On an `intercept()` loader the flag works as in `urls()`: an in-group
  prefetch of the intercept's target defers it, and the click opens the
  modal at once with one fill for it; a hover's runs a loader marked
  `"intent"`.
- With `ssr: "await"` on a `ppr` group route the flag works as on a server
  route: deferred unless the prefetch serves the loader from a pin of a
  document-captured shell (`/ppr` → "`prefetch: false` on a `ppr` route").
- Test it with `serveShellRequest` in the Flight project: mount the module
  itself, and `rangoUseClientTransform()` installs the group's projection
  (`/testing` → `serve-shell-request.md`, "`clientUrls()` routes"). It also
  registers the group's `revalidate()` predicates, so the server runs them
  there as in your app.

## Intercepts

```tsx
export default clientUrls(({ path, intercept, loader, loading }) => [
  path("/items", ItemsIndex, { name: "index" }),
  path("/items/:id", ItemDetail, { name: "detail" }),
  intercept("@modal", ".detail", ItemModal, () => [
    loader(ItemLoader),
    loading(<ModalSkeleton />),
  ]),
]);
```

Compared to the server `intercept()` (`/intercept`): the target must be a
dot-local NAMED route in the same definition, there is no `when` selector and
no middleware, and the use callback accepts `loader()`/`loading()` only —
every field must be JSON-projectable. Scoping is module-local: only
navigations originating inside this `clientUrls()` group render the intercept;
a hard load of the target URL renders the full route.

A click to a group route that an intercept may take from the page on screen
(any server `intercept()` above the page, or the group's own) waits for the
server instead of drawing the destination, so the modal opens over the page
without a flash. A server `intercept()` whose `when` reads only `from`
(`({ from }) => from.routeName === "chat"`) is decided per page: the pages it
rejects keep the instant frame. One that reads `to` keeps every page's
clicks to the target waiting.

## Pitfalls

- **Duplicate patterns or names throw** at definition time, per definition.
- **`layout()` with no `path()` inside throws** — a client layout exists only
  to wrap routes.
- **`loading()` vs inline Suspense:** same-route navigations hold previous
  content by default, for SEARCH changes (filters, tabs) and PARAM changes
  alike — group route segments are keyed by the group (`cg:<group>`,
  `segment-system.tsx`), not by route id + params, so the mounted instance
  reconciles instead of remounting. The canonical commit runs in a
  `startTransition` when no new segments mount, and the wrapping layout sees
  `useOutlet().pending === true` for the held window; a route-level
  `loading()` does not re-flash there. Across different routes, a `layout()`
  keeps its instance while the navigation stays under it, and its own
  `layout()` loaders keep their data on the optimistic frame (a cart count does
  not suspend), and in the canonical commit when their `revalidate()` holds
  them; only the destination's loaders and those of layouts it mounts anew
  wait for the server. `transition()` is not needed for the
  hold; it adds the view-transition animation. Inline `<Suspense>` above each
  `useLoader` read is still the finer-grained tool when different reads on
  one route should wait independently.
- **Parameterized mounts.** A group under `include("/:locale", ...)`,
  `include("/:locale?", ...)` or `include("/:accountId/:projectId", ...)`
  presents at the click like one under a literal mount, and `useParams()` in
  the destination carries the mount's params. A click that changes a mount
  param (`/en/...` to `/de/...`) is another instance of the include: no
  optimistic frame, a plain navigation. The group's intercepts open only from
  one of its routes in the same mount instance. A URL the server routes
  elsewhere (a root route that a group `/:slug` under `/:locale?` also
  matches) never renders as a group route: the server ships the competing
  routes with the group.
- **Two parallel loaders with equal latency look "SSR'd" together.** Loaders
  kick off in parallel, so awaiting one (`ssr: "await"`) gives
  same-or-faster siblings time to settle coincidentally. Do not read "it was
  in the HTML once" as a guarantee — only the flagged loader is guaranteed.
- **Hook semantics shift inside a group.** `usePathname` is ABSOLUTE (mount
  included) — never compare it to your own `path()` patterns; build local
  links with `useReverse(routes)` from the group's `.gen.ts`: it composes the
  mount and fills its params. `useHref()` (`groupHref("/items/1")`) and a
  relative `useRouter().push("cart")` also fill `:param` mount segments from
  the current params (a missing one throws, or rejects the push), but append
  the rest unchecked. `push("/x")` stays
  app-absolute by design (never auto-prefixed). `useSearchParams` carries REAL
  values during SSR (live request seeds the SSR store; on ppr routes the
  capture/resume renders seed the shell key's own sorted search — search is
  part of shell identity, so static-part reads are legal).
  `useNavigation`/`useLinkStatus` report the canonical nav (while the frame
  shows, `useNavigation()` is `state: "loading"` with `location` the
  committed URL, even though the URL hooks already report the frame's
  destination), but a reader inside optimistically-swapped content (destination WITH `loading()`)
  unmounts at click — put status readers in surviving chrome. Errors: wrap
  throwers in the client `ErrorBoundary`; `useFetchLoader` works unchanged
  (route-independent lane; `revalidate()` deliberately not consulted).
  Pinned in the router repo's client-urls hook-probe e2e.
- **An action called on the optimistic frame runs against the committed
  page.** The destination mounts at the click, before the navigation
  commits, so an action its mount effect calls is sent from the page the URL
  bar still shows: the server runs it with that page's request context
  (`ctx.url`, `ctx.params`, its middleware) and re-renders that page, not
  the destination. Nothing of that render reaches the destination, and a
  write still refreshes the destination once it commits (unless the action
  called `keepClientCache()`). Pass what the action needs as arguments
  instead of reading the request's URL or params. A link prefetched before
  the click (the production default, `viewport`) usually commits before the
  effect runs.
- **Location state follows the same split as the route hooks.** Inside the
  optimistic branch (the destination and the group's client layouts)
  `useLocationState` reads the state the navigation carries (`<Link state>`,
  `router.push(url, { state })`) from the first optimistic render, before the
  server answers: a product page can show the name its link carried while
  its loader streams. Chrome outside the group, and content a navigation
  keeps on screen (a same-route navigation, a destination that suspends with
  no boundary), keep the committed entry's state until the canonical commit.
  State a redirect carries arrives with that commit (an action's
  `setLocationState` without a redirect is applied when its response
  arrives), and a navigation that is superseded or cancelled leaves none
  behind. A `flash` slot read in the branch is cleared from history once the
  navigation commits, not before. In the branch the value is the object the
  navigation passed; from the commit on it is the entry's copy (a structured
  clone), so an object-valued slot is a new, equal object at that point.
  Do not key an effect on its identity across the two.
- **Back returns to where the page was left.** The frame replaces a long
  page before the server answers, and the browser shortens the scroll to
  fit it; with `<Html.ScrollRestoration>` mounted, the router keeps the
  position the page had just before the frame, so Back lands there, and a
  frame given up with no commit (a click elsewhere, `refresh()`) shows the
  page where it was. Without `<Html.ScrollRestoration>` the browser keeps
  scroll and records the shortened position.
- **Editing the module in dev:** projections refresh via HMR discovery; if a
  route-shape edit ever serves stale routes, restart dev — and if you are
  developing the router itself, rebuild the router dist before `pnpm dev`
  (the discovery machinery ships compiled).

## Reference app

The router repository (not shipped in this package) carries a canonical
consumer at `tests/vite-rsc-demo/src/urls/client-shop.client.tsx`: layout +
index + product routes, param-sensitive predicates, action-scoped cart
revalidation, loader-thrown `notFound()`/`redirect()`, loader-written
Meta/Breadcrumbs, viewport prefetch on cards, and the `ssr: "await"`
fixtures — with e2e suites next to it pinning each contract in dev and
production. The sections above are self-contained; the app is corroboration,
not required reading.
