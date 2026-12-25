---
name: intercept
description: Define intercept routes for modals, slide-overs, and soft navigation patterns in @rangojs/router. Use when opening a route as a modal/overlay on top of the current page while keeping the URL shareable, asking "how do I show this page in a modal", or reading the address of the page under an open modal (useInterceptSource).
argument-hint: [@slot-name] [route-to-intercept]
---

# Intercept Routes

Intercept routes render a different component during soft navigation (client-side) while preserving the background route. Hard navigation (direct URL) shows the full page.

`intercept(slot, routeName, handler, config?, use?)`:

- `slot` — the `@name` slot the intercept renders into; the layout places it
  with `<ParallelOutlet name="@modal" />`.
- `routeName` — the target route. A dot prefix (`".product"`) resolves inside
  the current `include()` scope; a bare name (`"product"`) is the global route
  name. Declare the intercept in a layout that wraps the target route — the
  router finds intercepts by walking up the target route's own layout chain.
- `handler` — the component or handler rendered in the slot.
- `config` — optional `{ when }` (see "Conditional Intercept"); pass the `use`
  callback as the 4th argument when there is no config.

## Not this skill if…

- You want a slot that ALWAYS renders alongside the page (sidebar, multi-column
  layout) — that is a permanent `parallel()` slot: see `/parallel`.
- You want the same component regardless of soft vs hard navigation —
  intercepts only swap on soft navigation; see `/parallel`.

## Basic Intercept

```typescript
import { urls } from "@rangojs/router";
import { Outlet, ParallelOutlet } from "@rangojs/router/client";

function ShopLayout() {
  return (
    <div className="shop">
      <Outlet />
      <ParallelOutlet name="@modal" />
    </div>
  );
}

export const urlpatterns = urls(({ path, layout, intercept, loader, loading }) => [
  layout(<ShopLayout />, () => [
    // Intercept product detail - shows modal during soft navigation
    intercept(
      "@modal",              // Slot name
      "product",             // Route name to intercept
      <ProductModal />,      // Modal component
      () => [
        loader(ProductLoader),
        loading(<ProductModalSkeleton />),
      ]
    ),

    // Normal routes
    path("/shop", ShopIndex, { name: "index" }),
    path("/shop/product/:slug", ProductPage, { name: "product" }),
  ]),
]);
```

## Navigation Behavior

| Navigation Type                                       | What Renders                                         |
| ----------------------------------------------------- | ---------------------------------------------------- |
| Click link `/shop/product/abc`                        | `<ProductModal />` in `@modal`, background preserved |
| Direct URL `/shop/product/abc`, or a reload           | Full `<ProductPage />` page                          |
| `router.refresh()`, or another tab's action           | Full `<ProductPage />` page, as a reload             |
| Link inside the intercept to another intercepted URL  | That intercept, over the same source page            |
| Link inside it that changes only the search           | The intercept at that URL, over the same source page |
| Link inside it to its own URL, path and search        | Full `<ProductPage />` page                          |
| Back from the open intercept                          | The intercept closes; the source page stays          |
| Back/Forward onto the intercept's entry               | The intercept over its source page                   |
| The same, uncached, from a page other than the source | Full `<ProductPage />` page, as a document load      |
| The same, fetched, when no intercept takes it now     | Full `<ProductPage />` page, in the same document    |

Only a client navigation from the source page shows an intercept. Back/Forward
restores an intercept's entry from the history cache (`initBrowserApp`'s
`storeOptions.cacheSize`, 20 by default), or fetches it when its source page is
on screen. From any other page (after a reload, or once the entry was evicted)
it costs a full page load, from the top, which drops `clearOnReload` location
state like any document load, and the entry is a full page from then on. A
fetched entry the server now answers with the full page (the intercept's
`when` no longer selects it) is a full page from then on too. In
dev, an edit that changes the app version clears the history cache, so the
next Back/Forward onto an intercept entry takes that path.

An intercept is a page in the middle of a navigation. A refresh reloads its
URL, so `router.refresh()` with the intercept open, and the refresh another
tab's action triggers, render the full page, as a document load does. The
entry is a full page from then on.

A server action on `/shop` that calls `redirect("/shop/product/abc")` opens the
intercept too, and so does a link from `/shop` to a route that redirects
there. The page under it is the browser's copy, as on a link click: it
keeps its last render, so it shows its pre-action data until the intercept
closes. An action submitted from inside an open intercept leaves that page the
same way.

## Reading the Page Under the Intercept

While an intercept is open, the address bar, `usePathname()` and
`useNavigation().location` show the intercept's URL, and the page under it
stays on screen. `useInterceptSource()` gives that page's own address: its
path, search and hash, or `null` when the page on screen shows no intercept.
A page that reads its own loaders or reacts to the address tells "a modal is
open over me" from "I was left" by it:

```tsx
"use client";
import { useInterceptSource, usePathname } from "@rangojs/router/client";

export function ShopChrome() {
  const pathname = usePathname(); // "/shop/product/abc" while the modal is open
  const source = useInterceptSource(); // "/shop?sort=new" while it is open, else null
  const page = source ?? pathname; // the page this chrome belongs to
  return <ShopTabs active={page} dimmed={source !== null} />;
}
```

| On screen                                                 | `usePathname()`       | `useInterceptSource()` |
| --------------------------------------------------------- | --------------------- | ---------------------- |
| `/shop`, no intercept                                     | `"/shop"`             | `null`                 |
| Link to `/shop/product/abc`: the intercept over `/shop`   | `"/shop/product/abc"` | `"/shop"`              |
| Link inside it to `/shop/product/xyz`: the next intercept | `"/shop/product/xyz"` | `"/shop"` (same page)  |
| Back/Forward onto an intercept's entry                    | the entry's URL       | the entry's page       |
| The same, answered with the full page (see above)         | the entry's URL       | `null` (full page)     |
| Back out of the intercept                                 | `"/shop"`             | `null`                 |
| A reload, `router.refresh()` or a direct visit at its URL | `"/shop/product/abc"` | `null` (full page)     |
| A failed navigation or fill, or an unhandled lost action  | the URL history is on | `null`                 |

The last row's error boundary replaces the whole page, the page under the
intercept included. "Fill" is a `prefetch: false` loader's follow-up request.
A "lost action" is one whose request or answer was lost on the network. When
the code that called it catches the error, the intercept stays open and
nothing in the table changes (`/server-actions`, "A lost connection").

It changes with `usePathname()`, in the commit that brings the page it
describes: a held navigation keeps the value of the page on screen, and the
commit that moves the address to the intercept's URL carries the source with
it, before the intercept's own segment has streamed or drawn. It is a string,
so a reader renders only when the address under the intercept changes: other
navigations, loader data and handle values do not render it. Inside an
optimistically rendered `clientUrls()` destination it reads `null`: no
intercept takes that destination. Tested with `renderRoute`'s
`router.navigate(url, { intercept: true })` (`/testing`).

## Intercept with Layout

Wrap intercept content in a modal layout. The layout renders the intercept
content through `<Outlet />` (not a `children` prop):

```typescript
intercept(
  "@modal",
  "product",
  <ProductModalContent />,
  () => [
    layout(<ModalWrapper />),  // Wraps the modal content via <Outlet />
    loader(ProductLoader),
    loading(<ProductModalSkeleton />),
  ]
)
```

Only the first `layout()` in an intercept's `use()` is applied. It is modal
chrome only: a `layout(Chrome, () => [...])` with its own `use()` items throws.
Attach loaders and the rest to the intercept itself.

## Middleware and an Intercept

An intercept has no middleware of its own. The target route's middleware runs
for the modal on every request that renders it, a `cache()` hit and a
`Prerender()` target included. The chain for an intercept request is:

```
global mw (router.use) -> route mw (the target route's middleware()) -> intercept loaders + handler
```

The intercept's loaders are started before its handler is called, so they run
in parallel with it. If route middleware returns a `Response` (e.g. a
redirect), the request stops there, the modal with it.

```typescript
path("/product/:id", ProductPage, { name: "product" }, () => [
  middleware(async (ctx, next) => {
    // Runs for the full page and for the modal
    ctx.set(Viewer, await getViewer(ctx.request));
    await next();
  }),
]),
intercept("@modal", "product", <ProductModal />, () => [
  loader(ProductLoader), // ctx.get(Viewer) is set here
]),
```

`middleware()` in an intercept's `use()`, or in its handler's `.use`, throws
when the routes are defined: move it to the route's `middleware()`, or do the
work in the intercept's loader.

The intercept handler and its loaders read the context variables global and
route middleware set.

Handler/layout `ctx.set()` data follows the same rule as elsewhere:
intercepts see data produced in the current render pass, but partial
action revalidation only recomputes segments that actually revalidate.
If an intercept depends on data established by an outer layout/handler,
revalidate that outer segment too or reload/guard the data inside the
intercept.

### Revalidating an Intercept

An intercept has no segment-level `revalidate()`. Its handler and layout
re-render every time the intercept resolves live — each intercepted
navigation, and each action submitted while the modal is open. When the
segment cache or a prerendered intercept variant serves the modal, the stored
handler output is reused and only the loaders run. Each loader decides for
itself through its own `revalidate()`, with the normal loader defaults: an
action from the modal re-runs only the loaders whose predicate says so, and
the modal keeps the data of the others, as it does on a link to another
intercepted route that reads the same loader. In `clientUrls()` the predicate
runs on the server too (`/client-urls`).

The page under an intercept does not re-render while the intercept is on
screen. An action that settles after the intercept opened (one sent from the
page underneath just before the user opened it) is followed up by a background
refetch of the intercept from its source: the layouts and the intercept show
the write. The page underneath keeps its data until the user leaves the
intercept. Leaving it with Back revalidates that page as stale (the
action marked the history cache stale): loaders that opt in with
`revalidate(({ stale }) => stale)` re-run. Going Back or Forward out of the
intercept while an action from it is in flight does not abort the action:
`useAction()` gets its result, and the page underneath gets the background
revalidation (`/server-actions`, "When the user navigates while the action
runs").

A `revalidate()` placed directly in the intercept's `use()` (or returned from
its handler's `.use`) throws at definition time. Attach it to the loader:

```typescript
// Throws: revalidate() is not valid inside intercept("@modal", "product") use()
intercept("@modal", "product", <ProductModal />, () => [
  revalidate(false),
  loader(ProductLoader),
]);

// Correct: the loader owns the decision
intercept("@modal", "product", <ProductModal />, () => [
  loader(ProductLoader, () => [revalidate(false)]),
]);
```

### Revalidation Contracts for Intercept Dependencies

When an outer layout produces `ctx.set()` data that the intercept reads, the
producer is the side that needs a contract: outer layouts are skipped during
partial action revalidation unless they opt in. The intercept side needs none
by default — its handler re-renders on every action while the modal is open,
and its loaders re-run after every action. If you narrow an intercept loader
with its own `revalidate()`, compose the producer's contract into it so the
two stay in step:

```typescript
import type { Revalidate } from "@rangojs/router";
import * as ProductActions from "./actions/product";

export const revalidateProductShell: Revalidate = (ctx) =>
  ctx.stale || ctx.isAction(ProductActions) || undefined;

layout(ProductLayout, () => [
  revalidate(revalidateProductShell), // producer reruns
  intercept("@modal", "product", <ProductModal />, () => [
    loader(ProductLoader, () => [
      revalidate(revalidateProductShell), // reruns with the producer
      revalidate(false), // otherwise keep the loaded data
    ]),
  ]),
]);
```

Compose multiple contracts if the intercept depends on multiple upstream
domains.

Helper handoff style keeps intercept trees terse:

```typescript
import { revalidate } from "@rangojs/router";

export const revalidateProduct = () => [
  revalidate(revalidateProductShell),
];

layout(ProductLayout, () => [
  revalidateProduct(),
  intercept("@modal", "product", <ProductModal />, () => [
    loader(ProductLoader, () => [revalidateProduct(), revalidate(false)]),
  ]),
]);
```

## Conditional Intercept with the `when` config

Only intercept based on navigation context. `when` goes in the config object
(4th argument); the use-items then move to the 5th-argument callback. The
config type is not exported — pass an object literal.

```typescript
intercept(
  "@modal",
  "product",
  <ProductModal />,
  // Only intercept when coming from a different section
  { when: ({ from }) => !from.url.pathname.startsWith("/shop/product/") },
  () => [
    loader(ProductLoader),
  ]
)
```

`when` is a synchronous match-time selector that runs on the server. It
receives `from` and `to` (the destination), each `{ url, params, routeName }`
— the shape `transition({ when })` sees, without `state`, because history
state never reaches the server — plus `segments` (the client's current
segment path and ids), `request`, and `env`. `from` is the page the
navigation leaves, except while an intercept is open: then it is the
intercept's source page, the page under the modal (`match-api.ts`,
`navigation-snapshot.ts` `effectiveFromUrl`). Opening `/item/1` as a modal
over `/list/open` and then navigating to `/item/2` from inside the modal
gives `from.url.pathname === "/list/open"`, not `/item/1`. That differs from
`transition({ when })`'s `from`, which is always the committed location on
screen. `routeName` is set for named routes only. Pass an array of predicates
for AND logic (all must return true). Omit `when` entirely and the intercept
always activates. A selector that throws does not intercept: the full page
renders and the error is logged with the route name.

When the target is a `clientUrls()` route, a click to it draws the
destination at once unless an intercept may take it from the page on screen.
Write the `when` from `from` alone (`({ from }) => from.routeName ===
"chat"`) and the pages it rejects keep that instant frame: each page render
also calls the selector with only `from` set, the page as the origin of its
next navigation, and a `false` there drops the target from that page's list.
A selector that reads `to`, `request`, `env` or `segments` is not decided
there and keeps the target listed on every page under its layout, so its
links wait for the server. That extra call ignores what the selector
returns otherwise, never logs, and does not replace the navigation's own
`when` evaluation.

A server action from an open intercept re-renders that intercept, the one
whose slot the page holds, and opens no other intercept that targets the
route. Its `when` is not evaluated again, so the intercept stays open after
the action even when its `when` would now reject. The page can hold the slots
of more than one of the route's intercepts: two intercepts on one layout that
fill the same slot share it, and a `parallel()` of an intercept's slot name
holds that slot whether or not an intercept is open there. Whether they are
declared for the route's name or its local name inside `include()`, the
action sets aside the intercepts whose slot a `parallel()` fills on their
layout and renders the one that is left, its `when` not evaluated. When
several are left (the same-slot pair), the action evaluates their `when`
again, with `from` the intercept's source page, and the first that passes
renders; when none passes, the first of them renders. When a `parallel()`
fills every held slot, that rule applies to all of them.

`when` selects an intercept; it does not authorize one. An action request
that names an intercept's slot renders that intercept without its `when`,
and a navigation request can claim any source page. Guard data in the target
route's middleware, which runs for every intercept render, or in the
intercept's loaders.

The server learns `from` from the `X-RSC-Router-Client-Path` header, which the
rango client sends on every navigation. A partial request without it falls
back to `Referer`, and only when that `Referer` is on the request's own origin
(scheme, host and port). A request with no usable navigation context is not
intercepted: it gets the full page.

### `prefetch: false` on an intercept's loaders

`loader(Def, { prefetch: false })` inside `intercept()` keeps that loader out
of every prefetch of the target from the source page. `{ prefetch: "intent" }`
keeps it out of viewport and render prefetches only: a hover prefetch runs
it, and when every flagged loader of the modal is `"intent"` its click opens
the modal complete with no fill:

```typescript
intercept("@modal", "product", <ProductModal />, () => [
  loader(ProductLoader),
  loader(PhotosLoader, { prefetch: "intent" }), // skipped in a viewport prefetch, runs on hover
  loader(ReviewsLoader, { prefetch: false }), // skipped in every prefetch
  loading(<ModalSkeleton />),
]);
```

The click that adopts the prefetch opens the modal at once over the page, with
its `loading()` while one fill request, sent from the source page, runs the
flagged loader. The page under the modal is not re-rendered or remounted.
Without `loading()` the slot shows nothing until the fill answers, as a plain
click shows nothing until its response. The modal's loaders resolve together,
so its `loading()` shows until the last one arrives. A handler that reads the
flagged loader with `ctx.use()` before its first `await` (or one with no
`loading()`) gets it run in the prefetch instead: one run, no fill for it.
A `prefetch` option on `loading()` inside `intercept()` defers nothing.

A prefetch of a route an intercept targets, or one sent from such a route, is
stored per source page, whether or not the intercept applies from that page
(`rsc-rendering.ts` `x-rsc-prefetch-scope: source`, set from
`MatchResult.interceptTargeted`). A full page prefetched from a page where
`when` is false never serves a click from a page where it is true. Other
prefetches keep one shared entry, unless a `revalidate()` that read the source
page kept a segment (`MatchResult.sourceHeld`, same header).

```typescript
// Intercept only when opened from the shop index
intercept("@modal", "product", <ProductModal />, {
  when: ({ from }) => from.routeName === "index",
})
```

```typescript
intercept(
  "@modal",
  "product",
  <ProductModal />,
  {
    when: [
      ({ from }) => from.url.pathname.startsWith("/shop"),
      ({ to }) => to.params.slug !== "featured",
    ],
  },
  () => [
    loader(ProductLoader),
  ]
)
```

## Multiple Loaders in Intercept

```typescript
intercept(
  "@modal",
  "product",
  <ProductModal />,
  () => [
    loader(ProductLoader, () => [cache()]),
    loader(ProductCartLoader, () => [revalidate(true)]),
    loader(RecommendationsLoader),
  ]
)
```

## What an Intercept's `use()` Accepts

An intercept's `use()` (and its handler's `.use`) accepts:

- `loader()`, with its own `revalidate()` and `cache()` inside it
- `loading()`
- `layout(Chrome)`: the modal chrome, without `use()` items of its own
- `route`, the item type a `path()` call produces
- `transition()`

Everything else throws at definition time with a pointer to where it goes:
`middleware()` onto the target route, `revalidate()` onto the loader,
`errorBoundary()` / `notFoundBoundary()` onto the enclosing layout (see
below), and `cache()` onto the target route.

## Caching an Intercept

To cache a modal, put `cache()` on the target route (or a layout above it).
An intercept navigation is cached under that scope with its own `intercept:`
key, so it never collides with the full-page render of the same URL. The key
names the intercept the navigation selected, so two intercepts that target one
route with different `when()` conditions each keep their own record. Both
hold under a `cache({ key })` too: the `key()` replaces the URL part of the
key, never the request kind, so a document request and a plain navigation
never read an intercept's record (see `/caching`). For finer control, use
`"use cache"` in the intercept handler, or cache the intercept's loader:
`loader(ProductLoader, () => [cache()])`.

## Errors in an Intercept

An intercept has no boundary of its own. When the intercept's handler or one
of its loaders throws, or calls `notFound()`, the modal slot renders the
`errorBoundary()` / `notFoundBoundary()` of the layout or path that declares the
intercept, or the nearest ancestor that has one. That holds when the declaring
layout has no routes of its own, too: the lookup continues at the layout that
holds it and that layout's ancestors. The intercepted route's own
boundaries are not consulted: the modal renders in the declaring layout's slot,
not in the route. On a handler error the modal layout and the background page
stay mounted, and the status is 500 / 404. A thrown `Response` (`redirect()`)
still short-circuits the navigation.

With `loading()`, an async handler streams after the response has started, so
its rejection is not caught on the server. Wrap the modal layout's `<Outlet />`
in a client error boundary.

An `errorBoundary()` or `notFoundBoundary()` placed directly in the intercept's
`use()` (or returned from its handler's `.use`) throws at definition time. Put
it on the enclosing layout:

```typescript
// Throws: errorBoundary() is not valid inside intercept("@modal", "product") use()
intercept("@modal", "product", <ProductModal />, () => [
  loader(ProductLoader),
  errorBoundary(<ModalError />),
]);

// Correct: the declaring layout's boundaries handle the intercept's handler and loaders
layout(<ShopLayout />, () => [
  errorBoundary(<ShopError />),
  notFoundBoundary(<ProductNotFound />),
  intercept("@modal", "product", <ProductModal />, () => [
    loader(ProductLoader),
  ]),
]);
```

## Closing the Modal

Use navigation to close:

```typescript
"use client";
import { Outlet, useRouter } from "@rangojs/router/client";

// Used as the intercept's layout: layout(<ModalWrapper />)
export function ModalWrapper() {
  const router = useRouter();

  return (
    <div className="modal-overlay" onClick={() => router.back()}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <button onClick={() => router.back()}>Close</button>
        <Outlet />
      </div>
    </div>
  );
}
```

## Interaction with View Transitions

A layout that owns the `@modal` slot can also configure `transition()` for page
fades — opening a modal does **not** fire the layout's view transition. Rango
narrows the layout's `<ViewTransition>` wrap to the layout's default outlet
content, so `<ParallelOutlet />` (the slot where the modal mounts) is a sibling
of the wrap, not inside its subtree. Form actions submitted from inside an open
modal also commit without firing the underlying layout's transition, and the
modal subtree identity is preserved across revalidation (no remount,
`useActionState` survives). Closing the modal restores the page without a
stray transition.

For a modal-only morph (e.g. when intercepted URLs change while the modal
stays open), use an element-level React `<ViewTransition>` inside the modal
component — `transition()` accepted on `intercept()` via the DSL is not
applied to slot rendering today.

Caveat: route-level `transition()` wraps the route component itself, so a
`<ParallelOutlet />` rendered directly inside that route component would still
be inside the route's VT subtree. Mount the slot in a layout instead when you
combine intercept modals with route-level transitions.

See [skills/view-transitions](../view-transitions/SKILL.md) for the full
contract and direction-aware examples.

## Interaction with Prerender

When the target route of an intercept uses `Prerender`, the intercept handler is
also resolved at build time and stored in an intercept variant next to the
route's own pre-rendered page. The variant holds what an intercept navigation
renders: the layouts above the route and the intercept, not the route's page.
This means intercept navigations to pre-rendered routes are served from the
prerender store without executing handler code at runtime.

```typescript
// The detail route is pre-rendered
export const ProductDetail = Prerender(
  async () => [{ slug: "shoes" }, { slug: "jacket" }],
  async (ctx) => <ProductPage slug={ctx.params.slug} />,
);

// urls.tsx
layout(ShopLayout, () => [
  path("/:slug", ProductDetail, { name: "detail" }, () => [
    loader(ProductLoader),
  ]),

  // This intercept is also pre-rendered at build time
  intercept(
    "@modal",
    ".detail",
    <ProductModal />,
    { when: ({ from }) => from.url.pathname.startsWith("/shop") },
    () => [loader(ProductLoader)],
  ),
])
```

Build-time behavior:

- The intercept handler (`<ProductModal />`) is resolved with BuildContext
- Result is stored under the key `"detail/paramHash/i"` (intercept variant)
- `when` config conditions are skipped at build time (all intercepts pre-rendered unconditionally)
- `when` is still evaluated at runtime by the intercept-resolution middleware,
  and a navigation shows only the intercept it selected
- Two intercepts on one layout that fill the same slot are not pre-rendered:
  they render live

Runtime behavior:

- Intercept navigation: prerender store serves the `/i` variant (frozen handler + fresh loaders). A layout the client holds (`ShopLayout`) stays as it is on screen, as on a live intercept, unless its `revalidate()` asks for it
- Direct navigation: prerender store serves the main variant (full page)
- If no intercept prerender entry exists, or it lacks the selected intercept, falls through to live intercept resolution

Loaders inside the intercept always run fresh at request time, same as regular
pre-rendered routes.

During action-driven partial revalidation, this same partial rule applies:
refreshing the intercept does not implicitly rebuild non-revalidated outer
segments.

## Complete Example

```typescript
// components/shop-layout.tsx
import { Outlet, ParallelOutlet } from "@rangojs/router/client";

export function ShopLayout() {
  return (
    <div className="shop">
      <ParallelOutlet name="@promoBanner" />
      <main>
        <Outlet />
      </main>
      <ParallelOutlet name="@modal" />
    </div>
  );
}

// components/modal-wrapper.tsx (see "Closing the Modal" for a closable version)
import { Outlet } from "@rangojs/router/client";

export function ModalWrapper() {
  return (
    <div className="modal-overlay">
      <div className="modal">
        <Outlet />
      </div>
    </div>
  );
}

// urls/shop.tsx — mounted with include("/shop", shopPatterns, { name: "shop" })
import { urls } from "@rangojs/router";
import { ShopLayout } from "../components/shop-layout";
import { ModalWrapper } from "../components/modal-wrapper";

export const shopPatterns = urls(({
  path,
  layout,
  parallel,
  intercept,
  loader,
  loading,
  cache,
}) => [
  layout(<ShopLayout />, () => [
    parallel({
      "@promoBanner": () => <PromoBanner />,
    }),

    // Intercept product detail into modal
    intercept(
      "@modal",
      ".product", // dot-local: resolves to "shop.product" in this include
      <ProductModalContent />,
      { when: ({ from }) => !from.url.pathname.startsWith("/shop/product/") },
      () => [
        layout(<ModalWrapper />),
        loading(<ProductModalSkeleton />),
        loader(ProductLoader, () => [cache()]),
        loader(RecommendationsLoader),
      ]
    ),

    // Normal routes
    path("/", ShopIndex, { name: "index" }),
    path("/product/:slug", ProductPage, { name: "product" }, () => [
      loader(ProductLoader),
      loading(<ProductPageSkeleton />),
    ]),
  ]),
]);
```

## Handler-attached `.use`

Intercept handlers can carry their own loaders, loading state, and even nested `layout`/`route` defaults via `.use` — useful for self-contained modal components that travel with their own data and chrome. (Conditional activation is set via the `when` config on the mount-site `intercept()` call, not inside `.use`; boundaries go on the enclosing layout, see [Errors in an Intercept](#errors-in-an-intercept).)

```typescript
import { layout, loader, loading, type Handler } from "@rangojs/router";

const QuickViewModal: Handler = async (ctx) => {
  const product = await ctx.use(ProductLoader);
  return <QuickView product={product} />;
};
QuickViewModal.use = () => [
  loader(ProductLoader),
  loading(<QuickViewSkeleton />),
  layout(<ModalChrome />), // ModalChrome renders <Outlet />
];

intercept("@modal", "product", QuickViewModal);
```

Explicit `use()` at the mount site merges with `handler.use` (handler defaults first, explicit second). See [skills/handler-use](../handler-use/SKILL.md) for merge order and the per-mount-site allowed-types table.
