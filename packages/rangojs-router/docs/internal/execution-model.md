# Execution Model

This is the canonical runtime contract for `@rangojs/router`.

Use this document as the source of truth for request flow, middleware scope,
segment recomputation, and context visibility.

Guarantees are tagged with the `e2e/semantic-matrix.test.ts` row id that
pins them (`[S1]`...`[W1]`). A semantic change must update the guarantee,
its row, and this pairing together.

## Terminology

- Full render pass: a complete render of the active tree (initial request,
  full HTML rerender, prerender build pass).
- Partial revalidation: action-driven recomputation of only selected segments.
- Global middleware: `router.use(...)` middleware.
- Route middleware: `middleware(...)` defined in `urls()` trees.
- Action execution phase: server action runs and may mutate cookies/headers/context.
- Revalidation phase: render step after action execution.
- Orphan layout: `layout(...)` nested under a `path(...)` use callback.
- Parallel slot: `parallel({ "@slot": ... })` segment rendered in a named outlet.

## Flow Overview

### 1) Normal request (no action)

```text
global middleware
  -> route middleware
    -> layout / handler / orphan / parallel / loaders
```

### 2) JS action request

```text
global middleware
  -> action executes
  -> route middleware wraps revalidation render
    -> revalidated layout / handler / orphan / parallel / loaders
```

### 3) PE form POST (no JS)

```text
global middleware
  -> action executes
  -> route middleware wraps full rerender
    -> HTML response
```

A progressive-enhancement action returns a full HTML document response, not a
Flight stream. Pinned by the `[P1]` semantic matrix row.

A thrown action's error boundary is matched before route middleware and
rendered inside it, in both flows: route middleware wraps the error render as
it wraps the rerender, so the boundary reads its `ctx.set()` values and the
response carries its headers. JS keeps the match in the continuation's
`errorBoundary` (`rsc/server-action.ts`), PE in the outcome's `failure`
(`rsc/progressive-enhancement.ts`). A no-JS form body that does not parse
takes the same path. Pinned by `[A3]`.

### 4) Intercept request

```text
global middleware
  -> route middleware (the target route's)
  -> intercept loaders (loader segments of the slot), then the intercept handler
```

An intercept has no middleware of its own: `intercept()` rejects `middleware()`
in its use() and its handler's `.use` when the routes are defined
(`validateInterceptUseItems`, `route-definition/resolve-handler-use.ts`). The
target route's middleware runs for the modal on every pass, a runtime
`cache()` hit and a `Prerender()` target included, so a guard or a
`ctx.set()` the intercept's loaders read goes there. Intercept middleware ran
only when the slot resolved live, which let a cached or prerendered modal skip
its guard; it was removed in 0.25.0.

An intercept's loaders are loader segments of its slot,
`${parent}.${slot}D${i}.${$$id}`, resolved by the same funnel as a route's
(`resolveOwnerLoaders`, `router/segment-resolution/revalidation.ts`). So each
one is revalidated on its own: an action inside a modal re-runs only the
intercept loaders whose `revalidate()` says so, and the browser keeps the
rest, as it keeps a route loader it holds (pinned by the `[I3]` semantic matrix
row). The intercept handler re-runs on every request that resolves the
intercept, except a fill (flow 5) in which the client holds the slot: there
neither the handler nor the intercept's layout runs, only the loaders the
client lacks run. A runtime `cache()` hit or a `Prerender()` target serves the
stored slot and resolves only its loaders. The browser folds the
loader segments back onto the slot before it builds the tree
(`segment-system.tsx` `foldInterceptLoaders`), so the page under the modal
keeps its element tree.

The page under an intercept never renders on an intercept request: the
route entry is skipped (`router/segment-resolution/revalidation.ts`), and
`matched` lists it only from the ids the request held (`interceptMatched`,
`browser/intercept-utils.ts`). A request that held no segments gets the
layouts and the slot back. That is what every redirect followed as a
navigation sends (an action's, a navigation's, a `prefetch: false` fill's),
and a Back/Forward revalidation of an entry whose handles were pending, a
retry, the dev HMR refetch, and an action's follow-up while an intercept is
open (After a Server Action, R4). The browser keeps the page
the answer lands over, as the server lists it for a request that holds it
(`wholeInterceptMatched`, applied in `browser/partial-update.ts` and
`browser/rsc-router.tsx`). That page keeps its handle pushes and its last
render: after an action's redirect into an intercept, it shows its
pre-action data until the intercept closes, as after an action submitted
from inside the intercept.

An intercept's `when` also runs once per page render, outside any navigation,
with only `from` set: the page as the origin of its next navigation (the
intercept's source while one is open). `buildMatchResult` leaves the target
out of the payload's `interceptTargets` when one selector read nothing but
`from` and returned `false` (`interceptRejectsOrigin`,
`router/intercept-resolution.ts`), so a `clientUrls()` link from that page
draws its destination at once. Every other field is a getter that only
records the read: a selector that reads one, throws or returns anything else
decides nothing, is not logged or reported, and keeps the target listed. The
navigation itself evaluates `when` as above, unchanged.

Only a client navigation from the source page shows an intercept, and the
browser keeps it that way on Back/Forward (`navigation-bridge.ts`
`handlePopstate`). An intercept entry the history cache restores re-opens the
intercept (a stale one revalidates in the background, from its source). The
cache keys an intercept entry by its URL and its source page
(`generateHistoryKey` in `browser/navigation-store.ts`): the same URL opened
from two pages is two trees, and with one key the later tree replaced the
earlier, so Back onto the earlier entry restored the intercept over the wrong
page. An intercept entry it must fetch (no cached copy, a `prefetch: false`
placeholder, or a cached copy that failed to render) is fetched as an
intercept only while its source page is on screen, under an open intercept or not. From any other page it
loads as a document: `location.reload()`, scrolled to the top first so the
position `pagehide` saves under the entry is 0. The server renders the full
page, the load drops `clearOnReload` slots as any document load does, and
start-up's `clearLocationStateOnDocumentLoad` (`browser/history-state.ts`)
drops the entry's `intercept`/`sourceUrl` marks, so the entry is a full page
from then on. An intercept entry fetched from its source page that the
server answers with the full page (the intercept's `when` no longer selects
it) commits as a full page: `partial-update.ts` commits it with
`intercept: false`, and the traversal commit drops the entry's marks
(`dropInterceptMarks`), so its marks, its history-cache key and
`useInterceptSource` agree, and a later Back/Forward onto it restores that
page from the cache. The decision precedes every store write, so a `beforeunload`
that cancels the reload leaves the store describing the page on screen. In
dev, an edit that changes the version clears the history cache, so a
Back/Forward onto an intercept entry after it takes the same path.

A link inside an open intercept is a navigation from its source page too, and
that is the page the server must resolve it from. Sent with only the
intercept's own URL as the page left, another item of the intercepted route was
a same-route navigation (`isSameRouteNavigation`), never intercepted, and the
item's full page rendered. So the browser keeps the committed URL as
`X-RSC-Router-Client-Path`, with the ids it holds (the source page's and the
slot's), and names the source in `X-RSC-Router-Intercept-Source`
(`navigation-bridge.ts` `navigate`, `partial-update.ts`). The server resolves
the intercept and `when`'s `from` against the source (`navigation-snapshot.ts`
`effectiveFromUrl`). Each held segment compares with the page it was rendered
for. The slot's segments take the committed URL and its params
(`NavigationSnapshot.interceptPrev`, the slot's pass in `match-context.ts`
`interceptPassInput`): named as the page left, the source's params made an
item whose params equal the source's (`/s/1` under `/t/2`, linking to `/t/1`)
keep the item left. The page under the slot takes the source's URL and params
(`prevUrl`, `prevParams`): compared with the intercept's, a link from
`/item/2` over `/list/1` to `/list/2` read as param-equal, and `/list/2`
showed `/list/1`'s loader data; from `/item/1` over `/list/1?page=2`, a link
to `/list/1` kept page 2's. A `Prerender()` record decides its segments the
same way (`cache-lookup.ts` `storedEntrySends`). Back/Forward onto an
intercept entry it must fetch sends the same request. Such a click never
adopts a prefetch (`navigation-client.ts` `canUsePrefetch`) or the history
cache.

| Target                                     | What the client sends                  | Result                                                                       |
| ------------------------------------------ | -------------------------------------- | ---------------------------------------------------------------------------- |
| Another item of the intercepted route      | committed URL, ids held, source header | The item in the intercept, over the source                                   |
| A route no intercept takes from the source | the same                               | The target's full page                                                       |
| The source's route with other params       | the same                               | That page; its loaders re-run, whatever the intercept's params               |
| The source page itself                     | the same                               | The source again (`match-api.ts` forces the route segment); its loaders kept |
| The intercept's path with another search   | committed URL, ids held, source header | That URL in the intercept, over the source                                   |
| The intercept's own URL (path and search)  | `leave-intercept`, no source           | Leaves the intercept for the full page                                       |

A refresh reloads the intercept's URL the same way. `router.refresh()`, and
the refresh another tab's action triggers (`navigation-bridge.ts` `refresh`),
send no intercept source and hold nothing, so the server renders the URL's
full page and the commit replaces the entry with it, keeping the entry's
location state and dropping its intercept marks
(`navigation-transaction.ts` `sameEntry`, `history-state.ts`
`keptEntryState`). An intercept is a page
in the middle of a navigation: reloading its URL, by a document load or a
refresh, renders the main page. Pinned by the `intercept-boundary` e2e (both
apps, dev and production).

A refresh commits only onto the history entry it started on, by the rule R6
gives an action's follow-up. A shallow move (`revalidate: false`) during its
request sends no request and aborts nothing, so `fetchPartialUpdate`
(`browser/partial-update.ts` `leftItsEntry`) compares the store's history key
at the refresh's start with the key at its commit; on a mismatch the answer
commits nothing (no history write, no store write, no location, no tree), and
`refresh` runs again for the URL then on screen. Committed, the answer would
replace the moved entry's URL with the one the refresh started on, and
`usePathname()` / `useSearchParams()` with it. The re-run starts before the
left refresh's transaction is disposed, so `useNavigation()` stays `loading`
until the re-run commits. A navigation or a Back/Forward aborts a refresh, as
before: nothing runs again. A hash-only move keeps the history key (the key
excludes the hash), so it is outside the check. Pinned by
`navigation-bridge-refresh-shallow.test.ts`, `partial-update.test.ts` ("a
background commit whose entry the user left") and the `refresh-shallow-step`
e2e (both apps, dev and production).

### 5) Prefetch, then fill (`prefetch: false`, `prefetch: "intent"`)

A prefetch is a partial request sent early (`X-Rango-Prefetch`), and the
header's value says which of two kinds it is:

- **Speculative** (`X-Rango-Prefetch: 1`): a viewport or render prefetch, for
  a link the visitor may never click.
- **Intent** (`X-Rango-Prefetch: intent`, `PREFETCH_INTENT` in
  `prefetch-markers.ts`): a hover or an explicit `useRouter().prefetch()`,
  which the browser sends only when the link has no prefetch cached or in
  flight. The server reads any other value as speculative.

Without a flag both run everything flow 1 runs. A loader or a `loading()`
takes one of two flags, and the kind of prefetch decides which work it
leaves out; the click that adopts a prefetch that left work out sends a
second request for it:

| Flag                     | Speculative (`1`) | Intent (`intent`) |
| ------------------------ | ----------------- | ----------------- |
| none                     | runs              | runs              |
| `{ prefetch: false }`    | left out, filled  | left out, filled  |
| `{ prefetch: "intent" }` | left out, filled  | runs              |

`requestKind` answers `"intent"`, `partialDeferralMode` answers `"intent"`,
and `planPrefetchDeferral` defers the scope's `intent` set (only what is
marked `false`) instead of the whole scope (R16 in the design). A route whose
flags are all `"intent"` answers an intent prefetch in full: no deferred
unit, no source scope, the body a navigation gets, and the click that adopts
it sends no fill. A hover never upgrades a speculative entry that is already
cached or in flight: that entry is used as it is, deferred work included, and
its click sends the fill.

```text
speculative prefetch request (X-Rango-Prefetch: 1)
  global middleware
    -> route middleware
      -> layout / handler / orphan / parallel / loaders,
         minus the flagged work, which is marked deferred

fill request (_rsc_fill), sent when the click adopts that payload
  global middleware
    -> route middleware
      -> only the segments the client does not hold: the deferred work
```

"Flagged work" is a flagged loader, or everything behind a flagged
`loading()`: the entry's handler, its loaders, its orphan layouts and slots
and, for a layout, every deeper entry. An entry whose handler output is
stored (`cache()`, `ppr`, `Prerender`/`Static`) is served as usual and only
its loaders are left out. A flagged loader is left out only if nothing reads
it: one a handler or another loader reads with `ctx.use()` in the prefetch
starts through its own registration, `cache()` included, and is delivered as
on a navigation.

Three things to keep in mind, because each looks like a bug the first time:

- **The flag applies only to a segment the client does not have yet.** "New"
  is the segment's id being absent from `_rsc_segments`. A segment the client
  holds is never deferred, whether or not its `revalidate()` returns true: a
  held flagged layout or route renders in the prefetch as it does without the
  flag, a flagged loader on a held segment runs when it revalidates, and
  nothing below a held segment is deferred because of it. A new route with its
  own flagged `loading()` under a held layout is still its own unit. The
  invariant: a click that adopts a prefetch with deferred units shows the
  next page, or its skeleton, at the click, never later than the same click
  with no prefetch at all, and adds no wait of its own: what shows after the
  click, a fallback for the deferred part included, is React's Suspense
  behaviour. Content on screen is never replaced by a fallback, blanked or
  remounted while a fill is pending. What a prefetch defers depends on what
  its source page holds, so a response that defers is used only on that
  page (`x-rsc-prefetch-scope: source`) and is never reused by the document
  cache or a shared cache.
- **Deferral replaces execution; it never adds a skip.** A new segment always
  renders, so the flag only ever turns work that would have run into deferred
  work. Revalidation of held segments is untouched.
- **The fill is not a revalidation.** In a fill a segment the client holds is
  skipped outright: no `revalidate()` predicate is called, no handler runs,
  nothing is emitted for it. What renders is exactly the set of ids missing
  from `_rsc_segments`, which is the first-render guarantee below doing the
  work.

A prefetch that resolves an intercept (flow 4) defers the intercept's own
flagged loaders (on an intent prefetch, those marked `false`) and nothing of
the target chain: its plan's
scope is built from the intercept entry alone. Its fill names the intercept's source, as a
request from the open modal does, and skips every target-chain entry the
client does not hold. A flagged `loading()` inside `intercept()` defers
nothing.

Every other request kind is untouched by the flag: a document request, a navigation with no prefetch to adopt, an action revalidation, back/forward, a
no-JS form post, a shell capture, a warm request, an on-demand prerender and
the `_rsc_loader` lane all run the flagged work as flow 1 to 4 describe.

The decisions live in `router/segment-resolution/revalidation.ts` and ask
`router/segment-resolution/prefetch-deferral.ts`; the design is
`docs/design/prefetch-false.md`.

### 6) Rewritten request (`throw rewrite()`)

A middleware that throws `rewrite(target)` ends the pass it is in. The
request runs again as the target, from the top, with the same request
context:

```text
pass 1 (the visitor's URL)
  global middleware -> ... -> throw rewrite("/maintenance")   (global or route middleware)
pass 2 (the target's URL, same request context)
  global middleware matched on the target path
    -> the target's route middleware
      -> the target's render
```

A mutation (flows 2 and 3) runs its action between global and route
middleware. A global-middleware rewrite of it fires before the action, so
the mutation moves to the target and the action runs there:

```text
pass 1 (the visitor's URL)
  global middleware: throw rewrite()
pass 2 (the target's URL, same request context, the POST and its body)
  global middleware matched on the target path
    -> action executes
      -> the target's route middleware
        -> the target's revalidation render (JS) or full rerender (PE)
```

A route-middleware rewrite of it fires after the action ran:

```text
pass 1 (the visitor's URL)
  global middleware -> action executes -> route middleware: throw rewrite()
pass 2 (the target's URL, same request context)
  global middleware matched on the target path
    -> the target's route middleware
      -> the target's revalidation render (JS) or full rerender (PE)
         from pass 1's action outcome; the action never runs again
```

See "Rewrite" below for what moves and what stays.

## Guarantees

- Global middleware wraps the entire request lifecycle of each pass: once for
  a request no middleware rewrites, once per pass for a rewritten one
  (`[RW1]`, `[RW2]`).
- Route middleware wraps render passes, including:
  - normal renders
  - post-action revalidation renders
  - PE full rerenders
  - a thrown action's error-boundary render, JS and PE (`[A3]`)
- Route middleware does not wrap action execution itself.
- Around the render after an action (the JS revalidation, the PE rerender,
  the thrown action's error-boundary render), route middleware's
  `ctx.request` is the page's GET: method `GET`, no body, the POST's headers
  without `content-type` and body framing (`actionRenderRequest` in
  `rsc/helpers.ts`). It decides as for a GET of the page. Global middleware,
  which wraps the action, sees the POST. The render itself keeps the POST.
  `[RW11]`
- A middleware that settles while the `next()` it called still runs settles
  the chain with what it settled with. It may return or throw its own
  Response (a timeout fallback, a fire-and-forget render, a stale document
  cache entry's background re-run): the middleware ahead see that Response
  after `next()`, and their writes land on it. It may throw an error, or
  throw or return a `rewrite()`, which after `next()` is an error
  (`rewriteAfterNextError`, `returnedRewriteError`): the middleware ahead get
  that error, and a fallback they answer with is the response. Either way the
  abandoned run detaches (`DownstreamHolder` in `router/middleware.ts`): its
  response, and what its middleware write to their response after `next()`,
  never reach the chain's. A `next()` called after its middleware returned
  runs the same way. The run still shares the request context, so a
  `cookies()` or request-context header write it makes before the response
  is sent can still land on it; the document cache gives its re-run a
  context of its own (`document-revalidation` in `server/render-pass.ts`). A
  middleware that waits for its `next()` (`await next()`, `return next()`,
  or `next()` and a return of nothing) shares one response with the rest of
  the chain. `[MW2]`
- Handler-first ordering is guaranteed within a full render pass:
  route handler runs before its child/orphan layouts and parallel children.
- `ctx.set()` values flow downward through structural scope boundaries only.
- Loaders are live by default unless explicitly cached via `cache()` in their
  use params: `loader(Fn, () => [cache({ ttl })])`. Pinned by the `[C1]`/`[C2]`
  semantic matrix rows.
- A loader-cache HIT skips only the cached body. It replays the handle pushes
  of that body and of the loaders it awaited via `ctx.use` on the MISS, each
  loader's pushes at most once per request: a dependency that a sibling loader
  or the handler already ran keeps its live pushes, and a dependency that
  runs after the replay replaces its replayed values with its live pushes,
  in their position (handle output stays live like the data). The order is
  the push order of the run that produced the value, whether an entry
  replays it or a run replaces copies: a loader that pushes, awaits a
  dependency that pushes, and pushes again shows `[own, dependency, own]`
  on both. A stale hit's
  background refresh runs on its own loader executor, so it never takes the
  page's run of a dependency. Source: `replayLoaderHandles` in
  `loader-cache.ts`, `appendHandles` in `handle-snapshot.ts`,
  `_claimLoaderPushes` in `loader-resolution.ts`
  (`setupLoaderAccess`), `pushReplayed` in `handle-store.ts`; pinned by
  `loader-cache-handles.test.ts` and `handle-store.test.ts`.
- One value per loader per request: once a loader's `cache()` binding
  started (`overrides.set` at kickoff in `executeLoaderData`), every
  `ctx.use` of it, from a handler or from another loader's body, gets the
  binding's value, a HIT included; the bound body never runs a second time
  for a reader. A reader that ran before the binding started got the value
  of its own run, as it does on main. A stale refresh reads its loaders on
  its own executor, never through the page's bindings, so it is not rebuilt
  from another stale entry. Source: `_loaderCacheOverrides` in
  `loader-cache.ts` (the handler interceptor), `useLoader` and
  `_runLoaderIsolated` in `loader-resolution.ts`; pinned by
  `loader-cache-tags.test.ts` and `loader-cache-handles.test.ts` (#964).
- A loader's own `cache()` is keyed only by what the binding declares
  (`key()`, else the store `keyGenerator`, else loader id, host, path and
  params); it does not inherit an enclosing route `cache()` key (#974). With
  no declared identity, a fill whose execution read `cookies()`, `headers()`
  or a non-cacheable `ctx.get()`, in the body or in a loader value it read via
  `ctx.use` (a keyed cached loader's HIT included, through its entry's
  identity mark), fails and stores nothing: on the MISS, on its stale refresh,
  and when a reader (a parent layout's handler) started the loader before the
  binding and the MISS reused that run. A read that settles after the value
  only refuses the write. A live loader running beside it is
  unaffected. Source: `executeLoaderData` in `loader-cache.ts`,
  `recordLoaderIdentityRead` in `server/context.ts`, `recordedIdentityRead`
  in `cache/cache-tag.ts`; pinned by `loader-cache-identity-guard.test.ts`
  (#972).
- A loader's data and the settled handle values it pushed come from one
  source on every replay of a PPR shell: the entry's pin, the loader's own
  `cache()` entry, or a run in this request. The shell record holds the
  settled pushes of each loader body the capture ran (an `ssr: "await"`
  loader's own and those of the loaders it awaits), a pushed promise
  included: the capture waits for it under `ppr.captureTimeout` and records
  the value it settled to, unless that value holds a promise; one that
  rejects or misses the deadline refuses the capture (#1182). A replay restores
  them by where it takes each loader's data from, which the loader seed
  answers for both (`servedPins` / `loaderPins` in `loader-cache.ts`, the
  seed keyed by loader id), not the request's type:
  - A loader served from its pin: its pushes go through `pushRestored` and
    stand, unclaimed. A promise-free `ssr: "await"` loader does not run on the
    replay, so they are the only copy; a loader that does run (a
    hole-carrying `ssr: "await"` loader) reads the store, and its settled
    pushes, and those made anywhere inside its body (a `"use cache"` hit
    replaying a dependency's push), are dropped, while the ones holding a
    promise are added; a pushed promise is judged once it settles, the same
    way (#1182); its own `cache()` HIT replays the same way. The record is the
    whole of that loader's settled pushes, so this holds when it has no copy
    too: a push the capture's run did not make is not shown next to the
    pinned data. This holds on a
    document HIT, a client navigation and a prefetch that replay the shell,
    and on the seeded fallback after an explicit route `cache()` miss (#1001,
    #1003).
  - Any other loader is a hole: one the route runs on the live lane, or an
    `ssr: "await"` loader the entry has no pin for (a navigation-only entry,
    which a capture over `maxSnapshotBytes` also stores). Its pushes are restored through
    `pushPlaceholder`, unclaimed. Its run replaces them in place
    (#936), even when a running pinned loader awaits it (a hole's body ends
    the search for an enclosing restored loader); a run that settles without
    a push drops them (`settleLoaderRun`); and its own `cache()` HIT delivers
    the pushes the entry recorded, none when it recorded none, in their
    place, for itself and for the dependencies the entry recorded
    (`replacePlaceholders`).
  - A dependency the route registers on neither lane is credited at capture
    to the first registered loader around it: under a live-lane loader its
    pushes are that hole's; run only under a bake-lane loader, they are
    recorded under its own id and stand while every `ssr: "await"` loader of
    the route is pinned (the record does not name the loader that ran it).

  A route `cache()` record a capture wrote has no pins, so every owner in it
  is a placeholder: the loader's run or its own `cache()` entry replaces the
  copy. Owned values a capture restores from such a record keep their owner
  in the shell record too. A PPR partial replay whose doc record hits serves
  the same loader pins as the document HIT, by each loader's own `ssr: "await"`
  flag (`LoaderEntry.bake`), whatever `loading()` sits on its entry. Not
  covered: a reader that starts a cached loader before its binding (by
  design: the reader runs it live while the binding serves its entry, so the
  loader's data and its push can come from different runs on that request;
  declare the cached loader first or read it from the handler), and a pinned
  loader whose capture pushed nothing
  (`docs/design/handle-push-ownership.md`). Source: `restoreHandles` in
  `handle-snapshot.ts` (`CachedEntryData.handleOwners`, written from the
  capture's push wrapper in `shell-capture.ts`), `withCacheLookup` in
  `cache-lookup.ts`, `matchPartialWithPprReplay` in `rsc-rendering.ts`;
  pinned by `serve-shell-request-push-ownership.rsc-test.tsx`,
  `cache-lookup-owned-pushes.test.ts`, `cache-record-loader-pushes.test.ts`
  and `serve-shell-request.rsc-test.tsx`.

- A `cache()` or `Prerender()` HIT, a PPR shell replay included, lists a
  segment's handle values in the order an uncached render does. The MISS
  starts an entry's loaders, then runs its handler; the HIT restores the
  stored values before any loader starts. So the restored values hold the handler's place: until the
  loaders-only walk reaches the point where the MISS ran that entry's
  handler (after the entry's own loaders and before its slots' loaders in
  `resolveLoadersOnly`, after the intercept's loaders in
  `resolveInterceptLoadersOnly`), a push into the segment goes in front of
  them. A loader's push made before its first `await` lists ahead of the
  handler's, one made after it behind. A `prefetch: false` fill holds
  nothing, so its HIT orders as its MISS does. Source: `holdRecordedValues`
  and `releaseRecordedValues` in `handle-store.ts`, held by
  `serveStoredSegments`; pinned by `cached-handle-push-order.rsc-test.tsx`.

- Under PPR shell capture, of the DSL `loader()` registrations only
  `loader(Def, { ssr: "await" })` executes and bakes; every other registration
  is masked and live, whatever its `loading()`
  ([`/ppr` → The loader lane rule](../../skills/ppr/SKILL.md#the-loader-lane-rule);
  source: `resolveLoaderData` in `loader-cache.ts`). A loader a handler
  awaits (`await ctx.use(Loader)`) is handler output, whatever its
  registration: it executes at capture and bakes. Identity reads inside a
  bake-lane loader or a handler-awaited loader refuse the capture. Axis 1 is
  unchanged in both lanes.
- A `"use cache"` HIT appends the function's own pushes to the calling
  segment, and replays the pushes of loaders it read via `ctx.use` under the
  loader-cache HIT rule above: skipped when the loader already ran or was
  replayed in this request, replaced in place when it runs after the replay.
  Its stale refresh reads loaders on its own executor and does not claim.
  Records written before owner keys replay in full. Source: `appendHandles` in
  `handle-snapshot.ts`, `useCacheRecordKey` in `handle-capture.ts`,
  `refreshView` in `cache-runtime.ts`; pinned by
  `use-cache-handle-capture.test.ts` (#928).
- Route-level `cache()` does not cache loader segments; loaders remain live.
- Route-level `cache()` stores only its boundary's subtree. The entries above
  the outermost enabled `cache()` entry of the chain are never written to the
  entry, and a hit (document or partial) resolves them as an uncached render
  would: their handlers, parallels and loaders run, their `ctx.set()` values
  reach the loaders below, and their header writes land (`CacheScope.covers`,
  `withCacheLookup`). A `ppr` route is the exception: its scope covers the whole
  chain, which bakes into the shell. Pinned by
  `match-middleware/__tests__/cache-outer-layout.test.ts` and
  `e2e/cache-outer-live.test.ts` (test-app and cloudflare-basic).
- A `cache()` among a path's children sets that route entry's own `cache`
  config (`cache()` in `dsl-helpers.ts`), so the route is its boundary: the
  route segment and its own layouts and parallels are stored and replayed, and
  every entry above the route stays live. The header and non-cacheable-var
  guards latch at the route (`entry.cache` in
  `resolveAllSegments`). Pinned by
  `match-middleware/__tests__/cache-path-children.test.ts` and
  `e2e/cache-path-children.test.ts`. A `cache()` inside a routeless
  `layout()`/`middleware()`/`transition()` wrapper in a path configures that
  path the same way (`enclosingRoute()` in `dsl-helpers.ts`).
- An orphan renders the routeless entries in its own `layout[]` after its
  handler and parallels
  (`resolveOrphanLayout`), so a `layout()` after a bare
  `cache()` marker wraps every route of the enclosing layout. The marker is
  also the chain parent of the routes after it; for those routes it is
  resolved and its middleware collected once, at its chain position, never as
  its layout's orphan (the `chain` walk option, `collectRouteMiddleware`).
  A hit's live pass gets the full chain, so the marker's subtree comes only
  from the record. Pinned by
  `match-middleware/__tests__/orphan-nested-layouts.test.ts` and
  `e2e/cache-orphan-nested.test.ts`.
- A response route wrapped in `cache()` returns the same payload on a
  follow-up request; an uncached response route re-executes on every request
  and its payload changes. Pinned by the `[RC1]`/`[RC2]` semantic matrix rows.
- A response-route handler can return or throw a `Response`; both forms are
  response control flow. Request-context headers/cookies merge, `onError` is
  skipped, and status-200 responses use the normal response-cache policy.
  Pinned by the `[RR1]` semantic matrix row.
- After a cached entry's SWR TTL expires, a request is served the stale value
  while a background refresh recomputes the entry; a later request sees the
  fresh value. Pinned by the `[SWR1]` semantic matrix row.
- Prerendered handlers can be frozen while loaders remain live. Pinned by the
  `[PR1]` semantic matrix row.
- Parallel slots with `loading()` are independent streaming units. Their
  loaders run concurrently without blocking the parent layout or sibling
  routes — on SSR (skeleton renders immediately, data streams), on SPA
  navigation (existing slot UI stays visible, data refreshes in background),
  and on cache-hit paths (loaders are reconstructed fresh).
  Without `loading()`, parallel loaders block the parent.
- Slot override: when multiple `parallel()` calls define the same `@slot` name,
  the last definition wins. Earlier definitions of that slot are removed.
- **PPR commits after the whole middleware chain.** The shell serve path (opt-in
  per page route via the `ppr` path option; integral, no middleware to mount)
  lives at the top of the render pass that `executeRender` wraps — strictly
  after the global `router.use()` chain AND route DSL `middleware()`. Any
  middleware rejection/redirect/401 returns before a single shell byte, on MISS
  and on a warmed HIT alike. On a HIT the composed response is committed there:
  prelude bytes flush first, and match/Flight/resume run behind them inside the
  response stream. Pinned by the `[PPR1]` semantic matrix row and
  `e2e/shell-secure.test.ts`.
  - **A shell HIT tail owns its render barrier.** `serveShellHit` runs both seeded
    and fragment-only tails under a derived request context with a freshly wired
    barrier over the request's handle store. This keeps `_treeHasStreaming`, the
    segment order, waiter/deadlock state, and the post-settle handle snapshot in
    the same context as tail matching. Otherwise `ctx.rendered()` can inherit a
    premature non-streaming snapshot and miss handles pushed behind `loading()`.
  - **A shell HIT hydrates with its record's handle data.** The prelude was
    rendered at capture from the handle pushes the record keeps (a capture's
    payload carries no other: `resolvedHandleStream` `recordedOnly`), so the
    document's pre-hydration snapshot (`metadata.handles`) is the record as
    restored, standing copies and placeholders alike. `serveShellHit` freezes
    the handle store's document lane when the tail's render barrier resolves
    (`HandleStore.freezeDocumentSnapshot`): the record is replayed and no
    loader has run. Everything the request's loaders then push, replace or
    drop (a live-lane push, a placeholder's replacement, a push holding a
    promise, a `cache()` entry's replay) rides `metadata.handlesLate`, whether or not it
    beat the handler barrier, and the client applies it after the root
    hydrates. A document MISS, a route without `ppr` and a navigation replay
    are unchanged: there the snapshot is the store at the handler barrier.
    Pinned by "a shell HIT hydrates from its record" in
    `serve-shell-request-push-ownership.rsc-test.tsx`,
    `handle-store.test.ts`, and `expectShellHitHydratesFromRecord` in both
    apps (#1035).
  - **A document HIT holds a pin for every `ssr: "await"` loader its prelude
    baked.** Loader data has no record copy: without its pin a loader runs on
    the HIT and its value hydrates over HTML rendered from the capture's, and
    React renders the document again on the client. So a capture whose pins
    exceed `ppr.maxSnapshotBytes` stores the navigation half only (documents
    MISS, the key backs off, navigations replay the doc record), a pin the
    codec cannot encode fails the capture, and a pin that fails to decode on
    a HIT retires the entry once that response is closed (backoff, then a
    tombstone; no reload). A prerender-served capture over the cap stores the
    tombstone, which also shadows a build shell. The one residual: a
    hole-carrying pin whose HIT run rejects. Pinned by the "a document HIT hydrates with the loader data its shell was rendered from"
    group of `serve-shell-request-push-ownership.rsc-test.tsx`,
    `shell-capture.test.ts` and `expectPinlessEntryServesDocumentMiss` in
    both apps.
  - **A `useHandle` reader hydrates with the document's handle data, on
    every document.** "After hydration" above is after the ROOT hydrates.
    A reader in a boundary that hydrates later (a live loader's `loading()`,
    a streamed `<Suspense>`) reads, in its hydrating render, the handle state
    the document was rendered with: `initBrowserApp` locks the store before
    `hydrateRoot` (`EventController.lockHydration`), `getHandleState()`
    returns that state and late handle writes wait. `NavigationProvider`
    moves `HydrationBarrierContext` in a transition once the document has
    been revealed (`documentRevealed`: no `$?`/`$~` boundary left), so React
    hydrates every boundary still dehydrated before that commit, one still
    suspended on the client included (next bullet: why that transition
    carries nothing else). After the barrier commit two things land:
    location state in a transition of its own (`LocationStateContext`, so
    `useLocationState` readers re-render when the entry's state object
    changes), and handle data in the release notification (the waiting
    writes apply in order and `useHandle` readers whose selection changed
    re-render). A navigation committed before the reveal releases the store
    before its update, so its page mounts against the live store. A commit no
    payload follows (`treeless`: a shallow navigation, a traversal or
    revalidation that keeps every segment, an action's or a fill's
    server-set state) neither releases the store nor mounts a page: it
    records the entry's state in the controller, and while the window is
    open the provider's subscription leaves it there for the barrier's effect
    to give. Handing it to readers
    at once was the same failure through another door: an update a reader
    outside a still-suspended boundary takes commits around that boundary,
    which then hydrates against the new state
    (`location-state-hydration.test.tsx` "a treeless commit … waits",
    `render-route-hydrate.test.tsx` "a back/forward while a boundary is
    suspended…", `expectGatedBoundaryHydratesAfterShallowNavigation` in both
    apps). The window stays open through it: the tree on screen is still the
    document's, and nothing mounts that must read the live store. Trade-off: a held navigation whose
    history entry commits during the window releases the store for the whole
    hold, so an old-page boundary that hydrates during the hold reads the
    destination's values and can mismatch (React client-renders it).
    `documentRevealed` (`browser/document-revealed.ts`) polls with
    `setTimeout`, not rAF, so a tab hidden after its first paint settles
    while hidden. A tab hidden from load still waits until it is shown: Fizz
    reveals a streamed boundary from a rAF-gated script, so the boundaries
    stay `$~` until the tab paints. Before #1035 the reader took the live
    state, late updates included, and mismatched its HTML: a loader push after an `await` on any
    document. The first render of the navigation-state hooks reads the
    document's state the same way (`getHydrationSnapshot()`). Pinned by
    `use-handle-hydration.test.tsx`, `router-hooks-hydration.test.tsx`,
    `navigation-provider-hydration.test.tsx`,
    `render-route-hydrate.test.tsx` (`lateHandles`),
    `expectLateBoundaryHandleReaderHydratesClean` in both apps (#1035), and
    `hydration-demo.test.ts` in vite-rsc-demo.
  - **The reveal barrier is alone in its lane.** You would expect any
    transition to wait for a dehydrated boundary beneath a provider it
    changes, and React does wait, but only when the change reaches the
    boundary. React 19.3 tells a dehydrated boundary about a context change
    one way: lazy propagation from an ancestor that bails out with nothing
    pending below it (`propagateParentContextChanges`). The boundary's own
    `beginWork` never does it: `attemptEarlyBailoutIfNoScheduledUpdate`
    returns a Suspense fiber whose `memoizedState.dehydrated` is set without
    propagating (a boundary showing its fallback does propagate). Here is how
    that goes wrong with a second update in the barrier's lane, say the
    entry's location state with a `useLocationState` reader rendered next to
    a `<Suspense>` whose client code is still loading. The first render
    propagates, marks both the reader and the boundary, and the boundary
    attempts selective hydration at the bumped TransitionHydrationLane
    (`updateDehydratedSuspenseComponent` throws `SelectiveHydrationException`).
    Its code is not there, so that pass commits the boundary still dehydrated
    and clears the lane propagation put on it. The reader still holds the
    lane, so on the retry their common parent has pending work below it and
    does not propagate again, the boundary bails out, and the transition
    commits around it. The provider then releases the store; when the code
    arrives the boundary hydrates against the entry's state and the live
    store, React reports "Hydration failed because the server rendered text
    didn't match the client" (#418 in a build) and client-renders it over
    its HTML. With the barrier alone, nothing outside the boundary holds the
    lane: the retry propagates again, the boundary gives up on selective
    hydration (`renderDidSuspendDelayIfPossible`), and the transition waits
    until the boundary hydrates at its retry lane. "Alone" means the lane, not
    the callback: `setLocationState` in its own `startTransition` inside the
    same callback is batched into the same lane and fails the same tests,
    which is why location state lands in the effect after the barrier's
    commit. The shape matters too: a wrapper component between the reader's
    parent and the `<Suspense>` bails out on the retry and propagates, so the
    bug needs the boundary rendered directly beside the reader, which is what
    a server page rendering both gives you. Sources:
    `react-dom/cjs/react-dom-client.development.js` 19.3.0
    (`updateDehydratedSuspenseComponent` :11418, the throw at :11547;
    `attemptEarlyBailoutIfNoScheduledUpdate` :11916, the dehydrated return at
    :11970; `propagateParentContextChanges` :5879), upstream
    `packages/react-reconciler/src/ReactFiberBeginWork.js` and
    `ReactFiberNewContext.js`; no upstream issue found. The
    `location-state-hydration.test.tsx` case "a boundary suspended on the
    client at reveal…" is close to a minimal repro. Trade-off: location state
    now waits for every boundary still suspended on the client at reveal,
    whatever holds it: a lazy chunk, a slow client component chunk, or a
    deliberate deferred-hydration gate. A hydrate-when-visible island has no
    upper bound; one consumer measured 2.9 s. It is not a new kind of wait:
    without a reader outside the boundary, location state and late handle
    data already waited for such a boundary before. Pinned by
    `render-route-hydrate.test.tsx` and `location-state-hydration.test.tsx`
    ("a boundary suspended on the client …", a `use()` gate, StrictMode on
    and off) and `expectGatedBoundaryHydratesWithOutsideReader` in both apps,
    dev and production (a `React.lazy` chunk the test lets load).
  - **`ctx.dynamic()` is the request-level opt-out on this axis.** Runtime
    middleware calls it BEFORE the commit point, so it forces the request onto
    axis 1 — the shell lookup/HIT/MISS-capture is skipped even when a valid
    shell exists (`!reqCtx._dynamic` guards both the serve gate and the MISS
    capture-schedule in `rsc-rendering.ts`). A handler runs AFTER the commit, so
    it can only suppress the follow-up capture on a MISS. It gates the PPR SHELL
    axis only — a `Prerender()` route's build-baked B-segments still replay.

- **Runtime PPR capture is mixed-chain and never re-runs middleware.** The
  background capture renders the page under a derived context that INHERITS the
  triggering request's post-middleware state (so middleware-derived ctx values
  photograph into the shell — scope fidelity) while the chain itself runs
  exactly once per HTTP request (pinned by the middleware-run counter in
  `[PPR1]`). Build-time producer B is the exception: it replays middleware
  during shell capture with `ctx.build === true` (and `ctx.waitUntil()` inert,
  so build replay fires no background work), before deriving the capture
  context; middleware may `ctx.dynamic()` there to skip baking a URL's shell.
  Within the
  capture, `cache()`d segments replay from the segment cache and UNCACHED
  segments execute their handlers fresh. Everything the handler layer
  produces is shell material, exactly as under `cache()`: promises a handler
  passes to a component under `<Suspense>`, async server components (with or
  without a boundary above them), promises nested in a handler's handle push,
  top-level pushed promises, and loaders a handler awaits. The capture waits
  for all of it before it freezes anything (`settleCaptureRecord` in
  `src/rsc/shell-capture.ts`), bounded by the one `ppr.captureTimeout`
  deadline; output that does not settle in time stores no shell. The capture
  guard (the first step of `guardIdentityRead` in `src/server/context.ts`,
  the one guard every identity read goes through: `cookies()`, `headers()`, a
  `{ cache: false }` variable read, the theme reads `ctx.theme` /
  `getRequestContext().theme` through `readGuardedTheme`, #971, and the raw
  reads `ctx.request.headers` / `getRequestContext().cookie()` / `.cookies()`
  through `guardRequestHeaders` / `guardRawCookieRead`, #976; a cache's own
  `key()`, `keyGenerator`, `condition()` and `tags()`, and `onError`, run
  exempt under `runIdentityExempt`, and a cached body, loader body or funnel
  they start is guarded again) covers
  everything the
  capture waits for — handler and render code, bake-lane segment loaders, and
  handler-invoked loader bodies (no exemption on this tier; the
  consumption-lane rule below). `ctx.dynamic()` called anywhere the capture
  waits refuses it too. Neither applies to the background refresh of a stale
  `cache()` record the capture read: the capture waits for it, but it renders
  the record under `cache()` rules. Live-lane segment loaders are
  masked — they are the structural holes. Holes come from loaders only:
  `loading()` or inline-Suspense subtrees over a live-lane loader read
  (structural), and promises nested in an `ssr: "await"` loader's return value
  (masked by shape). Everything else is shell.
- **Serve-time guarding is guaranteed on every serve.** Every serve — MISS and
  HIT — runs the full middleware chain and the live loaders. A MISS renders
  like axis 1, handlers included; a HIT replays the handler layer from the
  shell's own doc record and never runs a handler (see "PPR HIT: no handler
  runs" below). `transition({ when })` never runs on the server, on a PPR
  route or any other: the predicate is a browser function the payload carries
  as a client reference (attached from the route definition right before
  Flight, `rsc/attach-transition-when.ts`, so no stored record holds it), and
  the browser decides at the navigation's first commit. Pinned by the
  `[PPR2]` row ("a HIT runs the full middleware chain and live loaders; no
  handler runs") and the `[PPR4]` row (a HIT carries the predicate, handlers
  replay). Location state middleware sets still reaches the predicate's
  `to.state` on a partial replay HIT: `attachLocationStateIfPresent` runs
  after the replayed match (`requestRenderPlan` in `rsc/rsc-rendering.ts`),
  pinned by the cloudflare-basic exec-matrix navigation e2e (`ppr-shell.test.ts`,
  dev + production). A handler's location state is absent there, because the
  HIT runs no handler.
- **Partial navigations cache and reuse the PPR handler layer without changing
  the Flight payload or client runtime.** A normal-route partial request first
  tries to seed the snapshot's canonical
  `doc:` segment record into `matchPartial()`. Existing client segment ids,
  revalidation rules, and diff collection decide what is returned; captured
  item pins are excluded. Live loaders run fresh. When the doc record hits in a
  shell a document request captured, the replay arms the bake-lane loader seed
  (`matchPartialWithPprReplay`'s `onHit`), so `ssr: "await"` loaders are served
  from their pins as on a document HIT; a navigation-only capture carries no
  loader pins, and its replay runs them fresh. The overlay is the
  implicit scope's explicit store, not the request's app store, so route-authored
  `cache()` scopes retain their freshness semantics and request effects stay on
  the original render-barrier context. Overlay segment misses and mutations are
  isolated from the real `doc:` namespace. Without a usable snapshot, a cold
  partial renders normally and schedules a navigation-only shell capture. The
  capture settles the handler output and runs the capture guards before it
  writes the doc record, so a request-scoped read refuses the snapshot instead
  of recording it; a direct segment write from the partial pipeline cannot
  safely replace it. The capture rebinds its request identity to the stripped
  target document URL, so route-authored `cache()` scopes use `doc:` keys and
  document completeness guards remain armed.
  Intercepts remain source-resolved. A replay HIT carries each segment's
  `transition({ when })` reference exactly as the live path does; the browser
  decides over every committed segment, kept ones included (#989), so no
  segment is re-sent to carry a decision: a segment the client holds that its
  `revalidate()` (or the default) does not re-render is omitted on a replay
  HIT exactly as on the live path, `transition({ when })` or not (#986;
  `keepClientSegment` in `match-middleware/cache-lookup.ts`, pinned by
  `serve-shell-request-replay-revalidate.rsc-test.tsx` and the dev+production
  load-more e2e in both apps). Production may use
  a fresh local build manifest; dev never blocks navigation on `/__rsc_shell`. Fresh
  and stale-within-SWR runtime generations replay via a non-claiming passive
  read; those usable reads never schedule recapture. Missing, invalid-version,
  corrupt, stale-build, and hard-expired artifacts schedule a navigation-only
  capture. Navigation snapshots use a separate shell key, so they cannot replace
  a document-safe shell when captures finish out of order. Document serving
  never reads the navigation namespace, and navigation entries store no
  document half (prelude/postponed dropped at putShell — replay consumes only
  the segment snapshot). The cross-key capture queue remains
  serialized, but waiting document-shell captures run before queued
  navigation-only captures (the active capture is never preempted), so viewport
  prefetch cannot starve a cold document through its 15-second queue budget.
  `x-rango-ppr-replay` distinguishes an actually consumed fresh/stale
  record from a bounded bypass reason. HIT is reported only after the seeded
  segment decodes and supplies the match; an explicit route `cache()` scope that
  wins does not produce a false HIT. The browser and prefetch lock see the same
  partial payload as before. Pinned by `[PPR4]` and in both apps by the fresh
  replay, fresh transition-decision, and `stale SWR navigation replays the
captured handler promise, top-level handles, and Meta` dev+production e2e
  cases, plus `[PPR5]` for cold partial capture and prefetch replay.
- **Replay composes with route-derived `cache()` scopes, explicit tier first.**
  A ppr route under a `cache()` scope (including one inherited from an
  ancestor — the app-wide storefront shape) still replays. The consumer's tier
  is ALWAYS consulted first and serves under its own key/ttl/swr/tags/condition
  semantics, reported as `BYPASS; reason=explicit-cache-hit`; ONLY a true miss
  of that tier lets the shell snapshot's canonical doc segment record supply
  the match (the replay HIT). A `bypass` (cache(false), a false `condition()`,
  no store) or `error` outcome of the explicit lookup never falls back —
  opt-outs are absolute, and an errored read (throwing consumer `key()`, a
  store failure, or a built-in store's internally swallowed backend error,
  signaled via `CACHE_READ_ERROR`) keeps its render-uncached contract instead
  of serving across a key partition the tier never resolved
  (`CacheScope.lookupRouteDetailed` outcomes). To make composition
  possible, a capture of such a route records the canonical doc segment record
  into the shell snapshot IN ADDITION to the scope's normal store write
  (snapshot-only — never the real store), and stamps its key on the entry
  (`ShellCacheEntry.docKey`); replay eligibility requires that exact record.
  A stale partial (`_rsc_stale`) bypasses as an action does (`stale`; R7).
  Three decisions bypass before any shell-store read: a partial without
  navigation context (`no-navigation-context`: no `X-RSC-Router-Client-Path`
  and no same-origin `Referer`, the predicate `getNavigationContextHeader`
  shares with `resolveNavigation`), a route whose baked prerender
  artifact EXISTS (`prerender-store` — probed through the memoized prerender
  store, because the trie's `pr` flag alone is not a serve guarantee for
  `Passthrough(Prerender())` params that render live), and a STATICALLY
  disabled scope (`cache(false)` → `cache-disabled`). The probe is a fast
  path, not the truth: it reads only the non-intercept artifact, and whether
  the navigation IS an intercept — and therefore which artifact variant the
  middleware reads — is resolved DURING the match (`findInterceptForRoute`;
  the `X-RSC-Router-Intercept-Source` header proves nothing in either
  direction). The match pipeline stamps one ordered post-match reason on the
  request context (`_pprReplayPostMatchReason`): the match context supplies
  `intercept`, then an actual prerender serve overwrites it with
  `prerender-store` because that is the response source. Every BYPASS is
  reclassified from it (`reclassifyReplayStatus`): a prerender
  serve reports `prerender-store`, an intercept resolution reports
  `intercept`, and both suppress the heal capture (a prerender capture
  records no doc record; an intercept never consults replay). A `condition()`
  predicate is deliberately NOT pre-decided — evaluating it at the gate and
  again at the lookup would let a false-then-true flap report cache-disabled
  while the explicit tier serves; the lookup's own refusal is reported
  post-match as the same `cache-disabled` (marker `onExplicitBypass`).
  The reverse flap heals: an entry captured while `condition()` was false
  legitimately lacks a snapshot (`no-segment-snapshot`), and a later request
  whose lookup did NOT refuse schedules the navigation-only heal capture —
  the capture derives from that request's context, so its doc record records
  and replay becomes available without waiting for a document recapture. Pinned
  by `[PPR6]`, the storefront-shape dev+production e2e cases in both apps
  (`shell-cache`, `ppr-shell`), the passthrough existence-probe cases in
  `prerender-ppr` and `ppr-shell`, and the
  `cache-lookup-shell-replay-fallback` / `cache-store-shell-doc-record` units.
- **Capture-generation invalidation is observable.** Built-in shell stores return
  `invalidated` when a tag marker rejects a capture that started before the
  invalidation. The capture emits a `refused` event with
  `storeWrite: "invalidated"`, warns once, and enters normal refused-capture
  backoff. A render that deterministically invalidates its own shell tag therefore
  stays uncached, but it no longer fails silently or recaptures on every request.
- **The consumption-lane rule.** For every shared-artifact capture — `cache()`,
  `"use cache"`, and the PPR shell — HOW a loader is consumed decides its lane:
  - Server-side handler consumption (`await ctx.use(loader)`) is the BAKED
    lane: the loader executes during capture and its value freezes as a
    capture-time copy, like the rest of the handler output. That holds even
    for a loader also registered live-lane on the route: the handler's own
    read bakes, and only the registration's `useLoader` read stays a hole.
  - The tiers split on identity reads (`cookies()`, `headers()`, a
    `{ cache: false }` variable) inside that loader. `cache()` still PERMITS
    them (`isInsideCacheScope` exempts any loader body): the value bakes as a
    shared copy — a documented footgun. `"use cache"` REFUSES them: a loader
    body entered inside the cached function runs in its exec scope, and its
    value is part of what the function returns. The order does not matter
    (#1011): when a handler or a `loader()` binding started the loader
    first, the cached function's `ctx.use` (or `getRequestContext().use`)
    read of the memo rejects once the
    value settles if that run (or a run it read) recorded an identity read
    (`LoaderRunIdentity`, `readStartedLoaderValue` in `cache/cache-tag.ts`),
    and a read that settles after the value fails the entry's write
    (`assertLoaderReadsClean`). A PPR capture REFUSES them
    too (`guardIdentityRead` trips the capture before any loader-body
    exemption), so nothing is stored and the route serves axis 1. Why the
    split: while a PPR HIT re-ran handlers, a slot handler's `ctx.use` of an
    identity loader rendered per visitor on the HIT, so exempting it was safe.
    Every HIT now replays the capture's copy, and the exemption would bake the
    capturing request's cookie into every visitor's page. A `cache()` HIT is a
    separate tier and keeps its old contract.
  - Client-side consumption (`useLoader` in a `"use client"` component) is the
    LIVE lane: fresh per request, per visitor. A slot-owned identity loader
    under PPR is registered live-lane (`loader()` without `ssr: "await"`, the
    slot's `loading()` as its boundary) and read client-side.
  - DSL `loader()` segments follow their PPR lane (lane rule above; the bake
    lane runs WITH the identity guard active).
    Pinned by the `[PPR3]` semantic matrix row ("handler consumption of a
    loader bakes; an identity read in it refuses the capture; a registered
    live-lane slot loader read client-side stays a live hole") and
    `src/rsc/__tests__/shell-handlers-baked.rsc-test.tsx` ("cookies() in a
    loader the handler awaits") and `e2e/shell-cache.test.ts` ("handler
    ctx.use of a loader (...): the handler's copy is frozen, the slot's
    useLoader read stays live"; "a handler-awaited loader reading cookies()
    refuses the capture"); cache()-tier precedent pinned by the blog-cache
    suites (frozen sidebar on ring-3 hits).

### PPR HIT: no handler runs

A PPR document HIT commits the stored prelude and then renders a tail behind
it. The invariant: that tail never runs a route handler, layout handler, or
parallel-slot handler. The handler layer comes from the shell entry's own doc
segment record — the same record the capture rendered its prelude from — so
the prelude and the hydration payload cannot disagree, and nothing that
depends on handler timing can drift between them. What still runs on a HIT:
the full middleware chain (before the commit) and the loaders (live-lane
holes, and `ssr: "await"` loaders re-running against their pinned reads).

How the tail is held to it: `serveShellHit` (`src/rsc/rsc-rendering.ts`) arms
the `_shellImplicitCache` marker with `docTail: true` and
`fixedDocKey: entry.docKey`. `resolveShellImplicitCacheScope`
(`src/cache/cache-scope.ts`) then returns the implicit doc scope even for a
route with its own `cache()` scope, and that scope looks the record up by the
entry's key, so a store `keyGenerator`, a route `key()`, or a build-time
capture host cannot send the lookup elsewhere. When the lookup does not hit,
`withCacheLookup` (`src/router/match-middleware/cache-lookup.ts`) throws
`ShellRecordUnavailableError` instead of resolving segments, and the match
pipeline's catch (`src/router/match-handlers.ts`) rethrows it without an
`onError` report.

The gate before the commit (`shellServePlan`) decides the cases a replay could
not honor:

| Case                                                                                               | Outcome                                                                   |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| The route's own `cache()` refuses this request: `cache(false)`, or a `condition()` returning false | Axis 1 like a cache miss: no `x-rango-shell` header, no capture scheduled |
| Document entry without `docKey`, non-Prerender route                                               | MISS, recaptured                                                          |
| Document entry without `docKey`, Prerender route (`matched.pr`)                                    | HIT; the tail takes the handler layer from the prerender store            |
| Entry with `docKey`                                                                                | HIT; the tail replays the doc record                                      |

The degrade, when the record fails anyway (it did not decode, or the entry
lost it): `serveShellHit` catches `ShellRecordUnavailableError` and calls
`degradeUnreplayableShell` for a broken entry. It overwrites the entry with a
tombstone (a `navigationOnly` entry with no document half and no snapshot,
which document serving treats as a MISS; the store has no shell delete),
drops the isolate's memo (`dropShellMemo`), and schedules a recapture. A
snapshot read that was only slow (`snapshotFailure: "unavailable"`) leaves
the entry alone. Either way the response ends with a script that reloads once
with the forced-MISS marker `_rsc_shell=miss`. The handler strips the marker
from the request on entry (`withoutShellMissMarker`) and keeps only the flag
(`RequestContext._shellForcedMiss`), which the serve gate renders on axis 1
(no shell read, no capture), so the reload cannot degrade again and nothing
downstream reads the marker. No
handler runs behind the committed prelude at any point.

Pinned by `src/rsc/__tests__/shell-handlers-baked.rsc-test.tsx` (`PPR handlers
baked: no HIT runs a handler`: a route `cache()` whose explicit tier lost its
record, a route `key()` resolving another key, a store `keyGenerator`, and
`cache(false)` rendering axis 1), `src/rsc/__tests__/shell-snapshot-prune.rsc-test.tsx`
(the `condition()` genuine MISS, the corrupt-record degrade and its tombstone),
and `src/rsc/__tests__/rsc-rendering-shell-ppr.test.ts` (the degrade through
the sentinel).

## Handler Loading Contract

Route handlers support two loading strategies: **sync** (default) and **lazy**
(deferred to first matching request).

### Supported handler shapes on `RouteEntry`

| Shape                            | When produced                  | Example                                 |
| -------------------------------- | ------------------------------ | --------------------------------------- |
| `() => Array`                    | `urls()` — sync DSL evaluation | `urls(({ path }) => [path("/", Page)])` |
| `() => Promise<{ default: fn }>` | Dynamic import wrapper         | `{ handler: () => import('./urls') }`   |
| `() => Promise<fn>`              | Lazy function wrapper          | `{ handler: () => loadUrls() }`         |

**Unsupported**: `() => Promise<Array>` (async route-tree construction).
Rejected at runtime with a diagnostic error. TypeScript structural compatibility
cannot catch this statically, so a runtime guard is essential.

### Lazy includes vs async handlers

These are two distinct code paths in `loadManifest()`:

1. **Lazy includes** (`entry.lazy && entry.lazyPatterns` branch): All `include()`
   calls are lazy by default — patterns are evaluated on first matching request
   via `evaluateLazyEntry()`. This is the primary user-facing lazy-loading
   mechanism, exercised by every included route in the e2e test suite.

2. **Async handler results** (the `result instanceof Promise` branch): Handles
   `Promise<{ default: fn }>` and `Promise<fn>` shapes on `RouteEntry.handler`.
   This is an **internal-only** mechanism — the public API (`urls()`, `include()`)
   always produces sync handlers. Coverage is at the unit/integration level
   (`router/__tests__/debug-manifest.test.ts`), not semantic e2e, because the
   async handler branch is not reachable through the public API surface.

### Policy: lazy loading yes, async construction no

Lazy **module loading** is supported — defer evaluation until first request.
Async **route-tree construction** is not — the DSL handler itself must be
synchronous once resolved. The handler receives route helpers and must call
them synchronously so that the ALS (AsyncLocalStorage) context captures all
side effects in the correct store.

### Contract change requirements

Any change to handler loading shapes must update:

1. Runtime enforcement in `manifest.ts` and `debug-manifest.ts`
2. Type definition in `types/route-entry.ts`
3. Type-level tests in `__tests__/route-entry-handler-types.check.ts`
4. Unit tests in `router/__tests__/debug-manifest.test.ts`

### Limitation: a Response from an async handler under `loading()` is not a redirect

On a route **without** `loading()`, a handler that returns or throws a `Response`
(e.g. `redirect()`) short-circuits to an HTTP redirect: the handler is awaited at
the resolution boundary, so the thrown `Response` propagates out to `match()`
and becomes a 302/308.

On a route that declares `loading()`, the handler result is **streamed** — it is
not awaited at the resolution boundary (`resolveEntryHandler` in
`segment-resolution/revalidation.ts`). So an
**async** handler that returns a `Response` has that `Response` surface only
during RSC serialization, where it is rendered into the stream via React's
error boundary instead of becoming an HTTP redirect. A **synchronous** `Response`
return on a `loading()` route still throws synchronously and redirects correctly;
only the async/Promise sub-branch is affected. Parallel slots with `loading()`
share this behavior.

To redirect from a `loading()` route, issue the redirect from middleware, a
loader, or a synchronous handler return. In development, `warnOnStreamedResponse`
(`segment-resolution/helpers.ts`) logs a warning when a streamed handler resolves
or rejects with a `Response`, so the swallowed-redirect failure mode is visible.

### Streamed handler rejections render the declared boundary

The same non-awaited promise carries failures. `trackStreamedHandler`
(`segment-resolution/streamed-handler-boundary.ts`) is the one entry for every
streamed handler (route handlers on a full or partial match, parallel slots,
intercept slots): it runs `trackHandler`, `observeStreamedHandler`, and, when a
boundary exists, derives a promise that resolves to the nearest
`errorBoundary()` / `notFoundBoundary()` fallback. Layouts and nav stay on the
document and on a client navigation. The boundary is looked up from the matched
chain entry being resolved (the `boundaryEntry` argument, threaded
explicitly through `segment-resolution/revalidation.ts`; no mutable field): the entry
the sync path catches at, whatever
routeless layout owns a slot (parallel entries have `parent: null`). Intercept
slots use their declaring entry.

Rules that are easy to break:

- No status write. The status line is committed at first flush (or races
  Response construction). Sync handler errors still set 500 / 404 through
  `catchSegmentError`.
- No `onError` call. `trackHandler` (`router.ts`) reports each rejection once,
  with the walk's `isPartial` (`reportsPartial`); recovery must not be folded
  into it, because the shell capture and handle
  store need the rejection to propagate.
- The recovered promise resolves, so Flight reports no error and every writer
  that refuses on Flight errors would store the fallback. Recovery therefore
  pushes the error to `reqCtx._renderErrors` (document cache, prerender warm)
  and records it by segment id in `_recoveredHandlerErrors` (allocated on the
  first recovery; `cacheRoute` in `cache-scope.ts` refuses only when one of its
  own segments is listed, like a Flight error row). A PPR capture is refused
  through `cacheRoute` too: no doc record, no shell. The shell capture and the SWR
  re-render each own both (a foreground failure must not refuse a healthy
  capture, and a refresh's failure must not land in the already-served
  foreground's accumulators, including the map the foreground allocated lazily).
  A new writer must read one of
  them.
- Never recovered: no boundary found, a thrown `Response` (the redirect
  limitation above), a `Skip`, a throwing fallback, `recover: false`
  (`throwOnError` for prerender and on-demand refresh, which must reject, and
  the intercept `background` re-render, which must not write a
  fallback, #878).
- `loading(fallback, { ssr: false })` awaits the handler on a document load, so
  the document takes the sync `catchSegmentError` lane; a client navigation
  takes the streamed lane. Both show the declared fallback.

Pinned by `router/__tests__/streamed-handler-boundary.test.ts`,
`router/__tests__/intercept-handler-errors.test.tsx`,
`router/__tests__/prerender-flight-error.rsc-test.tsx`,
`cache/__tests__/streamed-handler-swr-render-errors.rsc-test.tsx`,
`testing/__tests__/streamed-handler-boundary*.rsc-test.tsx` (serveShellRequest),
and the `streaming-errors` e2e describes in `e2e/error-boundary.test.ts` and
`tests/cloudflare-basic/e2e/streamed-handler-boundary.test.ts`.

### A server-render shell error answers a recovery document

Where a throw lands decides the document. In the RSC render it reaches a
segment boundary (`catchSegmentError`), and the payload carries the fallback.
Inside a `<Suspense>` during SSR, Fizz client-renders that boundary and the
router's boundaries run in the browser. Outside every `<Suspense>` it fails
Fizz's shell: Fizz runs no error boundaries, so `renderToReadableStream`
rejects. That is a loader read of a failed result (`decodeLoaderEntry`), its
`notFound()`/`redirect()` marker, or any client component that throws only on
the server. A route `errorBoundary()` changes nothing there; before the recovery document the
host answered its raw 500 (a stack with server paths in production).

`renderHTML` (`ssr/index.tsx`) now answers it (`ssr/shell-error-document.tsx`
`answerShellError`), in this order:

1. A loader `redirect()` with no state: a real 3xx with `Location`, empty body
   (the marker carries the redirect's own `status`, `loader-resolution.ts`).
   With `state` it falls through: the state rides the history entry the
   client replace writes, which a 3xx cannot carry.
2. The payload decoded and the tree built: a recovery document,
   `<html data-rango-ssr-error>`, a `<noscript>` heading (a JavaScript visitor
   sees the client render's boundary, not a flash of the heading), the theme
   script, the same bootstrap and nonce, and the untouched second branch of
   the Flight tee. 404 for a `notFound()` marker, 200 for a `redirect()` with
   state (as the same redirect inside a `<Suspense>`: the document, then the
   client replace), 500 otherwise. The browser entry
   (`vite/plugins/virtual-entries.ts`) renders it with `createRoot` instead of
   `hydrateRoot`, so the document ends where a client navigation to the URL
   ends. React's client render drops the `<html>` attributes the head script
   set, so `ThemeProvider` applies its theme again in a layout effect (it
   removes no class it is about to add, so a hydrated page mutates nothing).
3. The payload did not decode, or the tree build rejected
   (`createSsrRootComponent`'s `onTreeError`): a static document with no
   scripts and nothing from the error. The browser would build the same tree
   from the same payload and fail the same way.

The status and `Location` reach the response through the html stage's
`onShellError` (`rsc/ssr-setup.ts`), which writes the request stub before the
response is built.

Dev: an error reaches the host as the original error object, so Vite's
overlay shows its message and source-mapped stack. The overlay page
does not reload when the file is fixed; the recovery path
updates in place. `shellErrorReachesHost` in `ssr/index.tsx` is the one gate.
`notFound()` and `redirect()` take the production path in dev too.

Rules that are easy to break:

- One report per failure. A loader failure keeps its own `onError` report
  (phase `loader`). The html stage reports the shell error once (phase
  `rendering`, `handledByBoundary: false`) and marks it printed, so the
  handler's render catch neither reports (`routing`) nor prints it when dev
  rethrows it (`wasServerErrorPrinted`). A payload failure was reported by the
  Flight render, and so is an error React decoded from Flight
  (`isFlightDecodedError`: it sets `digest`, so the html stage skips its
  copy); a `notFound()`/`redirect()` marker is control flow and is never
  reported or printed (`isLoaderSignalError`, name-based because the RSC and
  SSR environments hold different module instances of the marker symbols).
- One console line per failure: see "Server errors print once, where they
  originate" below. On the SSR side `renderHTML` prints only what originated
  in its render (`originatedHere`: not a loader's rebuild, not a Flight copy,
  not a signal). The host's own dev print stays.
- Never stored. The document cache refuses a 404/500 by status
  (`shouldCacheResponse`) and the 200 for a redirect with state through
  `_renderErrors` (`throwIfRenderErrored`): Fizz's onError already put the
  error there. The PPR capture and the build-time shell capture run
  `captureShellHTML`, which still rejects on a shell error; they never call
  `renderHTML`.
- An `ssr: "await"` loader's error answers 500 whichever boundary renders it
  (`useDefaultErrorBoundary` in `wrapLoaderWithErrorHandling`). It
  settles before the first flush, so the write lands; on a shell HIT the
  status went out with the shell and the write is inert.

Pinned by `ssr/__tests__/shell-error-document.test.tsx` (real Fizz, every
answer, dev rethrows the same instance), `ssr/__tests__/shell-handlers.test.tsx`
(capture still rejects),
`cache/__tests__/document-cache-shell-error.test.tsx` (never stored, onError
once), `vite/__tests__/virtual-entry-browser.test.ts`,
`theme/__tests__/theme-provider.test.tsx`, the userland
`testing/__tests__/render-route-shell-error.test.tsx` and
`loader-default-error-boundary.rsc-test.tsx`, and the `ssr shell error`
e2e describes in `e2e/ssr-shell-error.test.ts`,
`e2e/ssr-shell-error-mini.test.ts` and
`tests/cloudflare-basic/e2e/ssr-shell-error.test.ts` (dev + production).

### Server errors print once, where they originate

The browser gets a masked copy of a server failure (`createErrorInfo`,
React's Flight error rows); the server console gets the original, message and
stack, once per request, in dev and production and on every lane.
`printServerError` (`server/print-server-error.ts`, a leaf module the cache
layer reads too) is the one place that prints:
`[RSC] <label> (<name>) <pathname>:` and the error object. It records each
error object in the request context's `_printedErrors`, so a second place that
sees the same object prints nothing (a loader error a handler rethrows through
`ctx.use()`, a streamed handler rejection Flight reports again). The record is
per request: a module-level rejection shared by two requests prints in each.

The origins that call it:

| Origin                                                 | Where                                                                                                        | Label                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| A loader throws (any boundary, any lane)               | `wrapLoaderWithErrorHandling` (`loader-resolution.ts`)                                                       | `Loader error`                            |
| A server component throws in Flight                    | `createFlightStage` onError (`rsc/render-pipeline.ts`)                                                       | `Rendering error`                         |
| A handler throws, a boundary renders it                | `catchSegmentError` (`segment-resolution/helpers.ts`)                                                        | `Handler error`                           |
| A streamed handler rejects                             | `trackHandler` (`router.ts`)                                                                                 | `Handler error`                           |
| A JS action throws or its arguments do not decode      | `executeServerAction` (`rsc/server-action.ts`); Flight writes the error into the result without reporting it | `Action error`, `Action decode error`     |
| A no-JS form action throws, or its body does not parse | `matchPeFailure` (`rsc/progressive-enhancement.ts`)                                                          | `Action error`, `Action form parse error` |
| A fetchable loader throws or fails to serialize        | `rsc/loader-fetch.ts`                                                                                        | `Loader error`, `Rendering error`         |
| The action phase or the render throws past every catch | the action and render catches (`rsc/handler.ts`)                                                             | `Action error`, `Error`                   |

Rules that are easy to break:

- Control flow never prints: `notFound()`, a thrown `Response` or a loader's
  redirect marker, `Skip`, and the render's own cancellation
  (`isAbortedRender` in `errors.ts`: React's "The render was aborted by the
  server", or an `AbortError` once the request's signal is aborted). A
  loader's own `AbortController` or fetch timeout on a live request is a
  failure and prints. A `rewrite()` thrown from a loader or a handler is a
  misuse that renders a 500 and prints; the rewrite passes
  (`rsc/rewrite-passes.ts`) consume a middleware's rewrite before any print
  site sees it.
- The SSR render never prints what it received from the server: a loader's
  masked rebuild (`loaderResultError` marks it, `isRebuiltLoaderError`), a
  Flight copy (`digest`), or its own abort. It prints a component that throws
  in its own render (live SSR and the resume of a `ppr` HIT's holes). The html
  stage and the HIT tail's resume (`rsc/rsc-rendering.ts`) record every error
  Fizz reports as done (`markServerErrorPrinted`), since the SSR render
  printed it or its original printed upstream.
- A writer that refuses a failed render (the document cache, `cacheRoute`, a
  `ppr` capture) logs through `reportCacheError`, which skips the error when
  `wasServerErrorPrinted`: the refusal is reported to `onError`, the error is
  not printed twice.
- A Flight onError can fire outside the request's ALS frame: pass the request
  context captured when the render started.
- In dev, Vite prints what reaches it (`[vite] Internal server error:`), so a
  shell error rethrown for the overlay prints there too.

Pinned by `router/__tests__/server-error-print.test.ts`,
`rsc/__tests__/action-error-print.test.ts`,
`ssr/__tests__/shell-error-document.test.tsx` ("what it prints"),
`ssr/__tests__/shell-handlers.test.tsx` (the resume hole),
`cache/__tests__/report-cache-error-print.test.ts`, the userland
`loader-default-error-boundary.rsc-test.tsx`, and the `ssr shell error` e2e
(the server's own output, both apps, dev and production).

### onError fills its context from the request context

Several renders run beside a visitor's request and send their output only to
a cache: a stale `cache()` record's refresh and a navigation MISS's proactive
write (`rerenderAndCacheRoute`), a stale document's re-run, a PPR shell
capture, and a stale `"use cache"` function's or cached loader's refresh.
Their errors reach `onError` with the starting request's `request` and `url`.
Before `background`, a consumer could not tell those errors from the
visitor's own: an error tracker counted a refresh that failed behind a stale
HIT as a failed page view, with `handledByBoundary: true` for a fallback no one
saw.

Each of those lanes runs inside `runAsBackgroundWork` (`server/request-context.ts`),
an ALS scope over the request context. `invokeOnError`
(`router/error-handling.ts`) reads it and the request context for what a call
site leaves out, so no site has to remember it:

- `background`: `isBackgroundWork()`. `handledByBoundary` becomes `false` with
  it: a failed background render is never stored, so its fallback never
  reaches anyone. Every report inside a lane is marked, nested ones included
  (a cached read that fails inside a `"use cache"` refresh).
- `duration`: from `_handlerStart`. No call site ever passed a start time, so
  the field was always unset. A background error counts from the starting
  request's entry.
- `env`: the request context's `env`. The walk cannot read `ctx.env` when it
  builds its report: on a Prerender pass without `buildEnv` the getter throws
  (`createPrerenderContext`), even though that pass rethrows before it reports.

Rules that are easy to break:

- A lane reports its own failure inside the scope. `waitUntil` re-enters the
  context the task was scheduled under, so a catch placed outside the scope
  runs on the visitor's frame and reports unmarked. `cache-runtime.ts`,
  `document-cache.ts` and `shell-capture.ts` catch inside it;
  `read-through-swr.ts` reports inside `wrapBackground`'s frame and rethrows
  so the `rango.background` span still records the failure.
- The scope carries its own dedupe set (`reportedErrorsOf`). An error object
  both the visitor's render and a lane reach (a memoized rejection) is
  reported by each; sharing the visitor's `_reportedErrors` let the lane's
  report take the place of the visitor's.
- Invalidations inside the scope set no fresh-reads cookie (`markFreshReads`,
  `cache/tag-invalidation.ts`): no visitor made them.
- A cache I/O error outside a lane, such as a MISS's deferred write, stays
  unmarked: its `metadata.category` says what it is. A `router.prerender()`
  warm's own render is a request, not a lane.

One more report rule: an error names the segment that threw. A parallel
slot's throw before it streams (any throw without `loading()`, a sync one
under it) and an orphan layout's have no catch of their own: they reach the
owning entry's `resolveWithErrorBoundary`. Their call sites in
`segment-resolution/revalidation.ts` record the thrower with `noteThrower`
(`segment-resolution/helpers.ts`), and `catchSegmentError` reads it back. The
record lives on the request context (`_throwers`), never the module: a reused
error object (a constant, a memoized rejection) thrown in two requests, or in
a Prerender pass that rethrows before the read, would name another request's
segment. The boundary is still the owning entry's; the report, the telemetry
event, the server print and the `ErrorInfo`/`NotFoundInfo` name the slot or
orphan, as a streamed rejection's do. An intercept passes its slot to
`catchSegmentError` directly.

Pinned by `testing/__tests__/on-error-context.rsc-test.tsx`, which also pins an
intercept handler's, a parallel slot's and an orphan layout's error naming the
segment that threw, and a streamed handler's `isPartial`, and by the `onerror-background` e2e (a shell capture's
error, both apps, dev and production).

## Loader Context: params vs routeParams

Loaders receive two param fields:

- `ctx.params` — merged route params + explicit loader params. When a fetchable
  loader is called with `load(Loader, { params: { ... } })`, the explicit params
  override route-matched params.
- `ctx.routeParams` — server-trusted route params extracted from URL pattern
  matching. These cannot be overridden by client-provided loader params.

Use `ctx.routeParams` when the loader needs trusted route identity for
authorization or resource scoping (e.g., verifying the user owns the resource
at the matched URL). Use `ctx.params` for general data fetching where
client-provided params are acceptable.

### URL params: absent optionals are `undefined`

Absent optional segments (`:locale?`) are **omitted from the params record**
at runtime — `ctx.params.locale` reads as `undefined`, not `""`. This
matches the `RouteParams<"name">` type (`{ locale?: string }`) and the
public `useParams()` default (`Record<string, string | undefined>`).

| Pattern             | URL    | `ctx.params`         |
| ------------------- | ------ | -------------------- |
| `/:locale?`         | `/`    | `{}` (locale absent) |
| `/:locale?`         | `/en`  | `{ locale: "en" }`   |
| `/:locale?/c/:slug` | `/c/x` | `{ slug: "x" }`      |

Internal consumers tolerate both forms — `satisfiesConstraints` and
`reverse()` treat missing/undefined and `""` identically — so caller code
or `getParams()` shapes that pass `""` explicitly continue to work.

## Rewrite

`throw rewrite(target)` renders another route at the same URL: the address
bar keeps the visitor's URL, the response is the target's. You reach for it
for a maintenance or lock page, a deploy migration, a URL override, an A/B or
geo split. The implementation is a pass loop, not a second router: the
global middleware chain runs inside one catch (`runRewritePasses` in
`rsc/rewrite-passes.ts`, called by `rsc/handler.ts` and the `dispatch`
testing primitive), and a `Rewrite` that unwinds to it moves the request
context to the target (`applyRewrite`, then `rebaseRequestContext` in
`server/request-context.ts`) and runs the request again. The value itself
(`Rewrite`, `isRewrite`) is a leaf, `route-definition/rewrite.ts`; the trail
of URLs lives in `server/rewrite-trail.ts`.

Why one catch at the top, and not a re-render where the throw happened?
Because a direct visit to the target runs the target's global middleware
first. A guard scoped to the target's path (`.use("/admin/*", guard)`), or an
inline `if (ctx.pathname === ...)` check, must decide on the URL being
rendered, or a rewrite becomes a way around it. So pass 2 is a direct visit
in everything but the request context. For the same reason a guard never
skips a rewritten pass: `ctx.rewrittenFrom` is for side effects (a counter,
a log line), never for authorization.

A rewrite is thrown before `await next()`. A middleware whose `next()` ran
the downstream (resolved, still running, or failed with an error) cannot
rewrite: that render would keep writing into the context the next pass
moves, or the next pass would push into the handle store it already used,
and the response it built (with the cookies and onResponse callbacks set
before `next()`) would be dropped. `executeMiddleware` turns such a throw
into an error naming the rule (`rewriteAfterNextError`). Only a `next()`
that rejected with a Rewrite proves nothing rendered (a downstream
middleware rewrote before its own `next()`): that Rewrite, or another one
thrown in the `catch`, unwinds as usual. So a pass never renders before it
rewrites.

The request context is the same object across passes. That is the headline
guarantee: a value `ctx.set()` before the throw is readable in the target's
middleware, handlers and loaders.

- **Kept** (the same object): variables (`ctx.set`/`ctx.get`), the response
  stub (status, headers, cookies), location state, theme, `ctx.dynamic()`,
  metrics, request tags, onResponse callbacks, the handle store, the SSR
  module load the first pass started (the stream mode is resolved again for
  the target, so `resolveStreaming` always sees the URL it renders), and the
  rewrite trail: the URLs the request moved through, the visitor's first,
  under an internal `createVar` token user code cannot reach. The visitor's
  URL (`ctx.rewrittenFrom`) and the hop count are read from it.
- **Moved to the target**: `request` (rebuilt for the target), `url`,
  `originalUrl` (the visitor's `_rsc*` params carried, so a navigation stays
  a navigation; the target's own `_rsc*` params are dropped), `pathname`,
  `searchParams`, the request kind.
- **Cleared** for the target's match: `params`, the route name, `reverse`,
  the classified route, the request mode, the document cache's render mark.
- **New**: the loader memo behind `getRequestContext().use()`, so a loader a
  middleware started in the visitor's pass runs again for the target.

Guarantees, each pinned by a semantic matrix row:

- A global rewrite re-dispatches as the target: the target's pattern-scoped
  global middleware runs, pass-1 `ctx.set` values and cookies are kept, the
  target's route chain runs, and the original route's never does. `[RW1]`
- A rewrite unwinds: no code after `await next()` of the pass that rewrote
  runs, in global or route middleware; the target's chain runs once. A
  rewrite after a middleware's `next()` ran the route is an error. `[RW2]`
  The `rango.middleware` span treats the throw as control flow (success),
  like a thrown `Response`.
- A global-middleware rewrite of a mutation (a JS action, a no-JS form post:
  any non-GET, non-HEAD request) moves it to the target before the action
  runs: the target's global middleware sees the POST with its body, then the
  action runs once, then the target's route middleware and render, in JS
  and no-JS. With `rewrite(...).disallowMutations()` it is an error reported
  through `onError` (phase `"routing"`) before the action runs, worded as the
  refusal it asked for (`refused a mutation: .disallowMutations() was set`).
  A lock that returns a `Response` for mutations works in JS and no-JS.
  `[RW3]`
- A route-middleware rewrite of a mutation moves the re-render to the target
  after the action ran: the action runs once, the target's global and route
  middleware run, and the target renders, in JS and no-JS. `[RW5]`
- Route middleware sees that re-render as the page's GET, so a rewrite it
  makes only for GETs (`if (ctx.request.method !== "GET") return next()`)
  moves the re-render too, in JS and no-JS. `[RW11]`
- More than 5 hops, or a rewrite to the URL the pass is on (pathname and
  search), is a `RewriteLoopError`: `onError` (phase `"routing"`) and a 508.
  `[RW4]`
- A rewritten request never reads a PPR shell keyed by another URL: without
  a `.shell()` choice it renders live at the visitor's location, the
  target's shell warm or not (`requestShellBase` in `rsc/rsc-rendering.ts`;
  a navigation reports `BYPASS; reason=rewritten`). `[RW6]`
- A rewritten request never captures the target's shared shell: only a
  request on the target's URL does (a direct visit, a `router.prerender()`
  warm of it), so nothing its first pass set is baked into it. A capture
  descriptor exists only for a request `requestShellBase` gives a key.
  `[RW7]`
- `rewrite(...).shell("visitor")` keys and captures a shell per visitor URL
  (`visitorShellKey`: the visitor's URL partitioned by
  `rw:<target path+search>`, the route's own partition after it), captured
  with the visitor's location and `ctx.rewrittenFrom`
  (`_shellCaptureState.forVisitor`); the target's own shell stays its own.
  `.shell("target")` reads and captures the target's shared shell, as before
  #1146. `[RW8]`
- A navigation, prefetch or action from a page middleware rewrote diffs
  against the route that rendered the page, not the route the visitor's URL
  matches: `revalidate()` sees the target's params and URL, so a
  param-scoped loader holds and a same-page navigation re-renders nothing.
  `[RW10]`

RW6 and RW7 are one rule: a URL's shared shell is read and written only by
requests on that URL. The scar: a shared target shell renders the target's
pathname and the HIT tail replays it, while the browser hydrates
`usePathname()` from the address bar, so every warm rewritten visit
mismatched on hydration and no app code could fix it. The capture also
inherits the first pass's variables (`Object.create(reqCtx)`), so a value a
rewriting middleware set reached every direct visitor of the target.

Why does a mutation move at two different points? Because of where each
middleware sits around the action. Global middleware runs before the
action, so its rewrite arrives with nothing committed, and the mutation
moves to the target whole: pass 2 is a direct post to the target (the
target's global middleware, the action, the target's route middleware and
render), so the page a routing rewrite showed (a multi-tenant host, an A/B
split, a visitor URL no route matches) can call its actions. It used to be
refused, so that a naive lock that rewrites every method never ran a
mutation under maintenance; but that made every page a global rewrite
reached unable to post, and the action could only run on the visitor's
route, which the page on screen is not (#1145). A lock now says so on the
value: `rewrite(...).disallowMutations()` sets `mutationsDisallowed`, and
`applyRewrite` refuses that rewrite of a non-GET, non-HEAD request while
`reqCtx._actionRan` is unset, before anything runs. Can a request use the
move to get around a guard? No: the middleware picks the target, nothing the
client sends does, and the action runs after the target's global middleware,
which is what a direct post of the same action to the target's URL gets.
Server actions are not bound to routes, so authorization lives in the action
or in global middleware either way.

Route middleware wraps only the re-render after the action (flows 2 and 3),
so its rewrite always arrives with the mutation committed. Refusing it then
(as #1121 shipped) reported an error for a write that had already happened:
the caller sees the error UI, retries, and the mutation runs twice (#1145).
So once `reqCtx._actionRan` is set, every rewrite moves, `.disallowMutations()`
included, a global one on the target's pass too. That lock never refused
anything, so it is not silent: dev warns on every throw, and production logs
one `console.error` per isolate (`reportLateLock` in `rsc/rewrite-passes.ts`).
The handler sets it as soon as the action has run, to the JS
continuation or the PE outcome (form state, the failure and its boundary,
action id), and the target's pass re-renders from it instead of running the
action again. The pass-2 request is built as a GET pass's is
(`new Request(url, request)`: method, headers, body, workerd's `cf`), so a
mutation that moves before its action keeps its body for the action, a no-JS
form post keeps its body either way (the PE handler reads a clone), and a
form-field CSRF check passes on both passes. A JS action that ran consumed
its body, and `new Request(url, used)` throws, so that pass 2 is the same
request without a body and without its `content-type` (`bodylessRequest` in
`server/request-headers.ts`): a body check gated on the content-type passes
over the one pass that never runs the action. The
reverse is an error: a mutation whose body middleware read before its action
ran is refused (`rewriteNotSupported(..., "body-read")`), since its action
would run with no arguments. A moved action's `actionUrl` is the URL it ran
on, the target's; after a route-middleware rewrite it is the visitor's.
A failed action's error boundary is matched
on the target, not the visitor's URL, and renders inside the target's route
middleware, in JS and no-JS (`continuationForRewritePass` in
`rsc/server-action.ts`, `outcomeForRewritePass` in
`rsc/progressive-enhancement.ts`; `[RW9]`). The target's
guards run on that re-render, as on a direct visit; they never guarded the
action itself, since route middleware never wraps action execution. Only
the action and PE branches render from the outcome, so after the action the
target must be a page route: a response route, a redirect or no match on
pass 2 is an error (`terminalPlanResponse` in `rsc/request-stages.ts`), not a fresh POST that a response
route's handler would serve as a second mutation. Before the action no
outcome exists, so pass 2 is classified as any request: a response route
target serves a plain POST with its body, as a direct post to it would. A JS
action (`_rsc_action`) a global rewrite moved is the exception: only the
action branch runs it, so a response route, a redirect or no match on its
pass 2 is the same error, before the action runs. Served, it dropped the
action with no report, and a redirect told the client the target's URL. A
no-JS form post carries its action id in the body, which the router parses
only on a page route, so one moved to a response route still reaches that
handler with its body. Telling them apart would parse every rewritten form
or upload an API route receives, so that gap stays.

What does route middleware see around that re-render? The page's GET
(`[RW11]`). Each route middleware decides once per pass, and with the action
done it is deciding about the render. While it saw the POST, a routing
rewrite written for GETs (`if (ctx.request.method !== "GET") return next()`)
let the re-render through as the rewriting route, and the client replaced
the page on screen with it (#1145). A guard of that shape never guarded
anything: the action had already run. So `executeRenderWithMiddleware`
(`rsc/handler.ts`) and `rerenderAfterFormAction`
(`rsc/progressive-enhancement.ts`) hand route middleware
`actionRenderRequest(request)`, and its rewrite moves the re-render as above.
Only route middleware's `ctx.request` changes. The render keeps the POST it
always had, so `revalidateAfterAction`, the caches and the shell paths
behave as before. `getRequestContext().request` stays the POST. Global
middleware keeps it too, since it wraps the action. The GET is a copy, so a
header route middleware writes onto `ctx.request` no longer reaches the
render (`ctx.set()` is the channel for that). A route middleware that reads
the form body after a no-JS post now gets none. A response header set in its
GET branch now lands on the action's response, so a header that must stay
off mutation responses belongs in global middleware.

### Leaving a rewritten page

You might expect the server to know which route the page on screen came
from. It cannot: the rewrite was a middleware decision on an earlier
request. The next request names only the visitor's URL
(`X-RSC-Router-Client-Path`), and `resolveNavigation`
(`router/navigation-snapshot.ts`) used to match that URL for the page being
left. Under a rewrite it found the rewriting route, so `prevParams` were its
params (`{ "*": "public-1" }` against the target's `{ id: "1" }`): every
navigation from the page re-ran the route and its loaders, a `revalidate()`
param predicate never held, and `isSameRouteNavigation` was false (#1144;
actions had the same root, #1145).

So the payload of a rewritten request carries `metadata.rewriteTarget`, the
target's path and search (`payloadLocation` in `rsc/full-payload.ts`, from
the rewrite trail). The browser keeps it per history entry
(`HistoryEntryMemory.rewriteTarget`), so Back and Forward leave the right
page, and sends it as the `_rsc_rt` param on navigation, prefetch and action
requests from that page. `resolveNavigation` matches it for `prevUrl`,
`prevMatch` and `prevParams`; `isSameRouteNavigation`, `fromRouteName` and
the intercept `from` context follow, `currentUrl` and `nextUrl` share the
target's frame, and `ctx.rewrittenFrom` still gives the visitor's side.

Why a param and not a header? It is client state that shapes the diff, like
`_rsc_segments`: in the URL it is part of every prefetch key and every HTTP
cache key, with no `Vary` and no key folding, so a prefetch made on a
rewritten page is adopted only from a page with the same target.

It names only the page being left. What renders is matched from the
request's own URL and middleware, so a forged value runs and skips no
middleware; it can make the server re-render more or less of what the client
claims to hold, which `_rsc_segments` can already do. A value of another
origin, or one that does not parse, is ignored. It never names an intercept's
source: a navigation from an open modal names its source in
`X-RSC-Router-Client-Path` and leaves `_rsc_rt` out (`partial-update.ts`),
and a fill or an action from a modal sends both, so the server ignores it
beside `X-RSC-Router-Intercept-Source`.

Leaving a page, the server compares URLs the browser names (the header,
`_rsc_rt`) with the request's own, so `resolveNavigation` writes their query
the way URLSearchParams does (`formSearch`). The request's URL went through
it when the browser set `_rsc*` params and the server stripped them
(`?q=a%2Cb`), while the address bar keeps `?q=a,b`: compared as sent, every
navigation from such a page counted as a search change, rewritten or not.

The same goes for the `#fragment`. The browser sends its whole address,
anchor included (`/t/42#questions`), but never a fragment in a request URL, so
`nextUrl` has none. `resolveNavigation` drops it (`withoutHash`) from the
header, `_rsc_rt` and the intercept source, so `currentUrl` and `nextUrl` of
one address compare equal: a `revalidate()` rule written as "same address,
decide as usual" no longer held a stale segment because the page on screen
had an anchor. The fragment names no route, param or query, and nothing on
the server read it. Pinned by `testing/__tests__/client-path-fragment.rsc-test.tsx`,
`router/__tests__/navigation-snapshot.test.ts` and the action stale navigation
scenario (`tests/shared-e2e/src/action-stale-navigation-scenario.ts`, in the
test-app and cloudflare-basic).

Can two visitor URLs share one target? Yes: `/promo/a` and `/promo/b` can
both rewrite to `/landing`, and the target frame alone would hold the route
between them, though its render may read `ctx.rewrittenFrom`. So when the
visitor's URL moves, `matchPartial` sets `_visitorMoved` (`match-api.ts`,
`visitorUrl()` against the snapshot's `prevVisitorUrl`), and the default
revalidation counts it as a search change (`router/revalidation.ts`,
`match-middleware/cache-lookup.ts`): the route and its loaders re-run,
layouts stay held.

What this does not cover yet:

- A page the document cache stored from a direct visit to the target, then
  served to a rewritten visitor, carries no `rewriteTarget`: requests from
  it name only the visitor's URL, as before #1144. The stored bytes are the
  same for every visitor.
- An intercept opened from a rewritten page is decided with the target as
  its source, but the modal's later requests (its fill, a refresh, Back into
  it after a history-cache miss) name the source by its visitor URL without
  `_rsc_rt`, so an intercept `when()` that reads `from` sees the rewriting
  route there, and can reject on Back what it admitted on the open.
- Entering a rewritten page from its own target URL (`/item/1` to
  `/public-1`) holds the route, as before #1144, though `ctx.rewrittenFrom`
  changed: `_visitorMoved` is set only when leaving a rewritten page.
- A global rewrite written for GETs only leaves a mutation on the visitor's
  URL: the action runs on the visitor's route, if one matches, and its
  render replaces the page on screen. Global middleware wraps the action and
  decides once per pass, and nothing after the action runs it again. A
  routing rewrite of every method moves the mutation instead (`[RW3]`). The
  client names the page it shows, but only to find the page being left:
  re-rendering the target from it would let a request choose what renders.

Where the old and the new URL show:

- `ctx.url`, `ctx.pathname`, `ctx.searchParams` are the target's in pass 2,
  so pattern-scoped middleware and path checks decide on the rendered route.
- `ctx.rewrittenFrom` is the visitor's URL (the first one after several
  hops), a copy per context, `undefined` when nothing rewrote. It is a
  request-identity read, guarded like `cookies()`
  (`server/rewrite-trail.ts`): inside a `cache()` boundary or a `"use cache"`
  function it throws, and a loader's own `cache()` fill records it. A render
  other visitors may be served (`rendersForSharedAudience`: a PPR shell
  capture, a render the document cache stores) reads `undefined`, as a direct
  visit would, except a visitor-keyed shell capture (`_shellCaptureState.forVisitor`),
  whose key covers the URL; any other render that reads the visitor's URL is
  not stored by the document cache (`_payloadVisitorLocation`). A middleware
  ctx reads it plainly: middleware runs per request and is never stored.
- The payload's `metadata.pathname` and the SSR search and origin seed show
  the visitor's URL (`renderedLocation` in `rsc/full-payload.ts`), so the
  document hydrates against the address bar. `params` and `routeName` are the
  target's. A shared render shows the target, as a direct visit does: a
  `.shell("target")` capture (and the HIT tail that resumes it), and a render
  the document cache stores. A visitor-keyed capture shows the visitor's URL
  and stores it as `ShellCacheEntry.pathname`, which its HIT tail replays; the
  serve gate serves an entry only to a request whose rendered location it is.
- `x-rango-rewrite: <target pathname>` on the response; `rango.request` keeps
  the visitor's `url.path` and adds `rango.rewrite.target` and
  `rango.rewrite.hops`.
- A reload the router asks the browser for (`X-RSC-Reload`, version mismatch,
  app switch) points at the visitor's URL (`createReloadResponse` in
  `rsc/helpers.ts`, on `visitorUrl`).

Where a rewrite is not honored, and what it becomes:

| Thrown from                                                      | Result                                                                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| middleware after its `next()` ran the route                      | an error: "throw rewrite() before await next()"                                                                                |
| global middleware during a mutation, with `.disallowMutations()` | an error before the action runs, onError `"routing"`                                                                           |
| middleware that read a mutation's body, before the action        | an error before the action runs (read `ctx.request.clone()`), onError `"routing"`                                              |
| global middleware during a loader fetch                          | the `loaderError` response `load()` rejects with (500, the rule in the message), onError `"routing"`                           |
| a fetchable loader or its loader middleware                      | the loader's error response, onError `"loader"`                                                                                |
| a server action                                                  | the action's error (onError `"action"`); the Rewrite's message says "use redirect()"                                           |
| a route handler or a loader                                      | the error boundary / loader error UI; the message says to throw `rewrite()` from route middleware (middleware only, by design) |
| a returned (not thrown) `Rewrite`                                | an error: "throw it, don't return it"                                                                                          |

Caches: the document cache keys pass 2 by the target's URL, as a direct
visit; it lets a `Rewrite` through its `catch` (`isRewrite`), and a stale
refresh of a route that now rewrites reports nothing. Register a rewriting
global middleware before the document cache: a pass-1 HIT for the visitor's
URL would skip the lock. A cached target document carries the target's
pathname, so a component rendering `usePathname()` can mismatch on hydration
at the visitor's URL (the document cache's equivalent of RW6 is not built);
for a PPR shell that holds only under `.shell("target")`. A response route
under `cache()` whose route middleware rewrites hands the pre-handler
onResponse callbacks to the target's response (`response-cache-serve.ts`).
The client's prefetch and history caches key by the visitor's URL and are
not told about rewrites: a page prefetched before a lock keeps its prefetched
content for `prefetchCacheTTL`; `invalidateClientCache()` from the response
that lifts a lock drops stale entries.

## Async Context Propagation

The router uses `AsyncLocalStorage` to maintain request context across all
execution phases. This context is established once per request and remains
readable through async/streaming boundaries.

### Request scope (`router.use(...)`)

Bindings set by global middleware are request-scoped. They are visible to:

- global middleware (subsequent `.use()` handlers)
- route middleware
- route handlers, layouts, orphan layouts, and parallel slots
- loaders (via `getRequestContext()`)
- server actions
- intercept handlers
- async server components, including after `await`
- streamed components behind `loading()` boundaries

### Render scope (`middleware(...)` in `urls()`)

Bindings set by route middleware are render-scoped. They are visible to:

- route handlers, layouts, orphan layouts, and parallel slots
- loaders (via `getRequestContext()`)
- async server components during the render pass
- post-action revalidation renders (route middleware wraps revalidation) —
  pinned by the `[A1]` semantic matrix row
- PE full rerenders (route middleware wraps the rerender) — pinned by the
  `[A2]` semantic matrix row

Initial-render visibility of middleware context vars and cookies to layouts
and loaders — request scope and render scope alike — is pinned by the `[MW1]`
semantic matrix row.

Route middleware does **not** wrap action execution. Actions see only
request-scoped bindings from `router.use(...)`. This is a hard contract
boundary, not an accident.

Route middleware has two placement modes:

- **Sibling mode** — `middleware(fn)` or `middleware([fn1, fn2])` attaches
  middleware to the parent entry (layout, path, etc.).
- **Wrapping mode** — `middleware(fn, () => [...])` or
  `middleware([fn1, fn2], () => [...])` creates a transparent layout that
  scopes the middleware to its children only.

The variadic form `middleware(fn1, fn2, fn3)` is not supported. Use
`middleware([fn1, fn2, fn3])` to pass multiple middleware.

### Intercept scope

An intercept sees the bindings of the target route's middleware, the same ones
a direct navigation to that route sees; it has no middleware of its own
(flow 4). Direct navigation to the target renders the full page with no
intercept. Pinned by the `[I2]` semantic matrix row.

Soft navigation triggers the intercept only when the route's `when()`
selector returns true for the navigation's `from`/`to` locations
(`{ url, params, routeName }`); when it returns false, the
soft navigation renders the full target page with no intercept. Pinned by the
`[I1]`/`[W1]` semantic matrix rows.

A server action from an open intercept re-renders the intercept whose slot the
client holds (`findInterceptForRoute` in `router/intercept-resolution.ts`),
not the first one declared for the route. A `parallel()` default of the
intercept's slot name on the same layout holds that slot id whether or not the
intercept is open, so with several held intercepts those are set aside and a
single one left is selected, `when()` not evaluated (it stays open when its
`when()` would now reject). `when()` runs only to choose between several left
(two that fill one slot share its id), with `from` the intercept source the
action sends; when every held slot has a default, between all of them. The
held intercepts are collected under the route's own name and its local name
inside `include()` in one walk, own name first: a held own-name id must not
select before the local name is looked at. Pinned by
`src/testing/__tests__/action-intercept-selection.rsc-test.tsx`.

### Async and streaming limits

Async server components inherit the request ALS through render and streaming.
`getRequestContext()` remains readable after `await` and inside streamed
children behind `loading()` boundaries.

However, late streaming may hit separate feature-specific mutation limits.
Handle data (`ctx.use(handle)`) is accumulated into a `HandleStore` that
settles independently. Read probes (reading context variables) are safe
throughout streaming; mutation APIs (like handle pushes) have their own
deadlines documented in `server/handle-store.ts`.

## Fetchable Loader Middleware

Fetchable loaders accept per-loader middleware via the object form:

```ts
createLoader(fn, { middleware: [authMw, rateLimitMw] });
```

This middleware runs **only** on `_rsc_loader` fetch requests (client-initiated
`load()` / `useFetchLoader()` calls). It does **not** run during:

- SSR render-time `ctx.use(loader)` execution
- Navigation-triggered loader resolution
- Build-time pre-rendering

The execution path is:

```text
_rsc_loader request
  -> global middleware (router.use)
  -> fetchable loader middleware (per-loader)
    -> loader function
```

This is intentional: during SSR, the loader runs inside the route middleware
scope and inherits its protections. The per-loader middleware exists to guard
the standalone fetch endpoint, which bypasses route middleware entirely.

## Client Refresh Fan-out

This is a **client-only** contract: which mounted `useLoader` / `useFetchLoader`
reads observe the result of a `load()`. It is independent of the server
execution model above and of `cache()` / `revalidate()`; it never changes the
request sent to the server. Owned by `src/use-loader.tsx` + `src/loader-store.ts`
(a `LoaderStore` per router: the `NavigationStore` owns it as `store.loaders`, and
hooks reach it through `NavigationStoreContext`). The store is partitioned into buckets;
each bucket key is `loader.$$id`, or `loader.$$id + key` when the hook is given
an explicit client refresh `key`. Buckets of one loader form a family (indexed
by `$$id`) so a route-context reset can clear them together.

| `load(...)` call                     | No `key`                                        | With `key`                         |
| ------------------------------------ | ----------------------------------------------- | ---------------------------------- |
| `load()` (or GET, no params/body)    | shared by `$$id` iff loader is in route context | shared by `$$id + key`             |
| `load({ params })`                   | local to the calling hook                       | shared by `$$id + key`             |
| `load({ method: non-GET })` / `body` | local to the calling hook                       | local to the calling hook          |
| loader not in route context          | local to the calling hook                       | shared by `$$id + key` (ephemeral) |

`isLoading` and `error` follow the bucket, with one navigation-driven addition:
a route-context reader whose content is HELD on screen by a transition commit
(browser/partial-update.ts) while its loader is still streaming reports
`isLoading: true` until that commit lands. Every transition commit goes through
`commitInTransition` (browser/partial-update.ts; `renderRoute`'s navigate() in
testing/render-route.tsx reuses it for a `transition()` chain), which calls
`store.loaders.announcePendingStreams(segments)` INSIDE its `startTransition`:
that registers each loader segment whose data is still a pending promise
(settled Flight chunks — cached/reused segments, forceAwait lanes — are skipped
via `unwrapsSynchronously`, thenable-status.ts) and fires each route-context
subscriber's `onStreamPending`; the hook answers with a `useOptimistic` pin —
React renders it urgently and reverts it in the commit that brings the new
data, so the flag never flashes `false` on the old data (the stream settles a
beat before React commits, and a suspended navigation lane is excluded from a
transition batch, which rules out a timed release). Urgent commits (cold nav
mounting new segments) skip the announce: nothing is held there. Ephemeral
readers subscribe without `onStreamPending` and are never pinned.
`throwOnError: true` render-throws are
scoped to the **originating** hook: a shared error is thrown only by the hook
whose `load()` produced it (matched on the bucket's `requestId`); co-bucket
siblings expose it via `error` without throwing. A successful follow-up `load()`
clears the shared error.

Bucket reset has two boundaries:

- **Sticky buckets** (any route-registered reader subscribed) reset on
  route-context change via `clearFamily(loaderId)` — navigation / action
  revalidation re-seeds them from fresh `loaderData`. A route-context change
  is loader data the server sent anew. A landed page read's result is not:
  an update that kept the loader (an action that did not re-run it) builds
  its tree from the page's history entry, so it can hand a reader a read's
  result as the loader's data, and that changes nothing for the reader. Its
  newest read, a read in flight, `isLoading` and a failed read's `error`
  stay (how, below the bucket list).

  Limitation: a result that is a string, a number, a boolean or `null` has
  no identity to record, so a commit that hands it back still resets.
  Limitation: a commit resets a reader only when it hands the reader other
  data. A navigation onto another page usually does, Back and Forward
  included, and always when the entry it shows holds a result the previous
  page also held (that makes the result shared), so it resets as before,
  even when it kept the loader. When both pages' entries hold the held
  layout's data as one object, the reader's data does not change and nothing
  resets, as before: a read sent on one page can still show on the other
  after Back. This is a known limit the read-result mechanism does not
  touch. A navigation to the URL on screen rewrites that page's own history
  entry, so it counts as an update of the page: its newest read and a read
  in flight stay.
  Limitation: two readers of one loader on different buckets (a plain reader
  beside a `key` reader) each keep their own refresh across such an update,
  as each bucket does; the tree hands both the newest read that landed.

- **Ephemeral buckets** (only ever read by hooks with no route context — keyed
  `useFetchLoader` of an unregistered loader) have no route-context trigger, so
  they are reference-counted: dropped once the last subscriber unsubscribes
  (deferred a microtask, cancelled on resubscribe, held until any in-flight load
  settles). A persistent reader outside the outlet keeps its value across a
  navigation; a route-scoped reader's value is reclaimed on unmount.
- **Owned buckets** (the private `$$id::__rg<n>` bucket of a grouped read with
  no `key`) are sticky while their one reader is mounted, so they reset with
  the family, and are dropped like an ephemeral bucket once it unmounts
  (`subscribe(..., { owned: true })`). No other reader names the bucket and a
  remount takes a new one, so without the drop every mount left one behind
  for the rest of the session.

How does a reader tell, during render, that handed-back data is its own
page's refresh? By one invariant: a result that only one page's entries have
ever held can reach a reader only through that page's trees.
`LoaderStore.landed` records the page a result landed on (the one it was sent
from, `beginPageRead`). `LoaderStore.heldBy` marks it shared the moment an
entry of another page holds it (`cacheSegmentsForHistory`), and a shared
result is no page's own. A commit that shows another page writes its entry
before it emits its tree, so the mark is made before any tree of that page can
hand the result to a reader. A `prefetch: false` fill emits its tree first and
rewrites the entry after (`partial-update.ts`), but it stays on its page and
carries only data the server sent. Each bucket snapshot carries the page its
latest request was sent from (`page`), and `LoaderStore.readPage` answers the
page a result is exclusive to.

One rule, `LoaderStore.owns`, says whether a bucket's value or its latest
request is a reader's: its data is in that one's owner set (`valueFor`,
`requestFor`), or it is a result exclusive to the page the value is a read of,
or the request was sent from. `use-loader.tsx` applies it during render. When
the data changed, the reader's local state resets as before, then
`LoaderStore.adopt` applies the same rule to each sticky bucket of the family
and keeps exactly what is the data's: a value or a request that is the data's
keeps its state, owned by the readers' current data; one that is not is
dropped as `clear()` drops it (a dropped request's reply can no longer
commit), and a bucket that keeps neither is cleared. Why judge them apart?
Page a's read can sit in the bucket as its value while page b's read is in
flight, or the reverse; keeping both for either one would show one page's read
on the other. Only when no bucket keeps anything does `clearFamily` run.

**Cross-loader refresh groups.** `key` partitions readers of one loader; the
`refreshGroup` option + `useRefreshLoaders()` refresh **different** loaders
together. A read may be tagged with one group name or several (`refreshGroup` is
`string | string[]`), and the inverted hook takes the group(s) at call time:
`useRefreshLoaders()` returns `refresh(groups: string | string[])`. The store
keeps a `groups: Map<name, Set<bucketKey>>` index, with membership refcounted per
subscriber on each entry (`entry.groups: Map<name, count>`) so a bucket can belong
to several groups at once — whether from one read carrying multiple tags or
different reads tagging the same keyed bucket — and leaves a group only when that
group's last subscriber unmounts, independent of subscribe/unsubscribe order.
`refreshGroups(names)` unions the member buckets across every named group (deduped
by bucket key, so a bucket in two of the named groups fetches once), runs each
member's registered plain-GET thunk (current route URL, no params/body),
`Promise.allSettled`s them, and rejects with an `AggregateError` on any failure.
Group refresh never render-throws — failures surface via each member's `error` and
the returned promise; handle them at the await site. It is GET-only by design: a
group spans heterogeneous loaders, so there is no coherent params or aggregate
return type.

A grouped reader with **no explicit `key`** is given a private per-hook bucket
(`loader.$$id::<private>`) rather than the bare `loader.$$id` bucket. Otherwise a
group refresh would write the shared loader-id bucket and leak into unrelated
unkeyed reads of the same loader, which the fan-out table keeps local. Sharing a
value within a group is therefore opt-in via a common `key`.

**Handle values from a read.** Every `_rsc_loader` read (`load()`, a group
refresh) runs the body with the request context's segment pinned to the
loader's id (`rsc/loader-fetch.ts`), so `ctx.use(Handle)` pushes, the body's
and those of the loaders it reads, land in one bucket, and the reply carries
it as `handles` beside `loaderResult`, with `pushedBy`, the loader whose run
pushed each value. The read's ctx runs a loader the body reads with
`ctx.use()` inside that loader's body scope, as a render does
(`loader-resolution.ts`), so `getHandlePushOwner` names it. The reply holds
what the body pushed by the time it returned: the lane then closes the
loader's bucket (`HandleStore.closeSegment`), and a later push (a timer, a
promise the body did not await) records nothing and warns in development,
once per read, that it came too late.

A read's values travel with its data, by one rule: the history entry is the
page as the screen shows it, so a change to what the page shows (its data and
its handle values) is decided once, by the rule that decides its data, and
the entry is written from that same unit (`browser/fetched-loader-handles.ts`).
A read lands exactly when its data lands: the loader store accepts the result
into the reader's bucket (the bucket's newest request, not cleared by a
route-data change: `LoaderStore.holdsRequest`), and an entry of the page the
read was sent from still holds the loader data the read was requested for, by
identity (`NavigationStore.beginPageRead`). The page's entries are the key
the read was sent from, the twin keys of a shallow navigation, and any entry a
later commit wrote in their place (an action on the twin key writes a new
array there): the read lands on each that still holds that data, so the
screen and both keys agree. When the loader store drops the
data, nothing else is written anywhere. The bucket's newest-request gate is
per router (each router's `NavigationStore` owns one `LoaderStore`), so two
routers on one page never cross. Within one bucket, a newer read that fails
leaves an older one unapplied, its data and its values together: the page
keeps what it showed, as a navigation superseded by one that fails does.
Reads of one loader under two buckets (a `key` and the plain bucket) each
land with their data; the last to land writes the values and the entry.

When a read lands, the entry keeps its data: every loader segment of the
entry that registers the loader is swapped for a copy carrying the read's
result, in place in the entry's segments array, so the twin keys of a shallow
navigation share it and a `prefetch: false` fill still finds its entry. That
is every segment, whatever data each held (a held layout copy beside a re-run
route copy): the read captured each one's data when it was sent, as the
loader store's bucket shows the result to every reader it was requested for.
The store records the read by loader id on the page, and every later write of
the page's segments (a commit onto the page, a shallow navigation's copy, a
fill) carries it over: a loader segment that still holds the data the read
replaced, or an earlier read's result (a commit that reconciled from the entry
before several reads landed), takes the newest read's data, and one the server
sent anew ends the record (the loader re-ran). Back then renders the restored page with the read's data
as its route data, so every reader shows it from its first frame. The values
apply live once their pending pushes settle, while the entry still holds this
read's data and is the page on screen, and the entry's copy is written from
the live state in that moment, to every key of the page
(`setLoaderReadHandleData`'s `applied`). During the hydration window that is
when the window closes, and the entry takes the read's data with them. Off
screen, the values go to the entry directly, through the same merge.

A read's values go to the first segment that holds the loader's earlier
values, else the first that registers it, and replace the loader's values in
every segment that registers it (`mergeLoaderReadHandleData`,
`handles/pushed-by.ts`, the partial merge with the loader as the run that
ran). A value another loader the page registers pushed is left out: that
loader's own run, which the read did not refresh, keeps its values. A loader
no segment registers has nowhere to file them: they are dropped, with a
development warning. Only a read the page itself would make applies them: a
group refresh, or a `load()` / `refetch()` with no `params` and no body (GET)
(`isPlainRefetch` in `use-loader.tsx`), into a loader store bucket a reader
with route context reads (`LoaderStore.hasRouteReaders`). A `load()` with
`params`, a body or another method reads data the page does not show: its
result goes to the reader, and its pushes are not applied. A plain `load()`
from a reader with no route context (a `useFetchLoader` outside the page's
route tree) is local the same way, even for a loader the page registers: a
value applies only when it has a segment to belong to, and that read's data
belongs to no segment of the page. Its pushes are dropped with a one-time
development warning that points at refreshing the page's own data, or
`useRouter().refresh()`. Such a reader that shares a `key` with a reader
inside the route refreshes the page's data in that shared bucket, so its
read is the page's and applies its values.

A late document push (`metadata.handlesLate`) yields the document render's
full state, so it is merged, not swapped in: its values replace every run's
except those of the loaders a landed read refreshed since the document
(`mergeLateHandleData` in `handles/pushed-by.ts`, the read-refreshed set being
the page's read record). While the page is on screen the push goes through
the live store first (`EventController.setLateHandleData`, waiting in the
hydration window like any handle write) and the entry is written from the
result, to every key of the page; off screen it goes to the entry directly,
through the same merge. During the hydration window the entry also takes it
at arrival, through the same merge: a commit made in the window (a link to
the page, a navigation that takes a shared segment's pushes) reads the page
from its entry (`liveHandleDataForCache`), and would otherwise lose the push.

## Client Route-State Commits

This one is client-only too: which React commit brings the router's hook
values to the screen. The rule is that route state commits with the page it
describes. If React holds a navigation's page (a `transition()` route, a
same-route search change, a fully prefetched click, a handler still awaiting
its data), every router hook keeps showing the page being left until the
destination commits. A reader of two hooks never sees half of each.

Here is how each hook gets there:

- `usePathname`, `useSearchParams`, `useParams`, `useInterceptSource` and
  `useNavigation` take the destination in the lane of the tree.
  `NavigationProvider`'s update subscriber calls
  `EventController.flushRouteState()` inside the payload update, so the
  controller's notification runs in that update's lane rather than on its
  debounce timer (#1164; see the route-state atomicity entry in
  `feature-map.md`). The four URL hooks take the release too, on the handle
  channel, and compare it as `useNavigation` does (below). The five share one
  setter, `useRouteState` in `browser/react/use-route-state.ts`; the URL
  hooks read through its `useUrlValue`.

  `useInterceptSource` reads the page under an open intercept, which the
  controller keeps beside the location: `NavigationHandle.complete` and
  `setLocation` take the location and the source together (a required
  argument), and every commit site passes the source its history entry
  records (`navigation-transaction.ts` commit: the entry's `intercept` /
  `sourceUrl` marks; a back/forward: the restored entry's). So the source
  moves only where the location does, with it, and a back/forward reads what
  the first visit wrote. A document load starts at `null`, as start-up drops
  the entry's marks. Every error tree sets it to `null` before the tree is
  handed over, in the one place they all pass through
  (`network-error-handler.ts` `emitErrorToBoundary`, which takes the
  controller): a navigation, back/forward or refresh that fails, a redirect
  loop, a `prefetch: false` fill that fails and a lost action whose error
  nobody handled (R2 of "After a Server Action: Which Page Gets the Write").
  A lost action whose error the app handled draws no error tree, so the
  source stays.
  The error tree is the root, so it replaces the whole page, the page under
  an intercept included; the location stays the entry history is on. An
  error boundary the server renders inside the tree (a segment that threw,
  an action's error boundary) is part of the page's commit and leaves the
  source as that commit set it.

- While React holds a page, `useNavigation` applies one rule per field. It
  listens for the same "anchor" and "release" signals as `useHandle`
  (below). Between them, every notification that carries no signal goes
  through `hold()` in `browser/react/use-navigation.ts`: work that starts
  shows at once, what settles waits for the page.

  | Field          | Shows at once                                  | Waits for the held page |
  | -------------- | ---------------------------------------------- | ----------------------- |
  | `state`        | `"loading"`                                    | `"idle"`                |
  | `isStreaming`  | `true`                                         | `false`                 |
  | `isNavigating` | `true`                                         | `false`                 |
  | `pendingUrl`   | a URL (a newer click)                          | `null`                  |
  | `location`     | a location the notification moves (a commit's) | the page on screen's    |

  The hook sets the merge as an urgent updater,
  `base => hold(base.state, live, moved)`. The urgent render folds it over
  what the screen shows, so a newer click's `"loading"` and `pendingUrl`
  appear at once; React rebases the same updater onto the held page's state
  when that page commits; and the release re-reads the controller in the
  provider's layout effect for that commit, so the settled values commit in
  the same task as the page, as a nested update. Never a transition of its
  own: one would start a view transition inside any `<ViewTransition>` whose
  class does not resolve to `none` for a commit with no types
  (`transition({})` does), and could commit ahead of the held page and take
  its types.

  The release's value is compared with the state React renders it on,
  never with what the hook set last. The anchor's set is held with its
  page, so it is not on screen: an urgent page that ends the hold (a
  gated-off commit, a back/forward without `transition()`, a fill whose
  answer changes the tree) brings values equal to it. Compared with that
  set, the release was dropped, and the urgent page showed with a selector
  still reading the held screen's `"loading"` or location until React
  committed the anchor's set after it. A release that finds every set the
  reader made committed, with the release's value, sets nothing: the
  updater would render each reader once more, on every page, only to bail
  out. The hook tells by a ref its layout effect writes with the committed
  value (`useCommitted` in `use-route-state.ts`).

  The rule is every route-state reader's, not `useNavigation`'s alone. The
  URL hooks compared the release with their own last set, and so did
  `useCommitAnchoredState`: on a gated-off commit to the URL React held, the
  page's first screen showed `usePathname()`, `useParams()`,
  `useSearchParams()` and a `useSegments()` selector reading the page being
  left, while `useNavigation().location` read the page's. They
  now share the setter above, and `useCommitAnchoredState` sets its value
  again when a release finds it not committed. `useHandle` never showed that
  frame, since from the anchor it sets nothing in the page's lane
  (`waitForRelease`, below), and takes the same check. The cost is React's
  queue: the urgent page renders each such reader once, and React renders it
  again for the held lane it still has queued, to bail out.

  For that bail-out to hold, a URL hook's read that equals the value it is
  set over keeps that value (`useUrlValue`). The release that ends the hold
  then sets the held page's own object, not a fresh read of the same URL,
  and React's render of the held lane ends on that object too. With a fresh
  read, `useParams()`, `useSearchParams()[0]` and an object selector changed
  identity twice for one value, once with the urgent page and once with the
  held lane, and an effect keyed on one of them ran twice.
  `render-route-url-hooks-commit.test.tsx` pins every reader shape, the
  render counts and those identities; the `hook-fields` e2e samples every
  frame.

  The anchor's value is compared with what the hook set last, as an
  ordinary notification's is. It sets inside its page's transition, and
  that render processes every set so far, so the last set is the state it
  lands on. What needs the anchor's set is a second anchor while a page is
  held (a newer click's page): the hook's last set is then the held merge,
  and the anchor's set brings that page's own values into its commit. Without it, the page
  committed beside the held `"loading"` and its layout effects ran before
  the release brought idle. Comparing the anchor with the rendered state
  too had every reader set state inside that transition, changed or not,
  and React's dev-only warning "Detected a large number of updates inside
  startTransition" fired on a page with more than 10 readers.

  You might ask why a rule per field, and not per reader. That is what this
  replaced, and it tore: whether a field settled with the page depended on
  whether that reader happened to have a value React had not committed yet
  (it then entangled the settle with the page) or not (it set it urgently).
  A progress bar reading `isStreaming` through a selector had nothing held
  at the anchor, so it dropped when the response stream ended, while a
  status line reading the full state kept `isStreaming: true` over the same
  page until it committed (the `hook-fields` e2e).

  `idle` waiting is the case that found the rule. The idle that arrives
  between anchor and release comes from an action that settles, or a newer
  navigation that ends with no page (an external redirect, a redirect
  payload the client blocks, a router reload, a failure whose error tree is
  handed over in a transition and anchors like any other tree,
  `network-error-handler.ts`). Set urgently, it committed over the page
  being left with that page's URL, and #1164's filter chips showed the
  removed chip again until the page arrived (hook-lock rows S10 and S8, the
  `nav-idle-overlap` e2e). An action's own commit anchors too, so the idle
  that ends an action arrives with the action's revalidated tree (S9). A
  failure's idle arrives with its error screen; while a `<form action>` is
  pending, React entangles the error tree's transition with it, so
  `loading` lasts until the action ends and the error screen commits. A lost
  action is the exception: its call has ended, and whether a screen follows
  depends on its caller (R2 below), so its `idle` does not wait for one and
  may show for a frame over the page it was sent from.

- `location` is the page on screen until the next page shows; `pendingUrl` is
  the page being fetched. The controller's location moves when a navigation
  hands React its page, and that page's flush carries it in the page's lane.
  A newer click while React holds that page sends an urgent update
  (`loading`, its `pendingUrl`) whose state already names the held page's
  location. While a value of the reader's is held, an update that does not
  move the location itself is an updater that keeps the `location` of the
  value it replaces in React's queue: the screen's in the urgent render, the
  held page's when React rebases the update onto that page. So the click
  shows its `loading` and `pendingUrl` at once over the page on screen, and
  the location moves only with a page that shows; a held page the newer page
  supersedes never shows, and its URL is never `location` (hook-lock row L2,
  `render-route-navigation-idle.test.tsx` and the `nav-idle-overlap` e2e). A
  selector of the location alone was never affected: its value does not
  change at the click, so nothing is set.
- Work that starts during the hold (`loading`, a newer click's `pendingUrl`)
  and reaches the hook from the timer is still set urgently: it is shown at
  once, and React rebases it over the held page's update, so the page commits
  with `loading` and the release brings `idle` right after it. Without a view
  transition that is the same task, before the browser paints. In a view
  transition the release runs in React's layout phase inside the
  transition's update callback, and React renders it when the transition's
  `ready` resolves. The DOM holds `loading` over the new page from the update
  callback to `ready`, so the browser captures the new state with it. The
  `nav-idle-overlap` e2e samples every animation frame and has seen none with
  it; the new image is live, and sampling cannot tell whether the animation's
  first painted frame shows it (recorded as unproven, not worked around).
- `useHandle` and `useSegments` learn from the same flush how the page is
  handed over (`useCommitAnchoredState`, `browser/react/use-handle.ts`), and
  one rule covers both: route state commits with its page, and handle values
  are the exception, because they can carry a promise that suspends. The
  payload's own handle data comes after the flush: a history-cache page's
  pushes (`cachedHandleData`) are set right after it and flushed again, and
  streamed ones arrive a little later. An urgent page gets a "release"
  signal: a value that arrives before React renders it is set at default
  priority, in the page's lane, and commits with it, where the page's effects
  read it (an analytics page view keyed on the URL; the vite-rsc-demo `gtm`
  e2e failed on a version that held these too). A page in a transition
  (`NavigationUpdate.inTransition`, set by `commitInTransition`, an action's
  commit, a cached back/forward's and an error tree's) gets an "anchor"
  signal. `useSegments` sets the anchor's own change in the page's lane, so
  its path and location commit with the page and its effects read them; a
  value that arrives after the anchor waits. Segment ids are such a value:
  they come with the payload's handle data, after the flush, so a reader
  whose value did not move at the anchor gets them right after the page's
  commit. `useHandle` passes
  `waitForRelease`: from the anchor every handle value waits, the anchor's
  own included. In the page's lane, a crumb whose `content` suspends in an
  already-revealed `<Suspense>` would hold the whole page, and on a second
  click over a held page it did (HD4). Location cannot suspend,
  so `useSegments` keeps it with the page; when it waited too, a layout's
  effect read the new pathname with the clicked-through page's path. `NavigationProvider`'s layout effect, in the commit that
  brings the payload, calls `releaseRouteState()`, and the readers apply
  what waited, synchronously, in the task that commits the page. The page's
  own effects have run by then and read the previous handle values. Without
  view transitions the browser has not painted yet. With view transitions
  on, React renders the release's update when the transition's `ready`
  resolves: the transition captures the new page with the page being left's
  crumb and title (never the clicked-through page's), and the value applied
  at `ready` is the latest the controller holds: the destination's once its
  handles have arrived. A transition entangled with the page's
  would put a waiting value in its commit, but one set after React rendered
  the page and before its view transition's mutation misses that commit and
  starts a view transition of its own. A reader whose value did not move
  sets nothing and does not render (the `hook-render-stability` e2e pins
  that: an earlier version gave every reader an update in the page's lane
  and re-rendered all of them on a search change).
- Equal content keeps its reference. `useCommitAnchoredState` compares a
  new value with the one it holds by `samePushValue`
  (`handles/client-pushes.ts`), the rule client pushes are compared with:
  arrays and plain objects by entries, React elements by type, key and
  props, dates by time, anything else (a promise, a URL, a function, a
  `Map`) by identity, nothing past 32 levels. An equal value sets nothing,
  so a `useHandle` reader keeps its reference across a re-delivery (an
  action's revalidation, a refresh, a Back/Forward, a late push, a client
  push that changes nothing it collects) and an effect keyed on it does
  not run again; a `useSegments` selector's result follows the same rule.
  It only decides whether a value moved, never when: a changed value takes
  the path above. One level of own keys used to rebuild every array of
  objects on each delivery, and made any two URLs or dates equal.
  Limitation: a value holding what Flight decodes fresh on each response
  is never equal to its re-delivery. A client component element's type
  decodes as a new `react.lazy` reference, async server content decodes as
  a new lazy value, and a nested promise is a new promise, so a crumb with
  `content: <OrderIcon />` gives the trail a new reference every time. The
  router does not read lazy payloads to make them equal; the skills tell
  the reader to key on a primitive (a crumb's `href`) instead. The walk
  remembers pairs found equal once it has visited 64 object pairs, so a
  sub-object Flight keeps shared costs once, not once per path to it.
- A client handle push (`usePushHandle`) commits with the render that made
  it, and that rule beats the anchor's wait. The pusher publishes its
  render's values from its layout effect into the controller's client layer
  (`setClientHandle`), kept apart from the server's handle data, and every
  `useHandle` reader merges them after the server's values of their segment
  when it reads (`withClientHandles`). Readers hear the publish at once, in
  that layout effect, so the update commits before the browser paints; a
  reader subscribes in a layout effect of its own, so one mounted in the
  same commit as the pusher reads the value before paint too (the
  `push-handle` e2e samples every frame of a navigation that mounts both).
  While a page is held, a client push comes from the page on screen (the
  held page's components have not committed), so the reader merges it with
  the server state shown there (`getHeldHandleState`, taken at the first
  "anchor" before the payload's handle writes, cleared at the release) and
  sets it at once (`useCommitAnchoredState`'s `now`), instead of waiting for
  the held page. A `load()` during a held navigation used to paint the new
  data beside the old title. The held page's own pushers publish in its
  commit, before `NavigationProvider`'s layout effect releases, so the
  release's update and theirs commit together. The client layer is hidden
  during the hydration window (the document's HTML has the server's values)
  and is never written into a history entry. Two pushers of one handle in
  one segment follow tree order, not commit order: a sibling that suspends
  commits after the one behind it, so a join renders every pusher of that
  segment again, in one sync commit before paint, and their layout effects
  publish in tree order. Limitation: a pusher nested inside another of the
  same handle comes before it (React runs a child's effects first), so the
  outer one wins a last-wins collect. A pushed promise keeps its place and
  shows nothing new until it settles, as a server push(promise) on a
  navigation.
- `useLinkStatus` shows work at once and settles with the page. It sets its
  value in the lane of the notification that carries it and starts no
  transition of its own. The click's notification runs in a task of its
  own, so `pending: true` commits urgently. A link's `pending` ends when
  `tx.commit()` clears the navigation, which the flush above delivers
  inside the page's update, so it ends with the page. A link reads the
  visible navigation in flight (`getCurrentNavigation()`, none for a
  `skipLoadingState` one). A `<Link>` click names the link instance
  (`_linkId`, the Link's `useId()`, carried through `followServerRedirect`),
  and only that link is pending: two links to the same URL do not both
  light up. A navigation no link started (Back/Forward, `router.push`, an
  action's redirect) matches by URL: its URL, or the URL a server redirect
  led it from (`_redirectFrom`, set in `followServerRedirect`), so the link
  stays pending through the hop. It sets its value once per navigation, so a
  newer visible one ends a link whose `false` React still holds with an
  earlier page; an action's background refetch does not.
- One rule covers `useLinkStatus` and `useNavigation` alike: a notification
  commits in the lane that carries it. The click's own notification, an
  abort's and a newer click's go out on the controller's timer, in a task of
  their own, so they commit urgently. One that another flow's commit (an
  action's, handed to React before the timer fired) flushes inside its
  transition commits with that commit, which React may hold: a start, a
  newer click and an abort alike, for both hooks in the same frame
  (`src/__tests__/use-link-status-commit-lane.test.tsx`). That is a known
  trade, not the design: a click whose start notification is flushed inside
  another flow's held commit shows its spinner, and `loading`, when that
  commit lands, even if it was aborted meanwhile; the release then brings
  `idle`.
- Where the two differ, each answers its own question. A link's `pending` is
  that link's navigation: one aborted on its own task ends it at once, since
  nothing React holds is that link's page.
  `useNavigation` is the router's: while React holds a tree the router handed
  it (a page, an action's tree, an error screen), `idle` waits for that tree
  (above). So a link aborted on its own task while another flow's commit is
  held reads `pending: false` beside `state: "loading"` until that commit
  lands. That frame is not a contradiction: it is the one every link that is
  not the destination reads during any navigation ("a navigation aborted
  while another flow's commit is held" in the same test file).
- `useAction` values never wait for a page. Action notifications go out on
  `notifyAction`'s timer, which `flushRouteState()` does not flush, and
  synchronously from `abortAllActions()` (called from an action's error path
  in `server-action-bridge.ts`); neither runs inside a
  transition. So every state commits urgently, also while React holds a page,
  and the hook starts no transition of its own.
- A settled call stays until its action's next call starts.
  `doSettle`'s 100 ms cleanup takes it out of `inflightActions`, which the
  concurrent-action bookkeeping reads (#675), unless a later call of the same
  action already started, and keeps a trimmed snapshot in `settledActions`,
  one entry per action id; `getActionState` reads both maps and `startAction`
  deletes the action's entry. `startAction` flags every earlier call it
  hides, so at most one call matches a reader. So
  `result`, `error` and `revalidationError` read the same in every reader,
  one that mounts after the settle included, through navigations and
  Back/Forward. The next call reads `loading` with none of them.
- Both hooks used to pin with `useOptimistic` in a `startTransition` of
  their own. React commits the revert of such a pin on its own, as a
  transition-only commit, which took the types queued for a held page (a
  server action during the wait left the page with none) and could start a
  view transition with no types; the link's release also ran in the sync
  lane at the response's start, so the spinner ended before the page
  showed.

One case is outside this rule on purpose (#1046): a component
that first mounts while a transition page is held (a dropdown opened on the
old page, a lazy component or a `<Suspense>` resolving during the hold) reads
the destination's values from every hook, because each hook seeds its first
value from the router's live state (for example the `useState` initializer in
`browser/react/use-navigation.ts`). Components already mounted are not
affected. A fix would give every hook a second path to its value and an extra
render after paint on every fully prefetched click's new page. Pinned by
`src/testing/__tests__/render-route-late-reader-commit.test.tsx`.

You might wonder why the payload's values are not simply put in the tree's
lane, where React would commit them with the page. We tried that: a crumb whose
`content` is a promise read with `use()` inside a `<Suspense>` that is
already showing content re-suspends, and React holds the whole transition,
page included, until the promise resolves (2.4 s instead of 0.4 s in the
`handles-commit` e2e; a history-cache page whose crumb was still pending did
the same until its pushes moved after the flush). Putting it in a lane of
its own was the original bug:
that commit landed ahead of the held page, put the destination's title and
crumbs over the page being left, and took the page's transition types.

Transition types follow from this. React keeps one queue of types per root,
and the first transition commit takes all of it. Since no router hook commits
ahead of a held page any more, the commit that brings the page is the one
that takes its kind (`push`, `replace`, `pop`, `action`, `revalidate`, #1165).
A transition the app starts itself while a page is held can still take them.
Pinned by `src/__tests__/use-handle-commit-lane.test.tsx`,
`src/__tests__/navigation-provider-cached-handles.test.tsx`,
`src/__tests__/use-navigation-commit-lane.test.tsx` ("a notification that
moves neither state nor location starts no transition"),
`src/testing/__tests__/render-route-handles-commit.test.tsx`,
`src/testing/__tests__/render-route-navigation-fields.test.tsx`,
`src/testing/__tests__/navigation-adoption-loading.test.tsx` ("a fill that
ends the hold urgently"),
`src/testing/__tests__/render-route-optimistic-settle.test.tsx`,
`src/testing/__tests__/render-route-navigation-idle.test.tsx`, and the
`handles-commit`, `hook-fields`, `nav-idle-location`, `nav-idle-overlap`,
`transition-kinds` and `optimistic-settle` e2e (both apps, dev and
production).

### Back and Forward from the history cache

A back/forward the client restores from its history cache
(`handlePopstate` in `browser/navigation-bridge.ts`) has one more wrinkle.
React commits a transition started while `window.event` is the `popstate`
event synchronously (react-dom `shouldAttemptEagerTransition`), so the
browser's own scroll and form restoration see the new DOM. That commit runs
with a sync lane, starts no view transition, and leaves its types queued for
the next transition commit: the next link click used to carry
`navigation-back`.

So under `transition()` the restore's `commit()` runs on the next task
(`setTimeout(0)`), outside the event: it sets the entry's location, params
and location state there, so the hooks change with the restored tree and not
a task earlier (#1031, #1164), and commits in a transition tagged `pop` and
`navigation-back`. The page being left is on screen for that task. Four
cases stay synchronous and add no type: a route without `transition()`, an
intercept restore, a traversal the browser animated itself
(`PopStateEvent.hasUAVisualTransition`, so a swipe is not animated twice),
and an entry whose scroll the browser restores itself
(`history.scrollRestoration` is not `"manual"`: no `<Html.ScrollRestoration>`,
or an entry that predates it). That last one is the reason React flushes
popstate transitions synchronously in the first place: the browser restores
scroll right after the event, and deferring the commit had it scroll the page
being left (measured in cloudflare-basic, whose document renders no
`<Html.ScrollRestoration>`). A
generation counter in the bridge drops a restore that a later back/forward
overtook before it committed, along with its stale revalidation, and so does
a navigation that committed first (the store's history key moved: a shallow
push or replace from an app's own popstate listener).

Scroll follows the commit. `NavigationProvider`'s layout effect restores the
saved position synchronously (`handleNavigationEnd({ committed: true })`), so
a view transition's new snapshot is taken at that position, also while the
page still streams (then the poll scrolls again once the stream ends), and
once more on the next frame for layout that settles late; the refetch path, which restores
after its fetch rather than after the commit, keeps the frame only.
`handleTraversalStart` saves the page on screen at the event, but the entry
it tracks as displayed moves only when the restore commits: a second
traversal before that saves the page still on screen, never the entry it
skipped. Pinned by `src/__tests__/popstate-cached-restore.test.tsx`,
`src/__tests__/scroll-restoration.test.ts` and the `vt-back` e2e (both apps,
dev and production).

That restore is only as good as the position the forward navigation saved
for the page it left. A forward navigation saves it at its commit
(`handleNavigationStart` in `tx.commit()`), which is right while the page is
on screen until then: a user who keeps scrolling during a 400 ms request is
saved where they stopped. A `clientUrls()` frame breaks that: it replaces the
page at the click, before the commit, and the browser clamps `scrollY` to the
shorter frame, so the commit used to save the clamped value and Back landed
near the top. So the click records the entry it leaves and the history
generation (`leavingEntry()`, a counter `scroll-restoration.ts` moves on
every push, replace and traversal), and `ClientUrlsRoot` reads `scrollY` in
`getSnapshotBeforeUpdate` of the commit that swaps in the frame, before any
DOM change, and pins it to that entry (`pinLeftScroll`). Every save of the
pinned key uses the pin until history moves: the commit, `handleTraversalStart`
when Back is pressed while the frame shows, and `pagehide` (which keeps it,
for a bfcache return). A pin is refused when history moved since the click (a
fully prefetched click commits first), and the first one stands when a frame
replaces a frame. A frame given up with no commit (an abort, a click that
leaves the group, `refresh()`, a redirect out of the group) scrolls the page
back to the pin before paint (`restorePinnedScroll`). With no frame there is
no pin; without `<Html.ScrollRestoration>` nothing is recorded, and the
browser keeps scroll. Pinned by `src/__tests__/scroll-restoration.test.ts`,
`src/__tests__/client-urls-frame-scroll.test.tsx`,
`src/client-urls/__tests__/client-root.test.tsx`,
`src/testing/__tests__/client-urls-frame-scroll.test.tsx` and the
`client-urls-scroll` e2e (both apps, dev and production).

An entry that shows an action's error boundary is restored holding only the
ids above it, and its revalidation holds the boundary: it is the action's
outcome, which no GET reproduces (After a Server Action, R4 and the R2
table).

## After a Server Action: Which Page Gets the Write

This contract is client-only too. It covers which page shows a server action's
write, and which request brings it. When the user stays on the page, the answer
is simple: the action's own response. But users rarely wait. They click "Add to
cart" and then a link, so the action lands on a page it was not sent from. That
action's revalidation used to be dropped. The page the user navigated to kept
its pre-write data in every loader the navigation held, such as a layout's cart
count, until something else re-ran it. Each repair refetch also
superseded the click the user had in flight, which then never committed.

Seven rules now decide every case. A case that seems to need an eighth rule is
a design defect, not a branch to add. Changing one of them is a contract
change (see Contract Change Process).

- **R1. Invalidation.** An action whose response arrived, and that did not
  call `keepClientCache()`, marks every history-cache entry and every
  prefetch stale, and tells other tabs, which do the same and refresh the
  page they show (`finalizeAction` in `browser/server-action-bridge.ts`,
  `markCacheAsStaleAndBroadcast()` in `browser/navigation-store.ts`). It
  flushes nothing and rotates nothing (#1329). Its response bumps only the
  write part of the state cookie (`runActionBody` in
  `server/cookie-store.ts`), which the in-memory caches do not key on, so
  the landing stays soft; every later request sends the bumped value, so the
  browser HTTP cache misses on responses from before the write (semantic
  matrix row PS2). `invalidateClientCache()` in
  the action still rotates the state: the landing sees its `Set-Cookie`,
  flushes the prefetch map, rotates once more and sends the full broadcast,
  as every action did before, so other tabs adopt the newer state and flush
  theirs (a tab that already read the server's value would refuse an equal
  one and rotate on its own). `keepClientCache()` turns R1 (the write bump
  included) and R3 off for that action. An
  action with no response (a network failure, or an abort before the
  response) invalidates nothing.
- **R2. The action's own response is its revalidation.** The server re-renders
  the page the action was sent from (`rsc/server-action.ts`). The client
  commits that render while the user is still on that page, meaning the same
  pathname and history key. This covers a success and a returned error value.
  An action that throws on a matched route gets an error-boundary response
  instead. It holds the nearest `errorBoundary()`, or the router's default
  error boundary at the root when the app declares none (`matchError` in
  `router/match-api.ts`). It is the action's revalidation cut at the
  boundary (`ActionContext.boundary`; the R2 case table below). It commits on
  the same terms: its loader values commit in the boundary's commit. When it
  commits, it aborts the other actions in flight, so none completes over it,
  and the failing action keeps its error for `useAction()`
  (`abortAllActions(except)` in `browser/event-controller.ts`). One that
  arrives after the user left its page is dropped before it aborts anything:
  its call rejects with the error, `useAction()` records it, and its exit owes
  the follow-up (R3). One the user leaves while its error tree renders has
  already aborted the other actions (the abort runs before the render) and is
  dropped the same way. Only a boundary dropped at the early check aborts
  nothing, so a live `useAction()` result survives it.
  An action lost on the network has no response to commit, or only a part of
  it: the connection can drop while the page it re-rendered still streams. A
  repair refetch (R3), which stands in for that render, can be lost the same
  way. The call rejects with a `NetworkError`, `useAction()` records it, and
  the page stays: whoever catches the error shows it. The router draws its root error screen only when
  nobody did, which it learns from the window: that same error object reaches
  `unhandledrejection`, or `error`, where React's standalone `startTransition`
  reports a rejection (`watchLostAction` in `browser/server-action-bridge.ts`).
  Under `<form action>`, `useActionState` and `useTransition`, React throws the
  error at the nearest client error boundary instead, the router's root one
  last, whatever page is on screen by then, and no window event follows. The
  screen the router draws obeys the rule above: for an action whose page the
  user left, a shallow move to another search included, nothing is drawn. It is the last word on
  the page, so it ends a follow-up that is running, whose commit would replace
  it.
- **R3. A follow-up is owed.** At its exit, an action that R1 applies to, and
  that did not redirect, owes the follow-up in two cases: the page on screen
  is not the page it was sent from, or a navigation the user started has not
  committed yet, so its request may predate the write. A navigation that has
  committed and is only streaming or filling owes nothing: the action's own
  response re-rendered its page, so a user who stayed gets no extra request.
  A repair refetch (`hmr-missing`, `consolidation-needed`) that cannot start
  because a user navigation is still open (R4), or whose history entry the
  user left before its commit (R6), is owed at the batch's end instead, whenever an action of the batch wrote: a `keepClientCache()`
  action that lands last still discharges a directive-free sibling's
  consolidation, and a lone `keepClientCache()` action owes nothing.
  The same holds for a consolidation nobody can run: an action skipped its
  render for a later one of its page (`concurrent-skip`), and that one, the
  last still in flight, failed before it could consolidate
  (`consolidationSegments` in `browser/action-coordinator.ts`). The write
  shows through the follow-up. A follow-up that is lost on the network itself
  is not run again: the cached page stays marked stale, and the write shows
  with the next request that reads it.
  Consolidation is scoped to the page an action was sent from, its pathname
  and history key (`pageOnScreen` in `browser/server-action-bridge.ts`, the
  identity the navigated-away test uses): an action sent from a page the user
  left never holds back the render of an action sent from the page on screen
  (`concurrent-skip`), and its navigated-away landing clears only its own
  page's record (`pageConsolidation` in `browser/event-controller.ts`).
- **R4. One per batch, after the user, from an intercept's source.** The follow-up
  runs once, when the last action in flight exits (the action fence drops,
  `browser/action-fence.ts`). It waits for the navigation the user started to
  settle: until it commits, and after its commit while its `prefetch: false`
  fill or its Flight stream is still open (`NavigationEntry.settled`,
  `EventController.getUnsettledNavigation()`). It never cancels that
  navigation, and no repair refetch starts while one is open. It refetches the
  page on screen as the user sees it. Everything the page read re-renders: the
  request holds no segments, so every segment renders and no `revalidate()`
  predicate runs (the first-render guarantee); `partial-update.ts` marks the
  request `_rsc_stale`, which keeps it out of the document cache. An action's
  error boundary on screen is not something the page read. It is that
  action's outcome (R2), which no GET can reproduce. So the follow-up names it
  (`_rsc_boundary`, read only beside `_rsc_stale`), and the server renders
  every segment above it and nothing at or below it, the cut an
  error-boundary response makes (`ActionContext.boundary`). The boundary stays
  on screen, and the loaders above it show the write. When nothing is above
  it (the router's default boundary at the root), there is nothing to
  refetch, and the debt is dropped. The client finds the boundary by
  identity: the deepest segment in the cached list of the history entry on
  screen that is the error segment of a boundary an action committed
  (`actionBoundaryAt` in `browser/segment-reconciler.ts`, over a `WeakSet`
  that no hook reads). A navigation's error boundary is a read, so the follow-up
  re-renders it. A repair never names a boundary, whether it runs at once or
  is owed to the batch's end: it stands in for a later successful action's
  commit, and that success supersedes the earlier boundary. So a success that
  lands on the page takes the boundary its entry shows out of
  that set. After a follow-up that held the boundary, the page
  holds only what is above it, as after the boundary's own commit (R2). Its
  history entry caches a list that still holds the boundary, and a handle
  stream marks the entry fresh again (`NavigationProvider.tsx`
  processHandles), so a link never serves a list that holds an error
  segment: it requests the page with the ids the page on screen holds
  (`navigation-bridge.ts` hasUsableCache), and the route the error replaced
  renders again. Back and Forward onto the entry, and the cross-tab
  refresh, hold the boundary by the same rule (the R2 table below). It commits
  with kind `action` (in a transition unless `transition({ when })` gates it
  off), and `useNavigation().state` stays `idle`. If an intercept is on screen
  when it runs, it refetches the intercept from its source and still holds no
  segments. The request names the source as the page it comes from
  (`interceptSourceUrl`, as the `hmr-missing` repair does), so the server
  resolves the intercept again. Every layout and the slot render whole, the
  intercept's handler and every loader on it included, and no `revalidate()`
  predicate runs. The server never renders the page under an intercept
  (Intercept request, above), so the answer lists only the layouts and the
  slot (`router/match-result.ts` `buildMatchResult`). The browser keeps the
  page the answer lands over (`wholeInterceptMatched`, applied in
  `browser/partial-update.ts`), with its last render and handle pushes, as
  after an action sent from inside the intercept. That page shows the write
  once the intercept closes. Back restores it and sends it a stale
  revalidation (R1 marked its entry stale), which takes an action's defaults
  ("Revalidation Contract" below), so its loaders show the write. A link to
  it sends none. Two cases drop the debt. The first is an action error
  boundary on screen while the intercept is open: the follow-up names no
  boundary on an intercept entry, as Back's revalidation does not, and the
  whole render would take the error off screen one round trip after it
  appeared. An error segment keeps only its boundary's id, so the follow-up
  cannot tell a layout's boundary, which the answer re-renders, from one of
  the page underneath, which the answer keeps: any boundary drops it. The
  second is an answer that is not an intercept (its `when` no longer selects it): an
  action-lane refetch from an intercept's source commits only an intercept
  answer, so the view never turns into the full page while the user is on it.
- **R5. A redirect** navigates. It owes nothing, and it clears the batch's
  debt. An action still in flight owes again at its own exit if the page moved
  under it.
- **R6. It runs again** when the user leaves the history entry it started on
  before its commit, this time for the entry then on screen (R4 applies
  again). A navigation or a Back/Forward supersedes it. A shallow move
  (`revalidate: false`) sends no request and supersedes nothing, so the commit
  checks: a background commit lands only on the entry it started on. It
  compares the store's history key at its start with the key at its commit
  (`fetchPartialUpdate` in `browser/partial-update.ts`); on a mismatch it
  commits nothing (no store write, no location, no tree) and counts as left
  (`moved` from `refetchRoute` in `browser/server-action-bridge.ts`).
  Committed, it would set the store's URL and history key and the URL hooks
  back to the entry the user left while the address bar shows the new one.
  An action that starts before it commits aborts it, because its request may
  predate that action's write, and that batch's end owes it again. A
  navigation it waited for that fails drops the debt, and the error stays on
  screen. Back's stale revalidation and the stale-prefetch revalidation take
  the same check and are dropped on a mismatch: the entry keeps its stale mark
  (R1), so the next Back or Forward onto it revalidates it.
- **R7. A navigation during an action is ordinary.** Prefetches are served, and
  a click's request carries no `_rsc_stale`. A click without a prefetch skips
  the HTTP cache. Back restores from the history cache and revalidates; while
  an action is in flight that revalidation is stale
  (`navigation-bridge.ts` `handlePopstate`, `isActionFenceActive()`).
  A stale request renders live, as an action does (`rendersLive`,
  `router/match-context.ts`): it reads no route-cache record and stores none
  (`match-middleware/cache-lookup.ts`, `cache-store.ts`), skips the prerender
  store where the route has a live handler, and bypasses the PPR navigation
  replay (`BYPASS; reason=stale`, `rsc/rsc-rendering.ts`). An action's render
  is never stored, so a record can predate the copy the client holds after
  it: a hit would put the pre-write page back on screen. After the response,
  a prefetch stored before it is stale (R1; a prefetch in flight then is not
  aborted and lands stale). A click on it shows it at once, then revalidates
  the page once the click settled, as Back onto a stale entry does: its ids
  held, an action error boundary on screen held, `useNavigation()` idle
  (`scheduleStalePrefetchRevalidation` in `browser/navigation-bridge.ts`,
  through the lane `handlePopstate` uses). Only a click takes a stale
  prefetch (`acceptStalePrefetch`, set for a navigate mode that carries
  `onStalePrefetch`): Back/Forward on a history-cache miss and leaving an
  intercept never revalidate after their commit, so for them a stale stored
  entry is a miss and a stale in-flight one is dropped and fetched again. A
  stale entry is served once: its slot is not re-armed, so a second click on
  the same link fetches fresh, and a fill's fresh start-over after a stale
  adoption leaves nothing to revalidate. An action in flight does not hold it back, as
  it does not hold Back's: that action's follow-up, when it owes one (R3),
  starts a navigation that supersedes it. An action that starts while it is
  in flight does not leave it, as it does not leave Back's. The pre-write
  values show for one round trip, a layout loader that re-runs on
  navigation included (3, then 2, then 3): accepted. Pinned by
  semantic-matrix rows PS1-PS3 and `e2e/action-stale-prefetch.test.ts`.

Why only one follow-up, and why whole? One per batch, because three actions
used to mean three refetches, each superseding the user's click. Whole,
because the client cannot know which loaders on the page it navigated to read
the action's write; `segments: []` is the only shape that re-runs all of them.
It is the same request `refresh()` sends. Whole above an action's error
boundary, which it holds: refetched whole, the route re-rendered over the
boundary a later action had just shown, and the user saw the error vanish one
round trip after it appeared. A user who stayed gets no second
request: the action's response already re-ran every loader on that page.

What an action that throws gets back (R2), case by case. Previously
the error-boundary response carried the error segment alone, so a layout
loader above the boundary kept its pre-write value on the page the user
stayed on, and on the next page under that layout.

| Case                                                                              | What the response carries                                                                                                                                                                                                                                                                              | Pinned by                                                                                                             |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Throws under its route's `errorBoundary()`, the user stays                        | every loader above the route, as its `revalidate()` decides; layouts and slots a `revalidate()` opts in; the error at the route; the route's loaders stay held                                                                                                                                         | `action-boundary-revalidation.rsc-test.tsx`, the `action-boundary` scenario (both apps)                               |
| Throws under a layout's `errorBoundary()`                                         | the same above that layout's chain child, the error at the child; nothing under the child runs, and its loader ids stay held                                                                                                                                                                           | `action-boundary-revalidation.rsc-test.tsx`, `segment-resolution/__tests__/boundary-cut.test.tsx`                     |
| Throws under an orphan (routeless) layout's `errorBoundary()`                     | the cut at the chain child of the layout that declares the orphan; the orphan, its loaders and its slots are above it and revalidate as on a success, and `matched` lists the whole chain (it listed the orphan alone, so the chain's handle values were dropped); no route code runs                  | `action-boundary-revalidation.rsc-test.tsx`                                                                           |
| Throws, no declared boundary                                                      | the router's default boundary at the root alone, as before: nothing above the root                                                                                                                                                                                                                     | `action-boundary-revalidation.rsc-test.tsx`                                                                           |
| Throws on a `Prerender()` or on-demand route                                      | the same, resolved live: the prerender store is skipped, and the evicted handler sits below the cut (`match-middleware/cache-lookup.ts`)                                                                                                                                                               | `match-middleware/__tests__/stored-source.rsc-test.tsx`                                                               |
| Throws on a rewrite target (#1145)                                                | the target's boundary, cut on the target's chain                                                                                                                                                                                                                                                       | `rewrite-action.rsc-test.tsx`                                                                                         |
| The arguments do not decode, under a boundary (`actionStatus` 400)                | the same as a throw: the loaders above re-run though nothing wrote, and `isAction(ref)` compares the raw request id, since no action loaded. The HTTP status is 500: `matchError`'s status wins over the continuation's (`createResponseWithMergedHeaders` in `rsc/helpers.ts`), as before             | the continuation: `rsc/__tests__/server-action.test.ts`; the response has no pin                                      |
| A `revalidate()` above the boundary throws `redirect()`                           | the redirect, as from a success's revalidation (`X-RSC-Redirect`, 204); no boundary. Before, the boundary showed                                                                                                                                                                                       | `action-boundary-revalidation.rsc-test.tsx`                                                                           |
| A loader above the boundary throws on its rerun                                   | that loader's error at its `useLoader` read, reported with phase `loader`; the action's error reported once with phase `action`                                                                                                                                                                        | `action-boundary-revalidation.rsc-test.tsx`                                                                           |
| Sent from an intercept (`X-RSC-Router-Intercept-Source`)                          | the error segment alone, as before                                                                                                                                                                                                                                                                     | `action-boundary-revalidation.rsc-test.tsx`                                                                           |
| `matchPartial` returns null, throws anything but a redirect, or misses the outlet | the error segment alone, as before, and no handle values: the abandoned walk's pushes are dropped. A throw or a miss warns in development                                                                                                                                                              | null and a thrown non-redirect `Response`: `action-boundary-revalidation.rsc-test.tsx`; the miss (a guard) has no pin |
| A form post without JavaScript                                                    | unchanged (`rsc/progressive-enhancement.ts`)                                                                                                                                                                                                                                                           | `[A3]`                                                                                                                |
| An earlier action's follow-up runs while the boundary shows (R4)                  | the follow-up holds the boundary: every segment above it renders, as in a request that holds nothing (no `revalidate()` runs, so a loader whose rule skipped the throwing action re-runs); nothing at or below it. The boundary stays mounted, the same node, and its stream continues                 | `action-boundary-revalidation.rsc-test.tsx`, `server-action-bridge.test.ts`, the `action-boundary` e2e (both apps)    |
| The same, the boundary is the router's default one at the root                    | no follow-up: nothing is above the boundary, so the debt is dropped; the page holds nothing, so the next link re-renders all of it                                                                                                                                                                     | `server-action-bridge.test.ts`                                                                                        |
| Back or Forward onto the entry that shows the boundary                            | the restore holds the ids above the boundary; a stale entry's revalidation holds those ids and names the boundary, so above it renders with the stale seed and nothing at or below it. The boundary stays, the same node. With nothing above it, no revalidation; on an intercept entry, none is named | `navigation-bridge.test.ts`, the `action-boundary` e2e (both apps)                                                    |
| Another tab's action while the boundary shows (the cross-tab refresh)             | the refresh holds nothing and names the boundary, as the follow-up does; with nothing above it, no request. A `refresh()` the app calls renders the boundary again: the user asked for the page                                                                                                        | `navigation-bridge.test.ts`, the `action-boundary` e2e (both apps)                                                    |

The browser reconciles it with `reconcileErrorSegments`
(`browser/segment-reconciler.ts`): the error segment replaces its cached
copy, and every other segment merges as an action's does (`mergeCached`),
keeping the cached component of a held layout and the cached `loading` and
`mountPath`. It then holds only what is above the action's boundary
(`idsAboveBoundary` in `browser/segment-reconciler.ts`, applied in
`browser/server-action-bridge.ts`), and no error segment. The loaders the
response re-ran above it stay held, so the next link keeps their fresh data
and a `revalidate(() => false)` still holds them. The boundary, its loaders
and everything under it ran nothing after the write, so the next link
re-renders them; under the router's default boundary at the root, the page
holds nothing and the next link re-renders all of it. Previously the
page kept holding them, and a link served a layout and its loader under the
boundary from before the write. Back or Forward onto the entry restores it
holding the same ids: previously it held the boundary and every id
under it, so after a restore with no revalidation the page's own link left
the error on screen. Pinned by
`segment-reconciler.test.ts`, `server-action-bridge.test.ts`
("server-action-bridge error-boundary response", "server-action-bridge ids
the page holds after an action's boundary") and
`segment-resolution/__tests__/boundary-cut.test.tsx` (the next link).

A refetch that holds an action's boundary (the follow-up, Back's
revalidation, the cross-tab refresh) has two more guards in
`browser/partial-update.ts`. It counts only the ids above the boundary as
missing. The server claims the boundary's loader ids at the cut, but a route
that failed on its GET never sent them, and counting them sent the refetch
into the HMR retry, which failed the same way: the cross-tab refresh then
showed a navigation error over the page. And it commits only while the page on screen's
cached list still holds the boundary object it held. An action that succeeds
on the entry while the refetch is in flight replaces that list, and the late
response would put the error back over the success. Pinned by
`partial-update.test.ts` ("an action refetch that holds an error boundary").

The document cache never answers a stale request, so it never answers the
follow-up either. Its key cannot see the write, so the cache neither stores nor
serves a partial request carrying `_rsc_stale` (`cache/document-cache.ts`), and
the server answers one with `private, no-cache` (`rsc/rsc-rendering.ts`), or
with the route's own header when it says `no-store`.
Without that, a route with `s-maxage` answers Back's revalidation after an
action, and the follow-up, with a body cached before the write.

What a hook reader sees: the follow-up is a background revalidation, like
Back's. `useNavigation()` keeps `state: "idle"`. `isNavigating` and
`isStreaming` are true for one round trip, and then one held commit brings the
write. Three cases changed in kind:

- A click still in flight when the last action lands is no longer superseded,
  so `useNavigation()` reads `loading` until that click commits, and then the
  follow-up runs.
- Leaving an intercept with Back or Forward no longer aborts the actions in
  flight. An action sent from the intercept is an ordinary navigate-away:
  `useAction()` and the caller's `await` get its real result, and the page
  underneath gets the follow-up. Until it lands, `useAction()` stays pending
  and `useNavigation().state` reads `loading`, as for any action in flight;
  main went `idle` at once because it dropped the action.
- An error-boundary response for a page the user already left no longer
  aborts the other actions in flight, such as one sent from the page on
  screen: their `useAction()` and `await` get their real result. The failing
  action's own `useAction()` holds its error, whether its boundary shows or
  is dropped; main's abort deleted its entry while its response still
  streamed. Until that stream ends the action counts as in flight, as a
  successful one does, so `useNavigation().state` reads `loading` until then;
  main went `idle` at the abort.

Pinned by `src/__tests__/server-action-bridge.test.ts` (the follow-up cases,
"an action's error boundary on screen" among them),
`src/__tests__/partial-update.test.ts` ("an action refetch that holds an
error boundary"), `segment-resolution/__tests__/boundary-cut.test.tsx`,
`src/testing/__tests__/action-boundary-revalidation.rsc-test.tsx`,
`src/__tests__/event-controller.test.ts` (`settled`, `abortAllActions(except)`),
`src/testing/__tests__/render-route-lost-action.test.tsx`,
the shared scenarios `action-follow-up`, `action-stale-navigation`,
`action-held-segments`, `action-boundary` and `action-lost` in `tests/shared-e2e/src/` (both
apps), and `e2e/pending-actions.test.ts` (the router app), each in dev and
production. The case table that maps every case to its pin is in the PR that
set these rules.

## A Page Older Than the Server

A tab that was open during a deploy still runs the old build, and sends its
version (`_rsc_v`) with every navigation and action. `classifyRequest`
(`router/request-classification.ts`) compares it before it resolves a route or
runs anything, and `terminalPlanResponse` (`rsc/request-stages.ts`) answers with
a reload. So what does the page get to know before it goes?

`useBeforeReload()` callbacks run synchronously, last before
`window.location.href` is assigned (`handleReloadHeader`,
`browser/response-adapter.ts`), with the validated `url` and a `cause`:

- `cause: "action"` promises that the action did not run. An app says "nothing
  was saved" on the strength of it, and a person who reads that saves again.
- `X-RSC-Reload` alone cannot carry that promise. Four things send it: a
  version mismatch, a navigation to a response route, an app switch, and a page
  handler that answers a re-render with a raw 200. The last one also answers an
  action after it ran, with the same bytes a mismatch had. So a mismatch says
  so (`X-RSC-Version-Mismatch`), and only that reload runs the callbacks. A new
  reason to reload runs none until someone decides it should.
- They run once for a reload. `NavigationStore.beforeReload(cause)` is taken as
  a request goes out, and stays silent if another answer ran the callbacks
  since. A request sent after that runs them again: nothing tells the router
  that the page stayed (a cancelled `beforeunload` prompt, a reload URL that is
  a download) or came back from the bfcache, and a second call only overwrites
  a record, where a missing one loses the text.
- A navigation never hides a lost action. The action's answer runs the callbacks
  also when a navigation's came first, and until the next action is sent every
  later run says `"action"`: a refresh that goes out while the old page is still
  unloading would otherwise overwrite "not saved" with "nothing lost". Sending
  an action clears it, since a server that still runs the old build (a rolling
  deploy) may run that one.
- A callback that throws is logged, and stops neither the others nor the
  reload. A blocked (cross-origin) URL calls nothing. A prefetch drops the
  answer, so the click that follows meets the mismatch itself.

A server older than the header (a rollback across the release that added it)
sends the reload without it: the page reloads as before, and nobody is told.

Pinned by `src/testing/__tests__/version-mismatch-reload.rsc-test.tsx` (which
reloads say so), `src/testing/__tests__/render-route-before-reload.test.tsx`
(the callbacks over the real clients) and the shared scenario `before-reload` in
`tests/shared-e2e/src/` (both apps, dev and production).

## Non-Guarantees

- A loader cannot rewrite, by design (`ssr: "await"` included): `rewrite()` is
  a middleware tool. A loader's throw becomes the loader's error UI and is
  reported through onError (phase `"loader"`), its message pointing to route
  middleware. A rewrite that depends on data goes in the route's middleware,
  reading the data through a cached function the loader shares.
- Route middleware is not an action guard.
- Partial revalidation does not implicitly recompute non-revalidated ancestors.
- A fill request (`prefetch: false`) does not recompute the handlers the
  prefetch already rendered: `ctx.set()` values from outside the deferred unit
  are not visible to deferred work, and no `revalidate()` contract changes
  that.
- `ctx.set()` values do not cross arbitrary sibling boundaries.
- Parallel slots do not share a single global context; visibility is structural.

## Context Scope Rules

Context visibility follows tree location, not component appearance.

Example shape:

```text
layout
  |- path("/")
  |    |- orphan layout
  |         |- parallel("@sub-panel")
  |- orphan layout (sibling of path)
  |    |- parallel("@orphan-panel")
  |- parallel("@panel")
```

Expected visibility pattern:

- `@sub-panel` can see path-local handler data and outer layout data.
  Pinned by the `[S1]`/`[S4]` semantic matrix rows.
- `@orphan-panel` can see outer layout data, not path-local handler data.
  Pinned by the `[S2]`/`[S5]` semantic matrix rows.
- layout-level `@panel` can see layout data (handler-first), not path-local handler data.
  Pinned by the `[S3]`/`[S6]` semantic matrix rows.

### Dot-local `ctx.reverse` follows the defining module

`ctx.reverse(".name")` resolves in the `include()` scope of the module that
defines the code calling it, not the matched route's:

| Caller                                                                      | Scope                                         |
| --------------------------------------------------------------------------- | --------------------------------------------- |
| Route handler, its loaders, intercept handler and loaders                   | the matched route's name (unchanged)          |
| `layout()` handler                                                          | the module where the `layout()` is declared   |
| `parallel()` slot handler                                                   | the module where the `parallel()` is declared |
| Loader declared on a layout, parallel, `cache()` or wrapping `middleware()` | the declaring module                          |
| Loader a handler starts with `ctx.use()` but no entry declares              | the matched route's name                      |

Why: one handler ctx serves every segment of a request, built from the
matched route's name (`match-api.ts`). A parent module's layout resolved
`.settings` from the matched child module first, so on `/acme/web/issues` the
account layout linked to the project's settings, while the same layout on
`/acme/settings` linked to the account's.

How: the DSL stamps `EntryData.reverseScope` (`getReverseScope()`,
`server/context.ts`) on layout, cache, parallel and wrapping-middleware
entries, and a loader copies its declaring entry's (`LoaderEntry.reverseScope`;
an intercept's temporary parent clears it). A layout's or slot's handler gets
`withReverseScope(ctx, entry.reverseScope)` (`router/handler-context.ts`): a
prototype child of the request's handler ctx whose own `reverse` passes the
scope to `createReverseFunction`'s internal fourth argument. Every other field
reads through, live. The scope rides the object, not the call frame, so it
holds after an `await` and in a server component the handler hands the ctx
to, which React renders after the handler returned.

Loaders take it from their DSL kickoff: `runInsideLoaderScope` (the loader
scope revalidation.ts already opens per kickoff) carries
`loaderEntry.reverseScope`, and the loader executor (`loader-resolution.ts`)
builds the loader ctx's `reverse` in `getLoaderReverseScope()`. A layout
handler's `ctx.use(RouteLoader)` runs outside any kickoff, so the route's
loader resolves from the route even when a layout starts it first. Global
names, mount-param autofill and explicit params do not change. A
`"use cache"` function taking a scoped ctx keys by its `_reverseScope` too
(`cache-runtime.ts`).

Limits:

- A loader runs once per request, keyed by its `$$id`. A loader Def declared
  in two modules resolves in the scope of the declaration that starts it
  first (outer entries resolve first).
- Only the ctx carries the scope. `getRequestContext().reverse(".name")`
  resolves from the matched route everywhere, a layout included.
- A layout's or slot's ctx is a different object from the route's. Its own
  fields are `reverse` and `_reverseScope`, so `{ ...ctx }` there copies only
  those. A getter keyed by its holder resolves through the prototype chain
  (`rewrittenFrom`, `server/rewrite-trail.ts`); `theme` reads a symbol the
  child inherits.
- `Static()` layouts and slots bake at build time through
  `renderStaticSegment` with the def's `$$routePrefix` as a route name, not
  through this scope. At one include level that gives the same module; in a
  nested module the last name segment is dropped.

Pinned by `testing/__tests__/reverse-segment-scope.rsc-test.tsx`, the
`runLoader({ declaredIn })` test in `testing/__tests__/run-loader.test.ts`,
and the `reverse-segment-scope` e2e (test-app and cloudflare-basic).

### A streamed handler keeps its segment

A handle push lands in the bucket of the segment whose handler made it.
`useHandle` collects the buckets in segment order (`filterSegmentOrder` over
`matched`), so a push in the wrong bucket shows out of order, and a partial
navigation replaces it with the other segment's run.

The walker pins `_currentSegmentId` on the request's one handler ctx before
each segment's loaders and handler, and the handler ctx's `use` reads the pin
when it is called. The pin is the handler's own only while the walker awaits
the handler. You might expect that to cover every handler, but the walker
does not await a `loading()` route or slot handler, or a loader body: it goes
on to the route's slots, the next slot or the route while they still run. A
route under `loading()` doing `await getProduct(); ctx.use(Breadcrumbs)(...)`
filed its crumb in its slot's bucket, a streamed slot's push landed in the
next slot's or the route's, and a loader that a loader body started after an
`await` took whatever the walker had pinned by then. A timer or I/O await did
it as surely as a microtask one, on the document and on a navigation.

How: the segment travels in the async context, not on the ctx. The walker
runs a `loading()` route or slot handler inside `runAsSegment(segmentId, …)`
(`server/context.ts`, revalidation.ts `resolveRouteComponent` and
`resolveParallelSlotComponent`), and an intercept's handler inside its slot's
(intercept-resolution.ts). `createLoaderExecutor` runs every loader body
inside its owning segment's scope. Await continuations inherit the
scope. The readers take `segmentPinOf(ctx)`, the innermost scope's segment
else the ctx's pin: a handle push's segment (`setupLoaderAccess`, and
`setupBuildUse` for the build pass, which runs the same walker), a started
loader's owning segment (`loaderOwner`, after a prefetch-deferred loader's
registered owner), and the caller segment a `"use cache"` call records and
replays under (`cache-runtime.ts`). No ctx object changes, so `{ ...ctx }`
copies what it copies in any route.

You might worry about runtimes that lose async context. The fallback is the
ctx's pin, the behaviour before this scope: a lost store files a push where
it filed before, never somewhere new. The request context's own ALS is not
reused for this: `cache-tag.ts` and `cache-scope.ts` key WeakMaps by the
request context's identity, so a derived request context per segment would
split them.

Not changed: an awaited handler (a layout, an orphan layout, a route or slot
without `loading()`, an action's route) has no scope and reads the shared
pin, which is its own while the walker waits on it. An orphan layout pins its
own segment for that wait and puts the previous pin back after it
(`resolveOrphanLayout`). A push function bound before the await
(`const push = ctx.use(Handle)`) was always filed right.

Pinned by `testing/__tests__/serve-shell-request-streamed-handle-owner.rsc-test.tsx`
(document and navigation; microtask and timer awaits; a handle push, a loader
the handler starts, a `"use cache"` call, a loader started from a loader body
after an await; `{ ...ctx }` in a `loading()` route) and
`server/__tests__/segment-pin.test.ts`.

### Cache-safety contract for context variables

Context variables have a cache-safety flag controlled at two levels:

- **Var-level**: `createVar<T>({ cache: false })` — all values are non-cacheable.
- **Write-level**: `ctx.set(var, value, { cache: false })` — this specific value
  is non-cacheable, even if the var itself is cacheable.

"Least cacheable wins": if either the var or the write says `cache: false`, the
stored value is non-cacheable.

**Enforcement is at read time, not write time.** `ctx.set()` stores the
cache-safety metadata alongside the value but does not throw. When `ctx.get()`
is called inside a cache scope (detected via ALS — same mechanism as the
existing `"use cache"` guards), it checks the stored metadata and throws if
the value is non-cacheable. The guard is `assertNonCacheableReadAllowed` in
`server/context.ts`, a one-line wrapper over `guardIdentityRead`, the same
guard `cookies()`, `headers()` and the theme reads go through, so a
non-cacheable read refuses in exactly the places they do. The request,
handler, loader and response-route `ctx.get()` call it once `isNonCacheable()`
matches (a middleware `ctx.get()` only inside a `"use cache"` body). In order:

- During a PPR shell capture it flags the capture context (read from the
  ambient request context) and throws, so a caught throw still refuses the
  capture. A non-cacheable read anywhere the capture waits — a handler, a
  promise it passes or pushes, an async server component, a bake-lane loader,
  a loader a handler awaits — refuses the capture. There is no loader-body
  exemption here.
- Inside a `"use cache"` body (the exec scope in `cache/cache-exec-scope.ts`)
  it throws, and that includes a loader body entered inside the cached
  function (`await ctx.use(Loader)` there): the loader's value is part of
  what the function returns, and the cache key does not include its value.
  Before, that loader body was exempt while `cookies()` threw there, and the
  entry stored the first request's value.
- Inside a `cache()` boundary (`isInsideCacheScope()`) it throws, except
  inside a loader body: a route `cache()` never stores loader values.

A cacheable (normal) variable is not guarded at capture and bakes with the
capturing request's value: shell
material is shared per host+URL and request partition (the route's
`cache({ key })` or the store's `keyGenerator`, `resolveShellPartition`).

- `ctx.get(cacheableVar)` inside cache scope: allowed.
- `ctx.get(nonCacheableVar)` inside cache scope: throws.
- `ctx.set(var, value)` inside cache scope: allowed for cacheable vars (children
  are also inside the cache boundary).
- Response-level side effects throw inside cache scope regardless of cache-safety
  flag: from a handler, `ctx.headers.set/append/delete()` (the guarded Headers
  proxy) and `cookies().set/delete()` (the cookie-store guard); from middleware
  wrapping the cached render, `ctx.header()` / `ctx.headers.*`. (`setStatus()` /
  `setCookie()` / `onResponse()` live on the full request context, not the handler
  or middleware `ctx`.) DSL loaders are exempt — see below.

### Loader access paths and cache safety

DSL loaders (registered with `loader()`) and handler-called loaders
(`ctx.use(Loader)`) have different cache-safety guarantees:

- **DSL `loader()` + client `useLoader()`** — the recommended path. A
  segment `cache()` never stores DSL loader data: DSL loaders re-execute on
  every request, even inside `cache()` boundaries. The one opt-in is the
  binding's own `cache()`, `loader(Def, () => [cache({ ttl })])`, which reads
  through the loader store (`executeLoaderData` in
  `segment-resolution/loader-cache.ts`). A hit skips the loader body and
  replays its recorded handle pushes. It applies on every DSL loader path —
  fresh, revalidation and intercept (#884) — and never to a handler's
  `ctx.use(Loader)` read. Because a segment cache never captures them:
  - `ctx.get()` bypasses non-cacheable read guards (unguarded context).
  - Global helpers that touch the response (`cookies().set()`,
    `cookies().delete()`, `headers()`) are allowed inside loader
    functions. `LoaderContext` itself does not expose `setCookie` or
    `header` — loaders access these through the module-level helpers
    imported from `@rangojs/router`, which delegate to the request
    context. The cache-scope guard is bypassed via a dedicated
    `loaderScopeALS` that tracks loader execution separately from the
    `insideCacheScope` flag on `RangoContext`.
  - This applies to all DSL loader resolution paths: fresh, revalidation,
    and intercept.

- **`ctx.use(Loader)` in handlers** — escape hatch for reading loader
  data in handlers. The loader function itself runs fresh, but the
  handler embeds the result in JSX that is cached with the segment. On
  cache hit the handler does not re-execute, so the embedded value is
  served from the stored shell. For request-scoped data (a loader that
  reads `cookies()`/`headers()`) this is not merely stale — it is a
  **cross-user leak**: one visitor's value, baked into the shared shell,
  is served to later visitors until the entry expires. The cache-purity
  guard does **not** catch this, because the request-scoped read happens
  inside the (exempt) loader body, not in the handler. **Do not embed a
  request-reading loader's result via `ctx.use()` in a cached handler —
  consume it with `useLoader()` in a client component instead** (a fresh,
  never-cached segment). Non-cacheable variable reads in the handler
  itself still throw via the normal read guard. Response-level side
  effects in handler code throw normally. A PPR shell capture and a
  `"use cache"` body are stricter than `cache()` here: `guardIdentityRead`
  has no loader-body exemption in either, so the request-scoped read inside
  the handler-awaited loader throws instead of baking the leak. A capture
  refuses (the route serves axis 1); a `"use cache"` function stores
  nothing.
  Note: when a loader is registered via both DSL `loader()` and called
  via `ctx.use()` in the same route, the DSL registration starts the
  loader in loader scope before the handler runs. The handler's
  `ctx.use()` call returns the memoized promise — it does not re-execute
  the loader function. The loader scope bypass applies because the
  function originally started under `runInsideLoaderScope`.

This is a deliberate design decision: DSL loaders are the semantically
strong path for request-specific data. `ctx.use(Loader)` is supported
for convenience (e.g., setting context variables from loader data) but
should not be treated as equivalent.

## Revalidation Contract

- Revalidation is segment-scoped and opt-in by rules (`revalidate(...)`).
- `clientUrls()` loader predicates are hoisted to the server by the build
  (`vite/plugins/client-urls-revalidate-hoist.ts`) and evaluated by
  `evaluateRevalidation` like any loader's, with the `urls()` arguments; no
  client-supplied decision exists. Pinned by semantic-matrix row R2
  (`e2e/semantic-matrix.test.ts`).
- A `clientUrls()` group `layout()` loader is projected onto every route
  below the layout but revalidates as a layout's loader: its copy's decision
  input is a non-route segment (`isLayoutLoaderCopy`,
  `router/segment-resolution/revalidation.ts`), so a navigation holds it
  (`nav:non-route-skip`, params and search changes included) and an action
  or a stale revalidation re-runs it (`action:loader-segment`,
  `stale:loader-segment`). The page's copy under another route of
  the layout counts as the destination's (`client-urls/layout-loader-copies.ts`).
  Pinned by `src/testing/__tests__/client-urls-layout-revalidate.rsc-test.tsx`.
- Default decisions during an action's revalidation and a stale
  revalidation (no `revalidate()` configured; seeds for user predicates — see
  `evaluateRevalidation` in `router/revalidation.ts`):

  | Segment                                                | Default | Action trace reason        | Stale trace reason        |
  | ------------------------------------------------------ | ------- | -------------------------- | ------------------------- |
  | route segment                                          | `true`  | `action:route-segment`     | `stale:route-segment`     |
  | loader segment                                         | `true`  | `action:loader-segment`    | `stale:loader-segment`    |
  | `belongsToRoute` child (orphan layout, entry parallel) | `true`  | `action:belongs-to-route`  | `stale:belongs-to-route`  |
  | parent-chain segment (outer layout, its parallels)     | `false` | `action:parent-chain-skip` | `stale:parent-chain-skip` |

  A stale revalidation is a partial GET carrying `_rsc_stale`: the
  background revalidation after Back/Forward onto a history entry marked
  stale, by an action in this tab or another, by `invalidateClientCache()`
  or by a rotated state cookie (`handlePopstate` in
  `browser/navigation-bridge.ts`), the same revalidation during an
  action's flight, and the one after a click that adopted a prefetch an
  action marked stale (`scheduleStalePrefetchRevalidation`, R7). Why the action's defaults: the entry was cached before the
  write, and a navigation's defaults would keep a layout's loader and the
  route on their pre-write values, so Back showed the page as it was before
  the action (a layout's cart count, or the page under an intercept after an
  action inside it). It is not an action: no `actionContext` is built,
  `isAction()` is false and `actionId` undefined. It renders live (R7 above):
  no route-cache record or PPR replay answers it. An on-demand prerender
  entry is re-sent as on an action. A route-cache entry past its TTL is not a
  stale request: it reaches a cached segment's predicate as `stale`
  (`cacheStale`) and never seeds the action defaults. A request that holds
  no segments (`refresh()`, the cross-tab refresh, an action's refetch or
  redirect) renders every segment by the first-render guarantee below, so the
  seed changes nothing for it. A stale request may hold an action's error
  boundary (`_rsc_boundary`: the action follow-up's R4, Back/Forward's
  revalidation, the cross-tab refresh): the walk stops there,
  as an error-boundary response's does, claims the boundary and its outlet's
  loader ids in `matched`, and sends no segment for it; an id on no entry of
  the route's chain renders the page whole and warns in development
  (`resolveAllSegments`; pinned by `boundary-cut.test.tsx` and, on a
  `Prerender()` route, `stored-source.rsc-test.tsx`). The stale defaults are
  pinned by semantic-matrix row R5,
  `src/testing/__tests__/stale-revalidation-defaults.rsc-test.tsx` (a cache()
  route and a ppr route included), `src/router/__tests__/revalidation-stale-defaults.test.ts`
  and the `stale-defaults` e2e (both apps, dev and production).

  Consequence: a route entry re-runs as a unit on actions and stale
  revalidations (handler-first preserved), so handler `ctx.set()` data
  consumed by the entry's own children needs no contract. Producer/consumer
  contracts are required only when narrowing with a hard `false` predicate or
  when the producer is an outer entry: an outer layout's handler does not run
  on either, so a route handler or loader that reads its `ctx.set()` value
  re-runs without it, on Back after any action as on an action on its own
  page. The consumer-facing ladder is documented in
  `skills/rango/SKILL.md` ("Passing data down the tree").

- **First-render guarantee (client-knowledge seed).** A segment absent from the
  request's client-segment set (`_rsc_segments`) always renders. The client has
  no cached copy of it, so a `false` decision would emit `component: null` and
  leave a hole rather than keep anything on screen. Predicates may raise that
  decision, never lower it. All four resolvers in
  `router/segment-resolution/revalidation.ts` honour it, in two shapes:

  | Resolver                                             | Shape                                                        |
  | ---------------------------------------------------- | ------------------------------------------------------------ |
  | loaders, layout/route entries, orphan-layout entries | early return `true`; user predicates never run               |
  | parallel slots (`resolveParallelSegments`)           | `defaultOverride.floor` — predicates run, but can only raise |

  The parallel path differs deliberately. PR #482 made it consult predicates
  even for an unknown slot, so a `skip-parent-chain` seed (`false`) could still
  be raised to `true`, and so a predicate that throws a `Response`
  (`throw redirect(...)`) still performs control flow. Flooring instead of
  early-returning keeps both of those while restoring the guarantee. Regressing
  it blanks the slot on the navigation that first introduces it while a direct
  load looks fine — pinned by `parallel-revalidate-fns-invocation.test.ts`
  ("new-segment floor") and three dev+production e2e specs.

- During partial action revalidation:
  - only revalidated segments recompute
  - non-revalidated ancestors do not rerun just to rebuild `ctx.set()` state
  - downstream `ctx.get()` calls therefore see missing/`undefined` upstream
    values unless the producer reruns; the router does not preserve a prior-pass
    ancestor snapshot for you — pinned by the `[R1]` semantic matrix row
- If a child depends on data set by an outer segment:
  - revalidate that outer segment too, or
  - load/guard the data in the child independently.

- **A loader that throws on the action's revalidation does not fail the
  action (JS transport).** The action has run and returned, so its call
  resolves with its result, on every route (`urls()` with or without
  `loading()`, a `clientUrls()` group). The loader's error entry rides to
  its `useLoader` read, as on a navigation, and throws there: the nearest
  boundary to the read catches it. That is the app's own error boundary
  when one sits around the read, else the segment's `errorBoundary()`
  fallback (rendered by the router's `StreamedLoaderErrorBoundary` from the
  marker the throw carries), else the router's root boundary. What sits
  outside that boundary keeps its instance and React state. The commit still
  waits for every loader, so it stays one commit with no fallback. The error
  is reported to `onError` (phase `"loader"`, `isPartial: true`) and to the
  action's `useAction()` state as `revalidationError`. The page holds the
  loader as after any rerun; a later action or navigation that reruns it
  hands its segment new loader data, which clears an `errorBoundary()`
  fallback it left (the boundary resets on the identity of its segment's
  loader data). `notFound()`/`redirect()` from the loader are control flow
  and keep their build-time path. Every refetch the action runs (after
  concurrent actions, after a navigation during the action, after an HMR
  update) renders in action mode the same way, and one the call waits for
  reports its loader's error as the action's `revalidationError`; an answer
  cached while a sibling is still fetching (`concurrent-skip`) is never
  rendered, resolves at its metadata and reports nothing. A loader
  `redirect()` replaces only the route's content and navigates; the layouts
  keep their instance. The error boundary's reset covers the segment's own
  and its ancestors' loader data, since a read walks up the chain. Source:
  `buildLoaderStreams` (`settle`) in `segment-system.tsx`, `revalidationErrorOf`
  (`decode-loader-results.ts`) called from
  `browser/server-action-bridge.ts` and from `partial-update.ts` in `action`
  mode. Pinned by the `[R3]` semantic matrix row and `e2e/action-failure.test.ts`
  (both apps, dev + production). Not covered: an `intercept()` slot's
  aggregated loaders, and a parallel slot's loaders under its own
  `loading()`, which decode above the slot's content.

- **The same holds on every navigation lane that commits whole.** A fully
  prefetched click, back/forward restored from the history cache, a click
  that renders cached segments and leaving an intercept all await every
  loader before the commit (`forceAwait`), so nothing suspends, and hand
  each settled entry to its read: a loader error throws there, the nearest
  boundary to the read catches it, and the layouts keep their instance. A
  prefetch whose render reported an error (a loader that threw among them,
  pushed to `_renderErrors` by `wrapLoaderWithErrorHandling`) never reaches
  this lane: the server ends it with `PREFETCH_FAILED_ROW`
  (`rsc/prefetch-render-error.ts`), `teeWithCompletion` reports it as not
  ended cleanly and `browser/prefetch/fetch.ts` evicts it, and the click
  sends its own request, which no HTTP cache answers (a prefetch with a live
  part, the only kind that can fail here, carries no `Cache-Control`), so a
  loader that recovered shows its data and one that
  fails again throws at its read as on a plain click (#1170). The
  one exception is the background refresh after back/forward onto a stale
  entry (`stale-revalidation`): nobody asked for it and the page on screen
  works, so a loader it re-ran that threw makes `partial-update.ts` reject
  after the build and before the commit, so nothing on screen changes, and
  the entry is not re-cached. That holds for a partial answer and for a full
  one (`isPartial: false`, a refresh the server could not match partially), and
  `navigation-bridge.ts` logs `[Browser] Background revalidation failed` (the
  owner's call). A loader `redirect()` replaces only the route's
  content and navigates; `notFound()` renders its
  not-found UI in the segment. Only the document lane (SSR and its
  hydration) decodes a settled entry in the build, for a `{ ssr: "await" }`
  loader, and replaces the whole page for its `redirect()`, because Fizz has
  no boundary to catch a throw at the read. Before, these lanes
  decoded the set in the build: an error with no `errorBoundary()` rejected
  `renderSegments`, so a fully prefetched click put the whole page under the
  root boundary and back/forward refetched the entry (in the e2e fixture,
  without `loading()`, the previous page stayed on screen under the restored
  URL); with `loading()` the decode threw above the route. Pinned by the
  `[R4]` semantic matrix row, `e2e/settled-lane-errors.test.ts` (both apps,
  dev + production, the stale-refresh exception included),
  `src/__tests__/action-loader-error-in-place.test.tsx` and
  `src/__tests__/partial-update.test.ts`. On that document lane an error has
  to carry a fallback, or it rejects `renderSegments`: Fizz fails the shell
  (the host's raw 500) and a shell HIT's hydration throws in
  `NavigationProvider`'s `use(payload.root)`, above every error boundary (a
  blank page). So a flagged loader's error with no `errorBoundary()` (and no
  `defaultErrorBoundary`) gets the router's default error boundary on the
  server (`useDefaultErrorBoundary` in
  `router/loader-resolution.ts` `wrapLoaderWithErrorHandling`, passed by
  `resolveOwnerLoaders` in `segment-resolution/revalidation.ts` for `awaitBeforeFlush` loaders), and
  every flagged loader error answers 500, declared boundary included, pinned by `e2e/flagged-loader-default-boundary.test.ts` (both
  apps, dev + production).

- **A fill request (`prefetch: false`) is the same rule with no way out.**
  Deferred work runs in the fill, after the prefetch already rendered the
  rest. Middleware runs there as on any render pass, so what middleware puts
  in context is there. Handlers outside the deferred unit do not run: the
  client holds their segments, and a fill skips a held segment without asking
  its `revalidate()`. So a value a held handler would have set with
  `ctx.set()` is `undefined` to the deferred work, exactly like the `[R1]`
  case above.

  The difference from an action revalidation is that you cannot fix it with a
  `revalidate()` contract: predicates are not consulted in a fill. A flagged
  loader that needs a value from a layout above it has three options: read it
  from middleware context instead, compute it in the loader, or move the
  `loading(fallback, { prefetch: false })` up to the entry that produces the
  value so the producer is deferred with its consumer (inside one deferred
  unit the handler-first order holds as usual).

  The same reasoning is why a deferrable loader cannot call `ctx.rendered()`:
  the barrier waits for handlers that a fill does not run. That one is a hard
  error rather than a silent `undefined`
  (`docs/internal/rendered-barrier.md`, "Guard Rules").

### Revalidation Contracts Pattern

For shared `ctx.set()` data, prefer named revalidation contracts and reuse
them on both producer and consumer segments. A contract returns `true` on
`stale` too: Back after any action re-runs the route by default, and a
producer that sits it out leaves the consumer reading `undefined`.

```ts
// revalidation-contracts.ts
export const revalidateCartData = ({
  actionId,
  stale,
}: {
  actionId?: string;
  stale?: boolean;
}) => stale || (actionId?.includes("src/actions/cart.ts#addToCart") ?? false);
```

```ts
layout(CartLayout, () => [
  revalidate(revalidateCartData), // producer reruns
  path("/cart", CartPage, { name: "cart" }, () => [
    revalidate(revalidateCartData), // consumer reruns
  ]),
]);
```

Multiple dependency domains can coexist. Compose multiple contracts in the same
segment when it depends on multiple upstream data sources.

```ts
layout(ShellLayout, () => [
  revalidate(revalidateAuthData),
  revalidate(revalidateCartData),
  path("/checkout", CheckoutPage, { name: "checkout" }, () => [
    revalidate(revalidateAuthData),
    revalidate(revalidateCartData),
  ]),
]);
```

### Contract Handoff Helpers

To avoid repeating `revalidate(contract)` at each callsite, package contracts
as reusable DSL helpers that can be imported and spread into any segment.

```ts
// revalidation-contracts.ts
import { revalidate } from "@rangojs/router";

export const revalidateAuthData = ({ actionId, stale }) =>
  stale || (actionId?.includes("src/actions/auth.ts#") ?? false);

export const revalidateCartData = ({ actionId, stale }) =>
  stale || (actionId?.includes("src/actions/cart.ts#") ?? false);

export const revalidateAuth = () => [revalidate(revalidateAuthData)];

export const revalidateCart = () => [revalidate(revalidateCartData)];
```

```ts
import { revalidateAuth, revalidateCart } from "./revalidation-contracts";

urls(({ path, layout }) => [
  layout(ShellLayout, () => [
    revalidateAuth(),
    revalidateCart(),
    path("/checkout", CheckoutPage, { name: "checkout" }, () => [
      revalidateAuth(),
      revalidateCart(),
    ]),
  ]),
]);
```

## Prerender Contract

- Prerender build passes are full render passes.
- Child layouts/parallels inside the prerendered path can read handler-set data
  in that same build render pass. Pinned by the `[PR1]` semantic matrix row.
- Runtime passthrough and action revalidation still follow partial revalidation
  rules. Pinned by the `[PT1]` semantic matrix row.

## Middleware Placement Guidance

- Use global middleware for request-level concerns:
  auth guards, request ownership, coarse policy checks.
- Use route middleware for render-level concerns:
  context shaping for handlers/layouts, render headers, route-scoped cookies.
- Use wrapping middleware to scope middleware to a subset of routes
  without introducing a visible layout:
  `middleware(authMw, () => [path("/admin", AdminPage)])`.
  This creates a transparent layout (renders `<Outlet />`) that carries
  the middleware only for its children.

## PE vs JS Parity Expectations

For equivalent action intents, JS and PE paths should match on:

- render visibility of route middleware effects
- cookie/header propagation in responses
- segment data expectations for revalidated/rerendered scopes

When behavior diverges, treat it as a contract bug unless explicitly documented.

Documented divergence: a loader that throws on the action's revalidation. The
JS transport resolves the call, throws at the loader's read where the nearest
boundary catches it, and reports `revalidationError` (`[R3]`); a PE form post
renders the whole document after the action, so the loader's failure renders
as on a page load, and there is no call or `useAction()` state to report to.

## Contract Change Process

Any semantic change to this model must include:

1. updates to this document
2. updates to affected skill docs
3. semantic e2e coverage for dev + production
4. review against the semantic checklist:
   [semantic-change-checklist.md](./semantic-change-checklist.md)
