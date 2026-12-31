/**
 * renderRoute — a React-Testing-Library-style helper for unit-testing CLIENT
 * components that read @rangojs/router client context (useParams, useReverse,
 * Outlet, useNavigation, useLoader).
 *
 * Peer of React Router's createRoutesStub and Expo Router's renderRouter. It
 * mounts the router's NavigationProvider plus a synthetic segment tree so that
 * a component under test sees real router context, without spinning up a
 * server, a Vite build, or a real Flight round-trip.
 *
 * FIDELITY CONTRACT — read before relying on this helper:
 * This renders the CLIENT tree ONLY. The segment tree is built synthetically
 * from the `routes` you pass; there is no server render and no Flight
 * (de)serialization. Consequences:
 *   - It will NOT catch server/client boundary reference-identity remount bugs
 *     (a server-serialized component reference differing from the client
 *     reference). Use renderServerTree / e2e for those.
 *   - It will NOT catch real Flight serialization errors (non-serializable
 *     props crossing the RSC boundary), loader execution on the server,
 *     middleware, or handler ordering. Those are renderServerTree / renderHandler
 *     / e2e territory.
 *   - Loader data, location state, handle output, and outlet pending state are
 *     SEEDED directly into client context (see the `loaders` / `locationState` /
 *     `handles` / `outletPending` options) — nothing is executed on the server.
 *     This exercises the context read path, not the run path.
 *   - navigate() drives the navigation lifecycle as a click does:
 *     useNavigation() reads loading from the call and idle with the commit,
 *     and useLinkStatus().pending is true for every link to the destination
 *     (for a <Link> click, the clicked link only) until the commit, which
 *     React holds with it. A `transition` spec plus a pending
 *     Promise seeded via navigate(url, { loaders }) commits through
 *     production's commitInTransition (browser/partial-update.ts), which React
 *     holds: useNavigation() stays loading and the held reader's
 *     useLoader().isLoading reads true until the data lands. Without
 *     `transition` the commit is urgent (production's same-structure hold is
 *     not modeled). navigate(url, { streamUntil }) gives the navigation a
 *     response stream that stays open past the commit (isStreaming).
 *     useAction().state stays idle: no action runs.
 *   - prefetch(url) keeps a page as a prefetch made now carries it, and
 *     action() lands a server action's response: the page on screen
 *     re-renders with its post-write loader data, and, without
 *     `keepClientCache`, production's store marks every history entry and
 *     prefetch stale (browser/navigation-store.ts). A navigate(url) to a
 *     prefetched page commits the prefetch's data; when an action made it
 *     stale, the page then revalidates once the navigation settled, in the
 *     lane production's Back uses (useNavigation() idle), with the loader
 *     data current then. The prefetch request, its decode and the HTTP cache
 *     are e2e territory.
 *   - navigate() and action() keep a loader whose data they carry as the
 *     object the page on screen was given: its segment comes from that
 *     page's history entry, as production's reconcile keeps a segment the
 *     server did not send, so a load() that landed before stays the page's
 *     data (keepHeldLoaders). A new object re-runs the loader, and so does
 *     refresh(), as production's router.refresh() re-runs every loader.
 *   - useLoader().load() and a refreshGroup refresh reach the loader endpoint:
 *     renderRoute answers a GET for `_rsc_loader=<id>` with the last value the
 *     test gave that loader (the render seeds or respondToLoads()),
 *     unencoded; a pending Promise holds the answer until it settles, and a
 *     rejection is the loader's error. Needs the testing kit's
 *     `@vitejs/plugin-rsc/browser` alias (rangoTestAliases). A load() with params
 *     is answered with a loaderError; a body and non-GET loads are not answered.
 *     The answer carries no handle values: what a loader pushes on a read is
 *     serveShellRequest's readLoader() and e2e territory.
 *   - A spec's transition({ when }) decides every commit with production's
 *     browser decision: navigate() and useRouter().push model kind "push",
 *     useRouter().replace kind "replace", refresh() kind "revalidate", and a
 *     back/forward that restores a page kind "pop". Action and optimistic
 *     clientUrls() swap decisions are e2e territory.
 *   - Location state reaches readers the way it does in production:
 *     NavigationProvider holds the committed entry's state next to the
 *     payload, so a navigation whose loader the test holds keeps the entry
 *     being left on screen with its own state. A `popstate` event is a
 *     back/forward onto the entry history.state holds. When it is the
 *     mounted entry or one a navigate() wrote, history still holds the state
 *     written there, and another page is on screen, its page is restored
 *     from the history cache, with the handle values it had, as production's
 *     restore is; otherwise the tree keeps its location. A stale entry's
 *     revalidation on Back, a restore that fetches, a server action's
 *     location state, a redirect's and an intercept's are e2e territory.
 *   - navigate(url, { intercept: true }) models a navigation the server
 *     intercepts: the page on screen stays under the view and the entry
 *     records it, as production's intercept commit does, so
 *     useInterceptSource() reads it and a back/forward restores it. The
 *     view's own tree and loaders, and an action from it, are e2e territory.
 * What it DOES cover: client hooks that read NavigationProvider /
 * OutletContext — useParams, useReverse, useHref, useMount, useNavigation,
 * useRouter, usePathname, useInterceptSource, useSearchParams,
 * Outlet/useOutlet nesting and seeded
 * descendant pending state, useLoader/useFetchLoader (seeded data),
 * useLocationState (seeded, or written by a navigation), and useHandle
 * (seeded).
 * Basename-mounted apps: pass the `basename` option so useRouter().basename,
 * <Link> prefixing, and useMount/useHref resolve against the mount prefix
 * (without it they resolve at the root "/"). For an include("/shop", ...)
 * subtree, pass the `mount` option so useMount() returns the mounted prefix
 * (the segment chain is wrapped in a MountContext exactly as in production).
 */

import { decideTransitionGatedOff } from "../browser/transition-when.js";
import {
  StrictMode,
  startTransition,
  useEffect,
  type ReactNode,
  type ComponentType,
} from "react";
import type { RenderResult } from "@testing-library/react";
import { renderSegments } from "../segment-system.js";
import {
  createNavigationStore,
  generateHistoryKey,
  liveHandleDataForCache,
} from "../browser/navigation-store.js";
import { createEventController } from "../browser/event-controller.js";
import { applyLateHandles } from "../browser/fetched-loader-handles.js";
import { pushedByKey } from "../handles/pushed-by.js";
import { resolveDeferredHandleValues } from "../handles/deferred-resolution.js";
import {
  commitInTransition,
  shouldStartViewTransition,
} from "../browser/partial-update.js";
import type {
  BeforeReloadEvent,
  HandleData,
  NavigateOptions,
  NavigateOptionsInternal,
  NavigationStore,
  NavigationBridge,
  NavigationUpdate,
  UpdateSubscriber,
} from "../browser/types.js";
import type {
  EventController,
  NavigationHandle,
} from "../browser/event-controller.js";
import type { ResolvedSegment, RscMetadata } from "../browser/types.js";
import { NavigationProvider } from "../browser/react/NavigationProvider.js";
import {
  compilePattern,
  buildParamsFromMatch,
} from "../router/pattern-matching.js";
import { normalizeBasename } from "../router/basename.js";
import type {
  LoaderDefinition,
  TransitionConfig,
  TransitionWhenKind,
} from "../types.js";
import {
  setCurrentHistoryStateListener,
  setLocationStateVersion,
  type LocationStateDefinition,
} from "../browser/react/location-state-shared.js";
import {
  buildHistoryState,
  applyDocumentLocationState,
  clearLocationStateOnDocumentLoad,
  keptEntryState,
  pushHistoryWithIdx,
  resolveNavigationState,
  shownLocationState,
} from "../browser/history-state.js";
import { withLocationStateKey } from "./location-state-key.js";
import type { Handle } from "../handle.js";
import type { ThemeConfig } from "../theme/types.js";
import { resolveThemeConfig } from "../theme/constants.js";
import { isUnderTestRunner } from "../runtime-env.js";
import { loaderAnswerResponse } from "./vitest-stubs/plugin-rsc-browser.js";
import { WIRE } from "../wire-params.js";
import {
  scheduleStalePrefetchRevalidation,
  setupNavigationBridgeDelegatedPrefetch,
} from "../browser/navigation-bridge.js";
import { resetPrefetchObserverForTesting } from "../browser/prefetch/observer.js";
import type { PrefetchStrategy } from "../router/prefetch-default.js";
import { auditTreeCause, forgetSuspenseAudit } from "../suspense-audit.js";
import {
  currentPrefetchEpoch,
  isPrefetchStale,
} from "../browser/prefetch/cache.js";

const TEST_ORIGIN = "http://localhost";
let activePrefetchRegistrations = 0;
let pendingPrefetchReset: object | undefined;

/**
 * Seed shape for `options.handle`, matching the handle wire format:
 * `{ [handleName]: { [segmentId]: pushedValues[] } }` (each segment accumulates
 * an array of values pushed for that handle).
 */
export type HandleDataSeed = Record<string, Record<string, unknown[]>>;

/**
 * Where a handle seed lands: the index of a spec in `routes` (its layout or
 * route segment), or `[index, "@slot"]` for a slot that spec declares
 * (`RenderRouteSpec.slots`). Omitted: the leaf route.
 */
export type HandleSegment = number | readonly [number, `@${string}`];

/**
 * `[handle, values, segment?]`: the values the server pushed for `handle` in
 * one segment (the leaf route when `segment` is omitted).
 */
export type HandleSeed = readonly [Handle<any, any>, unknown[], HandleSegment?];

const syntheticIds = new WeakMap<object, string>();
let syntheticIdCounter = 0;

function ensureSyntheticId(loader: object): string {
  const existing = (loader as { $$id?: string }).$$id;
  if (existing) return existing;
  let id = syntheticIds.get(loader);
  if (!id) {
    id = `__rango_test_id_${syntheticIdCounter++}`;
    syntheticIds.set(loader, id);
  }
  (loader as { $$id?: string }).$$id = id;
  return id;
}

function cloneHandleSeed(seed?: HandleDataSeed): HandleDataSeed {
  const out: HandleDataSeed = {};
  for (const [name, segMap] of Object.entries(seed ?? {})) {
    out[name] = { ...segMap };
  }
  return out;
}

export interface RenderRouteSpec {
  /**
   * The route pattern this node matches, e.g. "/products/:productId". The LAST
   * spec in the array is treated as the leaf route; earlier specs are layouts
   * wrapping it. Only the leaf pattern is matched against the `request` URL to
   * extract params; layout patterns are informational.
   */
  path: string;
  /** The component rendered for this node (the leaf route or a layout body). */
  Component: ComponentType;
  /**
   * Optional layout component. When set on the LEAF spec it wraps the route in
   * its own layout segment (useful for a route that owns a layout). Prefer
   * expressing layouts as their own array entries instead.
   */
  layout?: ComponentType;
  /**
   * Loader ids ($$id) whose seeded data (from `options.loaderData`) should be
   * attached to THIS node's segment so useLoader/useFetchLoader resolve it from
   * context. When omitted, every key in `options.loaderData` is attached to the
   * leaf route segment.
   */
  loaderIds?: string[];
  /** Optional route name (informational; not used for matching). */
  name?: string;
  /**
   * The `transition()` config this node declares (`{}` for a bare
   * `transition()`), attached to its segment as the DSL does. Puts the chain in
   * a transition scope: param-agnostic keys (segment-system.tsx) and a held
   * navigate() commit, so a pending loader seed passed to
   * `router.navigate(url, { loaders })` pins `useLoader().isLoading`.
   */
  transition?: TransitionConfig;
  /**
   * Parallel slots this node declares (`parallel({ "@side": Side })`), each
   * rendered where the node's component places `<ParallelOutlet name>`. A
   * slot given as `{ Component, intercept: true }` is an intercept's: it
   * renders through the same slot outlet, as an intercepting navigation's
   * does. Each is a segment of its own (`L0.@side`), so a handle seed or a
   * client push can land in it.
   */
  slots?: Readonly<
    Record<
      `@${string}`,
      ComponentType | { Component: ComponentType; intercept: true }
    >
  >;
}

/**
 * Options for renderRoute.
 */
export interface RenderRouteOptions {
  /**
   * The initial location to render at: a `Request`, or a URL string (absolute or
   * path). Only the URL is read (this is a client render — headers/method are
   * ignored); named `request` for parity with the other primitives. Defaults to
   * the leaf spec's static prefix or "/".
   */
  request?: Request | string;
  /**
   * Loader data to seed into client context, keyed by loader id ($$id). A
   * component calling useLoader(SomeLoader) reads `loaderData[SomeLoader.$$id]`.
   * Seeded values are placed in the route segment's OutletProvider context, so
   * the read path is exercised without executing any loader.
   */
  loaderData?: Record<string, unknown>;
  /**
   * Descendant client-route pending state to seed into each synthetic segment's
   * production OutletProvider, so `useOutlet().pending` can be tested alongside
   * `useOutlet().content`. Defaults to false.
   *
   * This is a seeded outlet-context value only. It does not model arbitrary
   * Suspense, navigation, or action pending state.
   */
  outletPending?: boolean;
  /**
   * Loaders to seed by REFERENCE — the robust way to test a component that calls
   * `useLoader(loader)`. A real `createLoader()` handle has an empty `$$id` in a
   * bare test (the id is injected by the Vite plugin at build time), so keying
   * `loaderData` by `$$id` collides under `""` and `useLoader` resolves nothing.
   * Passing `[loader, data]` pairs lets renderRoute assign a synthetic stable id
   * and wire `useLoader` to it. Prefer this over `loaderData` for real handles.
   *
   * NOTE: when a real handle has no `$$id`, renderRoute MUTATES it to assign a
   * synthetic stable id (so repeat renders key consistently). This is a side
   * effect on your input object; a handle reused across tests keeps that id.
   *
   * @example
   * // useLoader returns an ENVELOPE — destructure `data`, it is not the bare value.
   * function CartBadge() {
   *   const { data } = useLoader(CartLoader); // NOT `useLoader(CartLoader).itemCount`
   *   return <span>{data.itemCount}</span>;
   * }
   * renderRoute([{ path: "/cart", Component: CartBadge }], {
   *   loaders: [[CartLoader, { itemCount: 3, total: 89.97 }]],
   * });
   */
  loaders?: ReadonlyArray<readonly [LoaderDefinition<any>, unknown]>;
  /**
   * Explicit params. Merged over (and overriding) params extracted from the
   * `request` URL. Use this when the URL alone cannot express the params, or to
   * avoid relying on URL parsing. Supplying params also OPTS OUT of the
   * request/leaf match check: a `request` whose pathname does not resolve the
   * leaf is normally rejected under the test runner, but passing params here
   * tells renderRoute the request is intentionally not the param source.
   */
  params?: Record<string, string>;
  /**
   * Location-state values to seed by REFERENCE, for components that call
   * `useLocationState(StateDef)`. Like loaders, a real `createLocationState()`
   * handle has an empty injected key in a bare test, so pass `[def, value]`
   * pairs; renderRoute assigns a synthetic key and writes it to `history.state`.
   * With `hydrate: true` a `clearOnReload` definition's seed is removed before
   * hydration, as on a document load.
   *
   * @example
   * renderRoute([{ path: "/", Component: FlashBanner }], {
   *   locationState: [[FlashMessage, { text: "Saved" }]],
   * });
   */
  locationState?: ReadonlyArray<
    readonly [LocationStateDefinition<any, any>, unknown]
  >;
  /**
   * Location state the document response carries, as `[def, value]` pairs:
   * what a handler, middleware or no-JS form action set with
   * `ctx.setLocationState()` (or a document redirect carried) for this page
   * load. Merged into the entry at start-up as initBrowserApp merges the
   * bootstrap payload's: after `locationState` and, with `hydrate: true`,
   * after the `clearOnReload` pass, so a `clearOnReload` slot given here is
   * applied. With `hydrate: true` a reader hydrates as `undefined` and gets
   * the value once the root has hydrated.
   *
   * @example
   * await renderRoute([{ path: "/", Component: FlashBanner }], {
   *   hydrate: true,
   *   documentLocationState: [[FlashMessage, { text: "Payment declined" }]],
   * });
   */
  documentLocationState?: ReadonlyArray<
    readonly [LocationStateDefinition<any, any>, unknown]
  >;
  /**
   * Handles to seed by REFERENCE, for components that read handle output via
   * `useHandle(SomeHandle)` (e.g. a client `Breadcrumbs` trail). Each entry is
   * `[handle, pushedValues[], segment?]` — the values a segment's handlers would
   * have pushed, attached to the segment `segment` names (a spec's index in
   * `routes`, or `[index, "@slot"]`), the leaf route when omitted.
   * Built-in handles (Breadcrumbs/Meta) have stable ids and work directly.
   *
   * A handle's values are collected over every segment, in segment order — so
   * ANY component in the chain reads the seeded values, a LAYOUT (e.g. a
   * DetailLayout/ActionToolbar reading a handle) just as much as the leaf
   * route. Most handle usage is server-side (`ctx.use(...)`) and is
   * better covered by `renderToFlightString`/e2e; this seeds the client read path
   * only.
   *
   * @example
   * renderRoute([{ path: "/p", Component: BreadcrumbTrail }], {
   *   handles: [[Breadcrumbs, [{ label: "Home", href: "/" }, { label: "P", href: "/p" }]]],
   * });
   */
  handles?: ReadonlyArray<HandleSeed>;
  /**
   * Advanced: raw handle data in wire format
   * `{ [handleId]: { [segmentId]: pushedValues[] } }`. Prefer `handles` (which
   * computes the segment id for you). Merged with `handles`.
   */
  handle?: HandleDataSeed;
  /**
   * Handle values a document delivers after hydration, as a loader's push
   * that is not in the document's handle snapshot is (a push made after the
   * handler output settled, or any loader push on a PPR shell HIT). Each
   * entry is `[handle, values]`: the handle's values after the update, which
   * replace its `handles` seed once the root has hydrated (or mounted). With
   * `hydrate: true` the server HTML is rendered from `handles`, and a reader
   * inside a `<Suspense>` boundary hydrates after the update was applied, as
   * a boundary that hydrates after the root does in production.
   *
   * @example
   * const { serverHtml, recoverableErrors } = await renderRoute(routes, {
   *   hydrate: true,
   *   handles: [[Notes, ["from-handler"]]],
   *   lateHandles: [[Notes, ["from-handler", "from-loader"]]],
   * });
   */
  lateHandles?: ReadonlyArray<HandleSeed>;
  /**
   * Route name -> pattern map. Informational for parity with the server test
   * context; client useReverse takes its map directly as an argument, so this
   * is not consumed by the client hooks.
   */
  routeMap?: Record<string, string>;
  /**
   * Router basename (the `createRouter({ basename })` value). Wired into
   * NavigationProvider so `useRouter().basename`, `<Link>` href prefixing, and
   * `useMount`/`useHref` resolve against the mounted prefix instead of the root.
   * Normalized exactly like createRouter (leading slash forced, trailing
   * stripped, bare "/" -> undefined). Defaults to undefined (root mount).
   */
  basename?: string;
  /**
   * include() mount prefix, to model an `include("/shop", ...)` subtree so a
   * component (route OR layout in the chain) calling `useMount()` returns the
   * mounted prefix instead of "/". Wraps the segment chain in a MountContext
   * exactly as `renderSegments` does in production (a segment whose `mountPath`
   * is set is wrapped in a MountContextProvider). Normalized like a path prefix
   * (leading slash forced, trailing stripped, bare "/" -> root). Defaults to "/".
   * An explicitly-passed `request` must match the leaf `path` directly (paths are
   * include-RELATIVE; the mount does NOT rewrite the request) — pass the relative
   * path, not the mount-prefixed one, or renderRoute throws rather than silently
   * rendering empty params.
   *
   * @example
   * renderRoute([{ path: "/c/wine", Component: ProductPage }], { mount: "/shop" });
   * // useMount() inside ProductPage returns "/shop"
   */
  mount?: string;
  /**
   * Theme config in the `createRouter({ theme })` shape (resolved internally) to
   * wrap the tree in a ThemeProvider. Defaults to no provider. Note: a component
   * that calls `useTheme()` REQUIRES a provider — it throws "used outside
   * ThemeProvider" without one — so pass a config (e.g. `true`) to test such a
   * component.
   */
  theme?: ThemeConfig | true;
  /**
   * CSP nonce to seed via NonceContext, so a component calling `useNonce()`
   * (e.g. an analytics/GTM head-script component) sees this value — mirroring
   * what the SSR renderer provides per request. Defaults to undefined (the
   * browser default), matching production client behavior.
   *
   * @example
   * const { getByTestId } = await renderRoute(
   *   [{ path: "/", Component: NonceProbe }],
   *   { nonce: "test-nonce" },
   * );
   * expect(getByTestId("nonce").textContent).toBe("test-nonce");
   */
  nonce?: string;
  /**
   * Router default prefetch strategy scoped to this rendered tree. This mirrors
   * `createRouter({ defaultPrefetch })` for Links and eligible plain anchors
   * inside `basename`. `data-prefetch="false"`/`"none"` opts out; `"true"`
   * allows an application route with a common static-resource suffix but does
   * not override a `"none"` default.
   */
  defaultPrefetch?: PrefetchStrategy;
  /**
   * Hydrate instead of mounting fresh: the same element is rendered to HTML
   * (react-dom/server `renderToString`), placed in the container and hydrated.
   * The result gains `serverHtml` and `recoverableErrors`
   * (RenderRouteHydrateResult). `data-hydrated` is set on `<html>` after
   * hydration, as production's root does, and removed on unmount.
   *
   * Limits:
   * - The server pass runs without `window` and `document`, and only those. A
   *   hook that reads a global that stays defined there (`history`,
   *   `localStorage`, `navigator`) outside a server snapshot renders the same
   *   in both passes here and can still mismatch in real SSR.
   * - Content that suspends in the server pass (`lazy`, a pending or untracked
   *   `use()` promise) is emitted as its fallback and client-rendered, not
   *   hydrated; React reports the boundary in `recoverableErrors`. Outside any
   *   `<Suspense>` it rejects: production's server waits for it, this
   *   synchronous pass cannot.
   * - An error the server pass throws outside any `<Suspense>` fails the
   *   shell. Production answers a recovery document and the browser renders
   *   the tree with `createRoot` instead of hydrating it; so does this mode,
   *   and the result's `shellError` holds the error.
   * - Needs @testing-library/react >= 16.2.0; throws on older versions.
   */
  hydrate?: boolean;
  /**
   * The path middleware rewrote `request` to (`throw rewrite()`): the leaf
   * route is matched against it for params, while the location stays
   * `request`, as on a rewritten document. The server pass and hydration
   * both see `request` (`usePathname()`, `useSearchParams()`), as production
   * renders a rewritten page with the visitor's URL (`/middleware` skill).
   */
  rewrite?: string;
}

/**
 * Imperative handle returned alongside the RTL result.
 */
export interface TestRouterHandle {
  /**
   * Navigate to a new URL. Re-resolves the URL against the supplied `routes`,
   * updates params + location, and re-renders the segment tree. This is a
   * client-only navigation: no server fetch occurs, so only the components in
   * `routes` can be reached.
   *
   * `options.loaders` seeds loader data for THIS navigation, merged over the
   * render-time seeds (the data a real navigation's response would carry). A
   * pending Promise suspends the read like a streaming Flight chunk. When a
   * spec in the chain has `transition`, the commit goes through production's
   * commitInTransition: the reader stays on screen with
   * `useLoader().isLoading === true`, and `useNavigation().state` reads
   * "loading", until the promise settles. Settle it inside RTL's `act()` to
   * flush the commit. Without `transition` the commit is urgent and the read
   * suspends to the nearest Suspense boundary.
   *
   * @example
   * await router.navigate("/products/2", { loaders: [[ProductLoader, next]] });
   * // reader: isLoading true, old data
   * await act(async () => resolve({ name: "Product 2" }));
   * // reader: isLoading false, new data
   *
   * `options.transition: false` is the per-navigation opt-out
   * (`router.push(url, { transition: false })`, `<Link transition={false}>`):
   * the commit is urgent and no transition({ when }) predicate is called.
   *
   * `options.state` and `options.replace: true` write the history entry the
   * way `useRouter().push(url, { state })` and `.replace(url, { state })` do,
   * so a test can carry location state on a navigation whose loader it
   * holds: `state` pushes an entry with it, `replace: true` replaces the
   * current entry (with `state`, or with none, which drops the entry's
   * location state as a production replace does). With neither, history is
   * left alone and readers keep the state they have: `navigate(url)` and
   * `navigate(url, { replace: false })` are the same call.
   *
   * `options.handles` are the destination's handle pushes (`[handle,
   * values, segment?]`, as in `renderRoute`'s own `handles`). They arrive on the response's handle stream, so `useHandle`
   * readers take them with the page's commit: while React holds the page,
   * readers keep the values of the page being left.
   *
   * `options.streamUntil` gives the navigation a response stream, as a real
   * response has: it opens in a task after the call, before the commit (the
   * response arrives, and `useNavigation().pendingUrl` clears), and stays open
   * until the promise settles (a page that streams a tail past its commit:
   * `isStreaming` reads true until then). Without it the navigation has no
   * stream. A navigation that a newer one or a back/forward aborts before its
   * response arrives opens none and commits nothing; one aborted after its
   * response arrived stops counting as streaming at the abort, as in
   * production, where its response streams on and is ignored.
   *
   * @example
   * const tail = deferred();
   * await router.navigate("/products/2", { streamUntil: tail.promise });
   * // useNavigation(): idle, isStreaming true
   * await act(async () => tail.resolve());
   * // useNavigation(): idle, isStreaming false
   *
   * A navigation started while React holds a page shows its page once the
   * call resolves, with or without act(). A `<Link>` click over a held page
   * still goes inside `await act(async () => ...)` (docs/testing.md).
   *
   * @example
   * await router.navigate("/products/2", { loaders: [[ProductLoader, next]] });
   * // React holds /products/2
   * await router.navigate("/products/3", { transition: false });
   * // /products/3 is on screen
   *
   * `options.intercept: true` is a navigation the server intercepts (an
   * `intercept()` whose `when` passed): the page on screen stays under the
   * view, with its segments and loader data, while the location moves to
   * `url`. The commit pushes a history entry (replaces it with `replace:
   * true`) that records the page under the view, as production's intercept
   * commit does, so `useInterceptSource()` reads that page's address and a
   * back/forward onto the entry restores it. From a view already open the
   * new view stays over the same page. The view's own tree, loaders and an
   * `action()` from it are e2e territory: `loaders` is refused here.
   *
   * @example
   * await router.navigate("/photos/1", { intercept: true });
   * // usePathname(): "/photos/1", useInterceptSource(): "/feed"
   */
  navigate(
    url: string,
    options?: Pick<RenderRouteOptions, "loaders" | "handles"> &
      Pick<NavigateOptions, "state" | "replace" | "transition"> & {
        streamUntil?: Promise<unknown>;
        intercept?: boolean;
      },
  ): Promise<void>;
  /**
   * Re-render the current location, as router.refresh() does: a spec's
   * transition({ when }) decides it with kind "revalidate" (`to` is `from`).
   * `options.loaders` is the loader data the response carries, merged over
   * the render-time seeds as in navigate(). `options.handles` are the handle
   * values the response carries, on its handle stream, as in navigate().
   */
  refresh(
    options?: Pick<RenderRouteOptions, "loaders" | "handles">,
  ): Promise<void>;
  /**
   * Prefetch `url`, as a `<Link>` hover or viewport trigger does: the page is
   * kept with the loader data its response would carry now (the render-time
   * seeds, `options.loaders` merged over). A later `navigate(url)` without
   * `loaders` commits that data, whatever the seeds are by then.
   *
   * The prefetch is stamped with production's stale epoch
   * (browser/prefetch/cache.ts): an `action()` without `keepClientCache`
   * makes it stale. A click on a stale prefetch commits it at once, then the
   * page revalidates once the navigation settled (its `streamUntil` ended),
   * in Back's stale-revalidation lane: `useNavigation().state` stays "idle"
   * and `isNavigating` reads true while its request is open, `useLinkStatus`
   * shows no pending state, and the commit runs through commitInTransition
   * with kind "revalidate", reading the loader data current then. A newer
   * navigation aborts it.
   *
   * @example
   * router.prefetch("/cart"); // carries count 2
   * await router.action({ loaders: [[BasketLoader, { count: 3 }]] });
   * await router.navigate("/cart"); // count 2, at once
   * await waitFor(() => expect(count()).toBe("3")); // revalidated
   */
  prefetch(url: string, options?: Pick<RenderRouteOptions, "loaders">): void;
  /**
   * Land a server action's response on the page on screen. `loaders` are the
   * loader values after the action's write: they become the data every
   * later response carries, and the page on screen re-renders with them in
   * the action lane (commitInTransition, kind "action", unless
   * transition({ when }) gates it off). Without `keepClientCache`,
   * production's store then marks every history entry and every prefetch
   * stale (`markCacheAsStaleAndBroadcast()`), as the action bridge does:
   * nothing is flushed and the state cookie is not rotated.
   * `keepClientCache: true` is the `keepClientCache()` directive: caches stay
   * fresh. The action's own lifecycle (`useAction()`), its follow-up and its
   * redirect are e2e territory.
   */
  action(
    options?: Pick<RenderRouteOptions, "loaders" | "handles"> & {
      keepClientCache?: boolean;
    },
  ): Promise<void>;
  /**
   * A server push that arrives after the page committed (a settled
   * `push(promise)` or `.defer()`, a streamed loader's push, a `ppr`
   * live-lane push): each `[handle, values, segment?]` replaces that handle's
   * server values in that segment, through production's late handle channel
   * (`applyLateHandles`: the controller's late write, then the page's history
   * entry). The other segments' server values stay. `pushedBy`: the loader
   * whose run pushed the values (a streamed loader body's push, tagged as the
   * server tags it), so a seed replaces only that run's values in the
   * segment; omitted, the segment's handler pushed them. A loader whose data
   * a `load()` refreshed since keeps the page's values: the read is newer.
   *
   * @example
   * await router.pushLateHandles([[Meta, [{ title: "Late" }], 0]]);
   * await router.pushLateHandles([[Meta, [{ title: "Item" }]]], {
   *   pushedBy: ItemLoader,
   * });
   */
  pushLateHandles(
    handles: ReadonlyArray<HandleSeed>,
    options?: { pushedBy?: LoaderDefinition<any> },
  ): Promise<void>;
  /**
   * Run the tree's `useBeforeReload` callbacks as the reload of a page older
   * than the server does. `cause` is what met the newer server; `url` is the
   * address about to load, the page's own when omitted. No document loads
   * and the page stays: assert what the callback stored, then render again to
   * test how the next document restores it.
   *
   * @example
   * router.beforeReload({ cause: "action" });
   * expect(sessionStorage.getItem("draft")).toContain("typed text");
   */
  beforeReload(event: {
    cause: BeforeReloadEvent["cause"];
    url?: string;
  }): void;
  /**
   * What `useHandle(handle)` collects over, per segment id: the server's
   * values followed by the client's pushes (`usePushHandle`), as readers
   * merge them. Only segments with values are listed.
   */
  handleData(handle: Handle<any, any>): Record<string, unknown[]>;
  /** The segment id a `HandleSegment` names on the page on screen. */
  segmentId(segment?: HandleSegment): string;
  /**
   * Set what the loader endpoint answers from now on: a later
   * `useLoader().load()` or refreshGroup refresh of each loader resolves to
   * its value (a pending Promise holds the answer, a rejection is the
   * loader's error). Renders nothing; the page on screen keeps its data.
   *
   * `handles`: what the body of each loader in `loaders` pushes on such a
   * read (`[handle, values]`). The reply carries them as rsc/loader-fetch.ts
   * does, and the browser applies them to the loader's segment as it does a
   * real read's (browser/fetched-loader-handles.ts).
   *
   * @example
   * router.respondToLoads({ loaders: [[CartLoader, { count: 3 }]] });
   * fireEvent.click(getByText("Refresh")); // load(): count 3
   */
  respondToLoads(
    options: Pick<RenderRouteOptions, "loaders"> & {
      handles?: ReadonlyArray<readonly [Handle<any, any>, unknown[]]>;
    },
  ): void;
  /**
   * The background revalidations a click on a stale prefetch started, in
   * order: the page's pathname and search, and the segment ids the request
   * holds, as production's bridge plans them
   * (navigation-bridge.ts scheduleStalePrefetchRevalidation). A click on a
   * fresh prefetch, or after a `keepClientCache` action, starts none.
   *
   * @example
   * await router.navigate("/cart"); // a stale prefetch
   * await waitFor(() => expect(router.revalidations()).toHaveLength(1));
   */
  revalidations(): ReadonlyArray<{ url: string; segmentIds: string[] }>;
  /** The current committed pathname. */
  pathname(): string;
  /** The current committed params. */
  params(): Record<string, string>;
  /** The underlying navigation store (advanced use). */
  store: NavigationStore;
  /** The underlying event controller (advanced use). */
  eventController: EventController;
}

/** Result of renderRoute: RTL's render result plus the router handle. */
export type RenderRouteResult = RenderResult & { router: TestRouterHandle };

/** `[def, value]` seeds as `history.state` slots, each def keyed. */
function locationStateSlots(
  seeds:
    | ReadonlyArray<readonly [LocationStateDefinition<any, any>, unknown]>
    | undefined,
): Record<string, unknown> {
  const slots: Record<string, unknown> = {};
  for (const [def, value] of seeds ?? []) {
    slots[withLocationStateKey(def).__rsc_ls_key] = value;
  }
  return slots;
}

/** Result of renderRoute with `hydrate: true`. */
export type RenderRouteHydrateResult = RenderRouteResult & {
  /** The HTML the server pass produced, as placed in the container. */
  serverHtml: string;
  /**
   * Messages of the errors React recovered from (`onRecoverableError`): a
   * hydration mismatch that made it re-render on the client, or a boundary the
   * server pass could not finish. Empty means the tree hydrated as rendered.
   * Live: React appends for as long as the root is mounted. An attribute-only
   * mismatch is NOT here — React keeps the server attribute and only logs it
   * with `console.error` in development.
   */
  recoverableErrors: string[];
  /**
   * The error the server pass threw outside any `<Suspense>` (a shell error),
   * or undefined. When set, the tree was rendered with `createRoot`, as the
   * browser renders production's recovery document, so the router's error
   * boundaries ran on the client: assert what they show. `serverHtml` is then
   * empty.
   */
  shellError: unknown;
};

interface ResolvedMatch {
  params: Record<string, string>;
  pathname: string;
}

function DelegatedPrefetchRegistration({
  bridge,
}: {
  bridge: NavigationBridge;
}): null {
  useEffect(() => {
    const unregister = bridge.registerDelegatedPrefetch();
    pendingPrefetchReset = undefined;
    activePrefetchRegistrations++;
    return () => {
      try {
        unregister();
      } finally {
        activePrefetchRegistrations--;
        if (activePrefetchRegistrations === 0) {
          const reset = {};
          pendingPrefetchReset = reset;
          queueMicrotask(() => {
            if (
              pendingPrefetchReset !== reset ||
              activePrefetchRegistrations !== 0
            ) {
              return;
            }
            pendingPrefetchReset = undefined;
            resetPrefetchObserverForTesting();
          });
        }
      }
    };
  }, [bridge]);
  return null;
}

/**
 * initBrowserApp calls the bridge's registerLinkInterception, which is where
 * production listens for `popstate` (navigation-bridge.ts); a rendered tree
 * has no initBrowserApp.
 */
function LinkInterceptionRegistration({
  bridge,
}: {
  bridge: NavigationBridge;
}): null {
  useEffect(() => bridge.registerLinkInterception(), [bridge]);
  return null;
}

/**
 * The loader endpoint `useLoader().load()` fetches (`_rsc_loader=<id>`):
 * installed on `fetch` while the tree is mounted, every other request passed
 * through. A test that stubs `fetch` after the mount replaces it.
 */
function LoaderEndpoint({
  answer,
}: {
  answer: (loaderId: string, hasParams: boolean) => Promise<Response>;
}): null {
  useEffect(() => {
    const passThrough = globalThis.fetch;
    // useLoader fetches with a URL string and an init.
    const endpoint: typeof fetch = (input, init) => {
      const url = new URL(String(input), TEST_ORIGIN);
      const loaderId = url.searchParams.get(WIRE.loader);
      if (
        loaderId !== null &&
        (init?.method ?? "GET").toUpperCase() === "GET"
      ) {
        return answer(loaderId, url.searchParams.has(WIRE.loaderParams));
      }
      return passThrough(input, init);
    };
    globalThis.fetch = endpoint;
    return () => {
      if (globalThis.fetch === endpoint) globalThis.fetch = passThrough;
    };
  }, [answer]);
  return null;
}

/**
 * The marker production's root sets from its effect after hydration
 * (browser/rsc-router.tsx Rango), so a boundary that hydrates in a later pass
 * finds it set, as in production. Removed on unmount: a test unmounts its
 * root, production never does.
 */
function HydratedMarker(): null {
  useEffect(() => {
    document.documentElement.dataset.hydrated = "";
    return () => document.documentElement.removeAttribute("data-hydrated");
  }, []);
  return null;
}

/**
 * Runs `run` from an effect after the tree's. That is where production's late
 * handle channel writes a push that arrives after the root hydrated (the store
 * holds it while the hydration window is open, EventController.lockHydration),
 * and where the document has been revealed (browser/rsc-router.tsx
 * documentRevealed).
 */
function AfterTree({ run }: { run: () => void }): null {
  useEffect(run, [run]);
  return null;
}

function matchLeaf(
  pattern: string,
  pathname: string,
): Record<string, string> | null {
  const compiled = compilePattern(pattern);
  const match = compiled.regex.exec(pathname);
  if (!match) return null;
  // Reuse the production param builder so the harness matches the real matcher
  // exactly (named catch-all "" binding, decoding) instead of forking it.
  return buildParamsFromMatch(match, compiled.paramNames, compiled.catchAll);
}

function staticPrefix(pattern: string): string {
  const out: string[] = [];
  for (const part of pattern.split("/")) {
    if (part === "") continue;
    if (part.startsWith(":") || part === "*") break;
    out.push(part);
  }
  return "/" + out.join("/");
}

/**
 * The id of the segment `at` names among `segments` (a HandleSegment), the
 * leaf route when omitted.
 */
function segmentIdIn(segments: ResolvedSegment[], at?: HandleSegment): string {
  if (at === undefined) {
    const leafId =
      [...segments].reverse().find((s) => s.type === "route")?.id ??
      segments[segments.length - 1]?.id;
    if (leafId === undefined) throw new Error("renderRoute: no segments");
    return leafId;
  }
  const [index, slot] = typeof at === "number" ? [at, undefined] : at;
  const owner = segments.filter(
    (s) => s.type === "layout" || s.type === "route",
  )[index]?.id;
  if (owner === undefined) {
    throw new Error(`renderRoute: no route spec at index ${index}`);
  }
  return slot === undefined ? owner : `${owner}.${slot}`;
}

/** Writes each `[handle, values, segment?]` into `seed`. */
function seedHandles(
  seed: HandleDataSeed,
  handles: ReadonlyArray<HandleSeed> | undefined,
  segments: ResolvedSegment[],
): HandleDataSeed {
  for (const [handle, values, at] of handles ?? []) {
    const id = (handle as unknown as { $$id: string }).$$id;
    (seed[id] ??= {})[segmentIdIn(segments, at)] = values;
  }
  return seed;
}

function buildSegments(
  routes: RenderRouteSpec[],
  params: Record<string, string>,
  loaderData: Record<string, unknown>,
  mount?: string,
): ResolvedSegment[] {
  const segments: ResolvedSegment[] = [];
  const leafIndex = routes.length - 1;
  let idPath = "";

  const seededIds = Object.keys(loaderData);
  const explicitlyOwned = new Set<string>();
  for (const spec of routes) {
    for (const id of spec.loaderIds ?? []) explicitlyOwned.add(id);
  }

  routes.forEach((spec, i) => {
    const isLeaf = i === leafIndex;
    const tag = isLeaf ? `R${i}` : `L${i}`;
    idPath = idPath + tag;
    const segmentId = idPath;

    const Component = spec.Component;
    const node: ResolvedSegment = {
      id: segmentId,
      namespace: "",
      type: isLeaf ? "route" : "layout",
      index: i,
      component: <Component />,
      params,
      belongsToRoute: true,
    };
    if (mount) node.mountPath = mount;
    if (spec.transition) node.transition = spec.transition;
    if (isLeaf && spec.layout) {
      const Layout = spec.layout;
      node.layout = <Layout />;
    }
    segments.push(node);

    for (const [slot, def] of Object.entries(spec.slots ?? {}) as [
      `@${string}`,
      NonNullable<RenderRouteSpec["slots"]>[`@${string}`],
    ][]) {
      const intercept = "intercept" in def;
      const SlotComponent = intercept ? def.Component : def;
      segments.push({
        id: `${segmentId}.${slot}`,
        namespace: intercept ? `intercept:${spec.name ?? spec.path}` : "",
        type: "parallel",
        index: i,
        slot,
        component: <SlotComponent />,
        params,
      });
    }

    const ownedIds = spec.loaderIds
      ? spec.loaderIds.filter((id) => id in loaderData)
      : isLeaf
        ? seededIds.filter((id) => !explicitlyOwned.has(id))
        : [];

    ownedIds.forEach((loaderId, li) => {
      segments.push({
        id: `${segmentId}D${li}.${loaderId}`,
        namespace: "",
        type: "loader",
        index: li,
        component: null,
        loaderId,
        loaderData: loaderData[loaderId],
        params,
      });
    });
  });

  return segments;
}

export function renderRoute(
  routes: RenderRouteSpec[],
  options: RenderRouteOptions & { hydrate: true },
): Promise<RenderRouteHydrateResult>;
export function renderRoute(
  routes: RenderRouteSpec[],
  options?: RenderRouteOptions,
): Promise<RenderRouteResult>;
export async function renderRoute(
  routes: RenderRouteSpec[],
  options: RenderRouteOptions = {},
): Promise<RenderRouteResult> {
  if (routes.length === 0) {
    throw new Error("renderRoute: `routes` must contain at least one entry");
  }
  if ("initialUrl" in options) {
    throw new Error(
      "renderRoute: the `initialUrl` option was renamed to `request`. " +
        "Pass { request: <Request | url> } instead.",
    );
  }

  const { render, act } = await import("@testing-library/react");

  const leaf = routes[routes.length - 1];
  const requestUrl =
    options.request instanceof Request ? options.request.url : options.request;
  const initialUrl = requestUrl ?? staticPrefix(leaf.path) ?? "/";
  const url = new URL(initialUrl, TEST_ORIGIN);

  const seedLoaders = (
    base: Record<string, unknown>,
    loaders: RenderRouteOptions["loaders"],
  ): Record<string, unknown> => {
    const out = { ...base };
    for (const [loader, data] of loaders ?? []) {
      out[ensureSyntheticId(loader)] = data;
    }
    return out;
  };
  const loaderData = seedLoaders(options.loaderData ?? {}, options.loaders);
  // What the loader endpoint answers (LoaderEndpoint): the render seeds, then
  // what respondToLoads() gave each loader.
  const loadAnswers: Record<string, unknown> = { ...loaderData };
  // The handle values each loader's body pushes on a read (respondToLoads).
  const loadPushes: Record<string, Record<string, unknown[]>> = {};
  // The payload has rsc/loader-fetch.ts's shape; the value is taken when the
  // request is made, as a server reads its data then.
  const answerLoad = async (
    loaderId: string,
    hasParams: boolean,
  ): Promise<Response> => {
    type Answer = Parameters<typeof loaderAnswerResponse>[0];
    const failure = (name: string, message: string): Answer => ({
      loaderResult: null,
      loaderError: { name, message },
    });
    let payload: Answer;
    if (hasParams) {
      payload = failure(
        "Error",
        `renderRoute does not answer parameterized load() calls (loader "${loaderId}"). Call load() without params, or stub fetch.`,
      );
    } else if (!(loaderId in loadAnswers)) {
      payload = failure(
        "Error",
        `renderRoute: no value for loader "${loaderId}". Seed it with \`loaders\` or router.respondToLoads().`,
      );
    } else {
      try {
        const handles = loadPushes[loaderId] ?? {};
        payload = {
          loaderResult: await loadAnswers[loaderId],
          handles,
          pushedBy: Object.fromEntries(
            Object.entries(handles).map(([id, values]) => [
              id,
              values.map(() => null),
            ]),
          ),
        } as Answer;
      } catch (error) {
        payload = failure(
          error instanceof Error ? error.name : "Error",
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    return loaderAnswerResponse(payload);
  };

  if (typeof window !== "undefined") {
    // The tree has no app version (its bridge reports none), so a seed needs
    // none either. Reset what an initBrowserApp in the same file may have left.
    setLocationStateVersion(undefined);
    window.history.replaceState(locationStateSlots(options.locationState), "");
    // Hydrate mode is a document load of the seeded entry: run start-up's
    // steps (initBrowserApp), not a copy of them.
    if (options.hydrate) clearLocationStateOnDocumentLoad();
    if (options.documentLocationState) {
      applyDocumentLocationState(
        locationStateSlots(options.documentLocationState),
      );
    }
  }

  const resolve = (pathname: string): ResolvedMatch => {
    const matched = matchLeaf(leaf.path, pathname) ?? {};
    return {
      params: { ...matched, ...(options.params ?? {}) },
      pathname,
    };
  };
  // A rewritten request renders the target's route at the visitor's URL.
  const renderedPathname =
    options.rewrite === undefined
      ? url.pathname
      : new URL(options.rewrite, url).pathname;
  const initialMatch = resolve(renderedPathname);

  const historyKey = generateHistoryKey(url.href);
  const mount = normalizeBasename(options.mount);
  const basename = normalizeBasename(options.basename);
  // Fail loud on a request that cannot resolve the leaf route (a typo, or the
  // mount-prefixed-vs-relative confusion) instead of silently rendering empty
  // params (matchLeaf -> null -> {}). renderRoute paths are include-RELATIVE and
  // resolve() matches the request against the leaf as-is, so the request must be
  // the relative form — a mount does NOT rewrite it. Only checked when `request`
  // was passed explicitly (a defaulted request is staticPrefix of the leaf and
  // always matches). Skipped when explicit `params` are supplied: those are
  // merged over the URL-extracted params in resolve(), so the request is
  // intentionally not the param source and an empty matchLeaf is not the trap.
  // Gated on the test runner so it can never affect production.
  if (
    options.request !== undefined &&
    Object.keys(options.params ?? {}).length === 0 &&
    isUnderTestRunner() &&
    matchLeaf(leaf.path, renderedPathname) === null
  ) {
    throw new Error(
      `renderRoute: request "${renderedPathname}" does not match the leaf route ` +
        `"${leaf.path}"${mount ? ` (mount "${mount}")` : ""}. renderRoute paths ` +
        `are include-RELATIVE: pass a request that matches "${leaf.path}" ` +
        `(e.g. "${staticPrefix(leaf.path)}"). A mount does NOT auto-rewrite the ` +
        `request — pass the relative path, not the mount-prefixed one. If the ` +
        `request URL intentionally does not carry the params, pass them ` +
        `explicitly via the \`params\` option to bypass this check.`,
    );
  }
  const initialSegments = buildSegments(
    routes,
    initialMatch.params,
    loaderData,
    mount,
  );
  const store = createNavigationStore({
    initialLocation: { href: url.href },
    initialSegmentIds: initialSegments.map((s) => s.id),
    initialHistoryKey: historyKey,
    initialSegments,
    crossTabSync: false,
  });
  const handleSeed = seedHandles(
    cloneHandleSeed(options.handle),
    options.handles,
    initialSegments,
  );

  const eventController = createEventController({ initialLocation: url });
  eventController.setParams(initialMatch.params);
  // The seeded entry, as initBrowserApp commits the document's.
  eventController.commitLocationState(window.history.state);
  // Resolve-by-default: resolve any deferred (Promise) seeded handle values
  // before applying, so the seeded handles reach collect/useHandle resolved —
  // matching what the server/client do in a real app.
  const resolvedSeed = await resolveDeferredHandleValues(handleSeed);
  const initialSegmentIds = initialSegments.map((s) => s.id);
  eventController.setHandleData(resolvedSeed, initialSegmentIds);
  // As initBrowserApp: the document's entry keeps its handle data.
  store.updateCacheHandleData(historyKey, resolvedSeed);
  // As initBrowserApp before hydrateRoot: until the provider's barrier commit,
  // handle reads return this state and later writes wait.
  if (options.hydrate) eventController.lockHydration();
  let resolveDocumentRevealed: (() => void) | undefined;
  const documentRevealed = options.hydrate
    ? new Promise<void>((resolve) => {
        resolveDocumentRevealed = resolve;
      })
    : undefined;
  // A late update carries the full state: the seed with these handles' values
  // replaced, resolved as the browser resolves a late yield before applying.
  let applyDocumentLate: (() => void) | undefined;
  if (options.lateHandles) {
    const lateState = await resolveDeferredHandleValues(
      seedHandles(
        cloneHandleSeed(resolvedSeed),
        options.lateHandles,
        initialSegments,
      ),
    );
    // Flushed, not left to the notify timer: renderRoute's act() has
    // returned by then.
    applyDocumentLate = () => {
      // Production's late channel (browser/rsc-router.tsx).
      applyLateHandles(
        { store, eventController },
        lateState,
        initialSegmentIds,
        historyKey,
      );
      eventController.flushRouteState();
    };
  }

  type NavigateCall = Pick<RenderRouteOptions, "loaders" | "handles"> & {
    /** The loader data the response carries: a prefetch's (prefetch()). */
    seeds?: Record<string, unknown>;
    history?: Pick<NavigateOptionsInternal, "state" | "replace" | "transition">;
    /** A <Link> click: the clicked instance, as production's entry carries it. */
    linkId?: string;
    kind?: TransitionWhenKind;
    transition?: boolean;
    streamUntil?: Promise<unknown>;
    /** refresh(): a commit onto the entry on screen. */
    sameEntry?: boolean;
    /** The server intercepts it (TestRouterHandle.navigate). */
    intercept?: boolean;
  };

  // The page each history entry shows, by the entry's `idx` stamp (the
  // seeded entry has none: 0), so a back/forward can restore it. `state` is
  // the entry's history state as the router last wrote it: an entry the test
  // wrote over it (no `idx` reads as 0) is not that page. What a restore
  // renders, its segments and handle data, comes from the store's history
  // cache under the entry's URL key, as production restores it
  // (navigation-bridge.ts handlePopstate); `segments` stands in when the
  // cache no longer holds the key.
  interface EntryPage {
    url: URL;
    segments: ResolvedSegment[];
    params: Record<string, string>;
    state: unknown;
    /** The loader data the response that wrote the page carried. */
    seeds: Record<string, unknown>;
    /** The page an intercept on this entry is open over, or null. */
    interceptSource: string | null;
  }
  const entries = new Map<number, EntryPage>();
  const entryIndex = (): number => {
    const idx = (window.history.state as { idx?: unknown } | null)?.idx;
    return typeof idx === "number" ? idx : 0;
  };
  let entryOnScreen = entryIndex();
  entries.set(entryOnScreen, {
    url,
    segments: initialSegments,
    params: initialMatch.params,
    state: window.history.state,
    seeds: { ...loaderData },
    interceptSource: null,
  });
  // A write the router makes to the entry history is on (a flash read,
  // Def.write() or delete()) stays that entry's state, as production's
  // per-entry memory follows it (navigation-store.ts). A test's own
  // history.replaceState() does not.
  setCurrentHistoryStateListener(() => {
    store.rememberDisplayedEntry();
    const written = entries.get(entryIndex());
    if (written) written.state = window.history.state;
  });
  /**
   * An entry's history-cache key, an intercept's by its URL and its source
   * as production keys it (navigation-transaction.ts commit).
   */
  const pageKey = (pageUrl: URL, interceptSource: string | null): string =>
    generateHistoryKey(pageUrl.href, {
      intercept: interceptSource !== null,
      interceptSource: interceptSource ?? undefined,
    });
  /**
   * The history-cache reads production's stale-prefetch guards make
   * (navigation-bridge.ts scheduleStalePrefetchRevalidation), over this
   * harness's history: the key on screen is its location's, and the one
   * cached page is the entry on screen. Marking it stale writes nothing: a
   * stale entry's revalidation on Back is not modeled.
   */
  const historyView: Pick<
    NavigationStore,
    "getCachedSegments" | "getHistoryKey" | "updateCacheHandleData"
  > = {
    getHistoryKey: () =>
      pageKey(eventController.getLocation(), store.getInterceptSourceUrl()),
    getCachedSegments: (key) => {
      const page = entries.get(entryOnScreen);
      if (!page || pageKey(page.url, page.interceptSource) !== key) {
        return undefined;
      }
      return {
        segments: page.segments,
        stale: false,
        handleData: store.getCachedSegments(key)?.handleData,
      };
    },
    updateCacheHandleData: () => {},
  };
  /**
   * The page being left keeps its pushes for a back/forward onto it, written
   * to its history-cache entry as production's navigate does before it
   * leaves (navigation-bridge.ts).
   */
  const leaveEntry = (): void => {
    const key = store.getHistoryKey();
    if (!store.getCachedSegments(key)) return;
    store.updateCacheHandleData(
      key,
      liveHandleDataForCache(eventController, store, key),
    );
  };
  /**
   * A commit of `segments` at `pageUrl`: the store moves to its entry and
   * caches it with the handle data on screen, as production's commit does
   * (navigation-transaction.ts; a commit onto the page on screen, an action's
   * or a revalidation's, as its storeOnly re-cache) before the response's
   * handle stream writes the entry's own.
   */
  const cacheCommit = (
    pageUrl: URL,
    segments: ResolvedSegment[],
    samePage: boolean,
    interceptSource: string | null,
  ): void => {
    const key = pageKey(pageUrl, interceptSource);
    store.setHistoryKey(key);
    store.cacheSegmentsForHistory(
      key,
      segments,
      samePage
        ? liveHandleDataForCache(eventController, store, key)
        : eventController.getHandleState().data,
    );
  };
  /**
   * Keeps the history entry's segment for each loader whose data in `seeds`
   * is the object the page on screen was given, as production's reconcile
   * keeps a segment the server did not send (browser/segment-reconciler.ts).
   */
  const keepHeldLoaders = (
    segments: ResolvedSegment[],
    seeds: Record<string, unknown>,
  ): ResolvedSegment[] => {
    const shown = entries.get(entryOnScreen)?.seeds;
    const held = store.getCachedSegments(store.getHistoryKey())?.segments;
    if (!shown || !held) return segments;
    return segments.map((segment) => {
      const loaderId = segment.type === "loader" ? segment.loaderId : undefined;
      return loaderId !== undefined &&
        loaderId in shown &&
        shown[loaderId] === seeds[loaderId]
        ? (held.find((kept) => kept.id === segment.id) ?? segment)
        : segment;
    });
  };
  let popGeneration = 0;
  // The navigation's lifecycle, as navigation-transaction.ts drives it:
  // useNavigation() reads loading from the call, delivered before the commit
  // as a click's notification goes out while its response is in flight, and
  // idle with the location at the commit, which React may hold.
  const navigate = async (
    target: string,
    navOptions?: NavigateCall,
  ): Promise<void> => {
    // A click on a prefetched page commits the prefetch's data (prefetch());
    // refresh() and a navigation that seeds its own loaders fetch.
    // An intercept never adopts a prefetch (navigation-client.ts
    // canUsePrefetch).
    const prefetchedPage =
      navOptions?.kind === undefined &&
      navOptions?.loaders === undefined &&
      !navOptions?.intercept
        ? prefetchedPages.get(prefetchKeyOf(target))
        : undefined;
    if (prefetchedPage) {
      navOptions = { ...navOptions, seeds: prefetchedPage.loaderData };
      // A stale entry is served once (cache.ts consumePrefetch): the next
      // click on the link fetches fresh.
      if (isPrefetchStale(prefetchedPage)) {
        prefetchedPages.delete(prefetchKeyOf(target));
      }
    }
    const handle = eventController.startNavigation(
      new URL(target, TEST_ORIGIN).href,
      navOptions?.linkId === undefined
        ? undefined
        : { _linkId: navOptions.linkId },
    );
    // An action made the prefetch stale: once this navigation settled (its
    // commit and its stream), the page revalidates. Production's own guards
    // and plan decide it (navigation-bridge.ts
    // scheduleStalePrefetchRevalidation), over the history this harness
    // keeps (historyView).
    const entry = eventController.getUnsettledNavigation();
    if (prefetchedPage && isPrefetchStale(prefetchedPage) && entry) {
      scheduleStalePrefetchRevalidation(
        historyView,
        eventController,
        entry,
        generateHistoryKey(new URL(target, TEST_ORIGIN).href),
        ({ segmentIds }) => void revalidateStalePrefetch(target, segmentIds),
      );
    }
    // Runs in the caller's task, so a <Link> click's own act() takes it.
    // Awaited: React retries a held page with this update, and an unawaited
    // act() drops that suspended retry for good.
    await act(() => eventController.flushRouteState());
    try {
      const streamUntil = navOptions?.streamUntil;
      if (streamUntil) {
        // The response arrives a task after the request, ahead of the
        // commit (navigation-transaction.ts: the stream opens with it).
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
        if (handle.signal.aborted) return;
        const stream = handle.startStreaming();
        await act(() => eventController.flushRouteState());
        // A navigation that is left stops counting as streaming at the abort
        // (partial-update.ts endStream); the abort's notification goes out
        // with the newer navigation's.
        handle.signal.addEventListener("abort", () => stream.end(), {
          once: true,
        });
        const end = async (): Promise<void> => {
          await act(() => {
            stream.end();
            eventController.flushRouteState();
          });
        };
        void streamUntil.then(end, end);
      }
      await commitNavigation(handle, target, navOptions);
    } finally {
      // Back to idle when the commit never came (a render that threw).
      handle[Symbol.dispose]();
    }
  };
  const commitNavigation = async (
    handle: NavigationHandle,
    target: string,
    navOptions?: NavigateCall,
  ): Promise<void> => {
    // A useRouter().push/replace or <Link> navigation (`history`) writes its
    // entry the way production does (navigation-bridge.ts navigate ->
    // navigation-transaction.ts commit): the dev state check, typed entries
    // spread onto history.state, the idx stamp, and the entry state committed
    // on the event controller, which the provider takes with the payload.
    // The URL stays put: renderRoute tracks location on the event
    // controller, not window.location. router.navigate() without `state` or
    // `replace: true` leaves history alone; an intercept always writes its
    // entry.
    //
    // An intercept keeps the page on screen under the view, and its entry
    // records that page: the source of a view already open, else the page
    // on screen (partial-update.ts effectiveInterceptSource).
    const shown = entries.get(entryOnScreen);
    const interceptSource = navOptions?.intercept
      ? (store.getInterceptSourceUrl() ?? store.getSegmentState().currentUrl)
      : null;
    const history =
      navOptions?.history ?? (interceptSource === null ? undefined : {});
    const historyState = history
      ? buildHistoryState(
          history.state !== undefined
            ? resolveNavigationState(history.state)
            : undefined,
          interceptSource === null
            ? undefined
            : { intercept: true, sourceUrl: interceptSource },
        )
      : undefined;
    const nextUrl = new URL(target, TEST_ORIGIN);
    const match = resolve(nextUrl.pathname);
    let seeds: Record<string, unknown>;
    let segments: ResolvedSegment[];
    if (interceptSource !== null) {
      seeds = shown?.seeds ?? { ...loaderData };
      segments = shown?.segments ?? initialSegments;
    } else {
      seeds = seedLoaders(navOptions?.seeds ?? loaderData, navOptions?.loaders);
      const built = buildSegments(routes, match.params, seeds, mount);
      // refresh() re-runs every loader, as production's router.refresh() does.
      segments = navOptions?.sameEntry ? built : keepHeldLoaders(built, seeds);
    }
    const metadata = makeMetadata(nextUrl.pathname, segments, match.params);
    // The destination's handle pushes arrive on the response's handle
    // stream, as production's do, behind the page's commit.
    if (navOptions?.handles) {
      metadata.handles = handleStream(
        seedHandles({}, navOptions.handles, segments),
      );
    }
    // Production's browser-run transition({ when }) decision
    // (browser/partial-update.ts): the committed location is the source.
    const kind: TransitionWhenKind =
      navOptions?.kind ?? (history?.replace ? "replace" : "push");
    // `transition: false` gates off without calling a predicate
    // (navigation-bridge.ts navigate).
    const transitionOptOut =
      (navOptions?.transition ?? history?.transition) === false;
    const gatedOff =
      transitionOptOut ||
      decideTransitionGatedOff(segments, () => ({
        kind,
        from: {
          url: eventController.getLocation().href,
          params: eventController.getParams(),
          routeName: leaf.name,
          state: window.history.state,
        },
        to: {
          url: nextUrl,
          params: match.params,
          routeName: leaf.name,
          state: historyState ?? null,
        },
      }));
    const root = await renderSegments(segments, {
      outletPending: options.outletPending,
      transitionGatedOff: gatedOff,
    });
    // A newer navigate() started meanwhile: this one commits nothing, as
    // production's (browser/partial-update.ts) returns on its aborted signal.
    if (handle.signal.aborted) return;
    leaveEntry();
    store.setInterceptSourceUrl(interceptSource);
    handle.complete(nextUrl, interceptSource);
    eventController.setParams(match.params);
    store.setCurrentUrl(nextUrl.href);
    store.setSegmentIds(segments.map((s) => s.id));
    if (history) {
      pushHistoryWithIdx(
        historyState ?? null,
        window.location.href,
        history.replace ?? false,
      );
      eventController.commitLocationState(historyState);
    } else if (navOptions?.sameEntry) {
      // refresh() commits onto the entry on screen as production's does
      // (navigation-transaction.ts sameEntry): the entry keeps its location
      // state, readers keep what they show.
      pushHistoryWithIdx(
        keptEntryState(window.history.state),
        window.location.href,
        true,
      );
      eventController.commitLocationState(
        shownLocationState(eventController.getLocationState()),
      );
    }
    entryOnScreen = entryIndex();
    entries.set(entryOnScreen, {
      url: nextUrl,
      segments,
      params: match.params,
      state: window.history.state,
      seeds,
      interceptSource,
    });
    cacheCommit(
      nextUrl,
      segments,
      navOptions?.sameEntry === true,
      interceptSource,
    );
    const emit: UpdateSubscriber = (update) => store.emitUpdate(update);
    await act(async () => {
      // As production's emitters name their cause (suspense-audit.ts I6).
      auditTreeCause("navigation");
      // Production's transition() lane (browser/partial-update.ts). Its
      // same-structure / fully-prefetched / optimistic hold lanes are not
      // modeled: without transition() the commit stays urgent.
      if (shouldStartViewTransition(segments, gatedOff)) {
        commitInTransition(
          store.loaders,
          emit,
          segments,
          { root, metadata },
          kind,
          ["navigation"],
        );
      } else {
        emit({ root, metadata });
      }
    });
  };

  const refresh = (
    refreshOptions?: Pick<RenderRouteOptions, "loaders" | "handles">,
  ): Promise<void> => {
    const current = new URL(eventController.getLocation().href);
    return navigate(current.pathname + current.search, {
      kind: "revalidate",
      loaders: refreshOptions?.loaders,
      handles: refreshOptions?.handles,
      sameEntry: true,
    });
  };

  // prefetch(): the pages prefetched so far, by pathname and search, each with
  // the loader data its response carried and the stale epoch it began under.
  interface PrefetchedPage {
    loaderData: Record<string, unknown>;
    epoch: number;
  }
  const prefetchedPages = new Map<string, PrefetchedPage>();
  const prefetchKeyOf = (target: string): string => {
    const parsed = new URL(target, TEST_ORIGIN);
    return parsed.pathname + parsed.search;
  };
  const prefetch = (
    target: string,
    prefetchOptions?: Pick<RenderRouteOptions, "loaders">,
  ): void => {
    prefetchedPages.set(prefetchKeyOf(target), {
      loaderData: seedLoaders(loaderData, prefetchOptions?.loaders),
      epoch: currentPrefetchEpoch(),
    });
  };

  /**
   * Re-render the page at `url` with the loader data current now, decided by
   * transition({ when }) as `kind`. `commit()` hands it over as production's
   * action and stale-revalidation commits do (browser/partial-update.ts):
   * through commitInTransition unless gated off.
   */
  const renderPageAgain = async (
    url: URL,
    kind: "action" | "revalidate",
    renderOptions: { forceAwait?: boolean; isAction?: boolean },
    handles?: ReadonlyArray<HandleSeed>,
  ): Promise<{ commit(): Promise<void> }> => {
    const match = resolve(url.pathname);
    const seeds = { ...loaderData };
    const segments = keepHeldLoaders(
      buildSegments(routes, match.params, seeds, mount),
      seeds,
    );
    const metadata = makeMetadata(url.pathname, segments, match.params);
    if (handles)
      metadata.handles = handleStream(seedHandles({}, handles, segments));
    const gatedOff = decideTransitionGatedOff(segments, () => ({
      kind,
      from: {
        url: eventController.getLocation().href,
        params: eventController.getParams(),
        routeName: leaf.name,
        state: window.history.state,
      },
      to: {
        url,
        params: match.params,
        routeName: leaf.name,
        state: window.history.state,
      },
    }));
    const root = await renderSegments(segments, {
      ...renderOptions,
      outletPending: options.outletPending,
      transitionGatedOff: gatedOff,
    });
    return {
      commit: async () => {
        store.setSegmentIds(segments.map((s) => s.id));
        const shown = entries.get(entryOnScreen);
        if (shown) Object.assign(shown, { segments, seeds });
        cacheCommit(url, segments, true, store.getInterceptSourceUrl());
        const emit: UpdateSubscriber = (update) => store.emitUpdate(update);
        await act(async () => {
          auditTreeCause(kind === "action" ? "action" : "stale-revalidation");
          if (gatedOff) emit({ root, metadata });
          else {
            commitInTransition(
              store.loaders,
              emit,
              segments,
              { root, metadata },
              kind,
              shouldStartViewTransition(segments, gatedOff) ? ["action"] : [],
            );
          }
        });
      },
    };
  };

  /**
   * Back's stale-revalidation lane (navigation-bridge.ts revalidateInBackground),
   * after a click on a stale prefetch: a background navigation
   * (skipLoadingState) whose response arrives a task later, rendered with
   * the loader data current then, kind "revalidate". `segmentIds` are the
   * ids production's plan holds; the request is recorded (revalidations()).
   */
  const revalidations: Array<{ url: string; segmentIds: string[] }> = [];
  const revalidateStalePrefetch = async (
    target: string,
    segmentIds: string[],
  ): Promise<void> => {
    const nextUrl = new URL(target, TEST_ORIGIN);
    revalidations.push({
      url: nextUrl.pathname + nextUrl.search,
      segmentIds,
    });
    const handle = eventController.startNavigation(nextUrl.href, {
      skipLoadingState: true,
    });
    try {
      await act(() => eventController.flushRouteState());
      // Outside act(): a navigate() the test starts meanwhile runs its own.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (handle.signal.aborted) return;
      const page = await renderPageAgain(nextUrl, "revalidate", {
        forceAwait: true,
      });
      if (handle.signal.aborted) return;
      handle.complete(nextUrl, store.getInterceptSourceUrl());
      await page.commit();
    } finally {
      await act(() => {
        handle[Symbol.dispose]();
        eventController.flushRouteState();
      });
    }
  };

  // action(): the response of a server action, landing on the page on screen.
  const action = async (
    actionOptions?: Pick<RenderRouteOptions, "loaders" | "handles"> & {
      keepClientCache?: boolean;
    },
  ): Promise<void> => {
    if (store.getInterceptSourceUrl() !== null) {
      throw new Error(
        "renderRoute: action() from an open intercept is not modeled " +
          "(e2e territory): renderRoute keeps the page under the view only.",
      );
    }
    Object.assign(loaderData, seedLoaders({}, actionOptions?.loaders));
    const page = await renderPageAgain(
      new URL(eventController.getLocation().href),
      "action",
      { isAction: true },
      actionOptions?.handles,
    );
    // The action bridge's landing (server-action-bridge.ts finalizeAction).
    if (!actionOptions?.keepClientCache) store.markCacheAsStaleAndBroadcast();
    await page.commit();
  };

  // A back/forward onto the mounted entry or one a navigation wrote, whose
  // page is not the one on screen: its page is restored from the entry, as production's
  // history-cache restore does (navigation-bridge.ts handlePopstate). Not
  // modeled: a stale entry's revalidation and a restore that has to fetch.
  const restoreEntry = async (index: number, page: EntryPage) => {
    const generation = ++popGeneration;
    eventController.abortNavigation();
    const historyState = window.history.state;
    const historyKey = pageKey(page.url, page.interceptSource);
    const cached = store.getCachedSegments(historyKey);
    const segments = cached?.segments ?? page.segments;
    // transition({ when }) decides the restore (kind "pop") against the
    // entry being left.
    const gatedOff = decideTransitionGatedOff(segments, () => ({
      kind: "pop",
      from: {
        url: eventController.getLocation().href,
        params: eventController.getParams(),
        routeName: leaf.name,
        state: entries.get(entryOnScreen)?.state ?? null,
      },
      to: {
        url: page.url,
        params: page.params,
        routeName: leaf.name,
        state: historyState,
      },
    }));
    const root = await renderSegments(segments, {
      forceAwait: true,
      outletPending: options.outletPending,
      transitionGatedOff: gatedOff,
    });
    // A later back/forward owns the screen.
    if (generation !== popGeneration) return;
    leaveEntry();
    entryOnScreen = index;
    store.setHistoryKey(historyKey);
    store.setInterceptSourceUrl(page.interceptSource);
    store.setCurrentUrl(page.url.href);
    store.setSegmentIds(segments.map((s) => s.id));
    const update: NavigationUpdate = {
      root,
      metadata: {
        ...makeMetadata(page.url.pathname, segments, page.params),
        isPartial: true,
        cachedHandleData: store.getCachedSegments(historyKey)?.handleData,
      },
    };
    await act(async () => {
      // The restored entry's location and params, set where its tree is
      // handed over, so the hooks take them in that batch.
      eventController.setLocation(page.url, page.interceptSource);
      eventController.setParams(page.params);
      eventController.commitLocationState(historyState);
      auditTreeCause("popstate");
      if (!shouldStartViewTransition(segments, gatedOff)) {
        store.emitUpdate(update);
      } else {
        startTransition(() => {
          store.emitUpdate({ ...update, inTransition: true });
        });
      }
    });
  };

  let prefetchRoot: HTMLElement | undefined;
  const bridge: NavigationBridge = {
    navigate: (target, navigateOptions) =>
      navigate(target, {
        history: navigateOptions ?? {},
        linkId: navigateOptions?._linkId,
      }),
    refresh: () => refresh(),
    // Back/forward onto the entry history.state holds. Its page is restored
    // when the mount or a navigation wrote the entry, history still holds that
    // state and another page is on screen (restoreEntry). Otherwise the tree
    // keeps its location: a treeless commit of that entry, as production's
    // traversal that keeps every segment (navigation-transaction.ts commit).
    // Flushed, not left to the notify timer: the dispatching test's act()
    // has returned by then.
    handlePopstate: async () => {
      const index = entryIndex();
      const page = entries.get(index);
      if (
        page &&
        index !== entryOnScreen &&
        page.state === window.history.state
      ) {
        await restoreEntry(index, page);
        return;
      }
      eventController.commitLocationState(window.history.state, true);
      eventController.flushRouteState();
    },
    registerLinkInterception: () => {
      const onPopstate = (): void => void bridge.handlePopstate();
      window.addEventListener("popstate", onPopstate);
      return () => window.removeEventListener("popstate", onPopstate);
    },
    registerDelegatedPrefetch: () =>
      setupNavigationBridgeDelegatedPrefetch(
        store,
        eventController,
        () => undefined,
        {
          defaultPrefetch: options.defaultPrefetch,
          root: prefetchRoot,
          basename,
        },
      ),
    getVersion: () => undefined,
    updateVersion: () => {},
  };

  const initialMetadata = {
    ...makeMetadata(url.pathname, initialSegments, initialMatch.params),
    defaultPrefetch: options.defaultPrefetch,
  };
  // The suspense audit holds one document's tree and mounts: a root an earlier
  // renderRoute mounted is gone (a test unmounts its root, production never
  // does). A no-op unless this repo's tests run the audit.
  forgetSuspenseAudit();
  const initialTree = await renderSegments(initialSegments, {
    outletPending: options.outletPending,
  });

  // The marker sits after the provider so its effect runs after the tree's,
  // like the effect of production's root component.
  const ui = (
    <>
      <NavigationProvider
        store={store}
        eventController={eventController}
        initialPayload={{ root: initialTree, metadata: initialMetadata }}
        bridge={bridge}
        basename={basename}
        themeConfig={
          options.theme === undefined ? null : resolveThemeConfig(options.theme)
        }
        nonce={options.nonce}
        hydration={documentRevealed ? { settled: documentRevealed } : undefined}
      />
      <DelegatedPrefetchRegistration bridge={bridge} />
      <LinkInterceptionRegistration bridge={bridge} />
      <LoaderEndpoint answer={answerLoad} />
      {options.hydrate && <HydratedMarker />}
      {applyDocumentLate && <AfterTree run={applyDocumentLate} />}
      {resolveDocumentRevealed && <AfterTree run={resolveDocumentRevealed} />}
    </>
  );

  let serverHtml: string | undefined;
  let shellError: unknown;
  let shellFailed = false;
  const recoverableErrors: string[] = [];
  if (options.hydrate) {
    // RTL forwards onRecoverableError to hydrateRoot from 16.2.0. 16.0-16.1
    // are inside the peer range and drop it (their render() never names the
    // option), which would leave `recoverableErrors` empty on a real mismatch.
    if (!String(render).includes("onRecoverableError")) {
      throw new Error(
        "renderRoute: `hydrate` needs @testing-library/react >= 16.2.0. Older " +
          "versions do not pass onRecoverableError to hydrateRoot, so a " +
          "hydration mismatch would go unreported.",
      );
    }
    const { getConfig } = await import("@testing-library/react");
    const { renderToString } = await import("react-dom/server");
    // RTL wraps the hydrated element the same way.
    const serverUi = getConfig().reactStrictMode ? (
      <StrictMode>{ui}</StrictMode>
    ) : (
      ui
    );
    try {
      serverHtml = withoutBrowserGlobals(() => renderToString(serverUi));
    } catch (error) {
      if (isSynchronousSuspension(error)) throw error;
      shellFailed = true;
      shellError = error;
      serverHtml = "";
    }
  }

  // Wrap render in an awaited async act so a tree that suspends (async loaders,
  // loading states, deferred handle entries that arrive as a Promise) settles its
  // Suspense within act — otherwise React orphans the resolution ("a component
  // suspended inside an act scope, but the act call was not awaited") and the
  // resolved content never reaches the asserted DOM.
  let result!: Awaited<ReturnType<typeof render>>;
  const container = document.body.appendChild(document.createElement("div"));
  prefetchRoot = container;
  if (serverHtml !== undefined) container.innerHTML = serverHtml;
  await act(async () => {
    result = render(ui, {
      baseElement: document.body,
      container,
      ...(serverHtml !== undefined &&
        !shellFailed && {
          hydrate: true,
          onRecoverableError: (error: unknown) => {
            recoverableErrors.push(
              error instanceof Error ? error.message : String(error),
            );
          },
        }),
    });
  });

  const shownSegments = (): ResolvedSegment[] =>
    entries.get(entryOnScreen)?.segments ?? initialSegments;
  const router: TestRouterHandle = {
    navigate: (target, navOptions) => {
      if (navOptions?.intercept && navOptions.loaders) {
        return Promise.reject(
          new Error(
            "renderRoute: navigate(url, { intercept: true }) keeps the page " +
              "on screen under the view; the view's loaders are e2e territory.",
          ),
        );
      }
      return navigate(target, {
        loaders: navOptions?.loaders,
        handles: navOptions?.handles,
        transition: navOptions?.transition,
        streamUntil: navOptions?.streamUntil,
        intercept: navOptions?.intercept,
        history:
          navOptions?.state !== undefined || navOptions?.replace
            ? navOptions
            : undefined,
      });
    },
    refresh,
    prefetch,
    action,
    respondToLoads: (respondOptions) => {
      const answers = seedLoaders({}, respondOptions.loaders);
      Object.assign(loadAnswers, answers);
      for (const loaderId of Object.keys(answers)) {
        loadPushes[loaderId] = Object.fromEntries(
          (respondOptions.handles ?? []).map(([h, values]) => [
            (h as unknown as { $$id: string }).$$id,
            values,
          ]),
        );
      }
    },
    revalidations: () => [...revalidations],
    pushLateHandles: async (late, lateOptions) => {
      const segments = shownSegments();
      // The yield: the page's state with each seed's run replaced, its
      // pushedBy record kept aligned (handles/pushed-by.ts), as the server's
      // handle store tags every yield.
      const run =
        lateOptions?.pushedBy === undefined
          ? null
          : ensureSyntheticId(lateOptions.pushedBy);
      const next = cloneHandleSeed(eventController.getHandleState().data);
      for (const [handle, values, at] of late) {
        const id = (handle as unknown as { $$id: string }).$$id;
        const segmentId = segmentIdIn(segments, at);
        const byName = pushedByKey(id);
        const oldValues = next[id]?.[segmentId] ?? [];
        const oldBy = next[byName]?.[segmentId] ?? [];
        // A seed replaces its run's values in the segment: every value for
        // the handler's (untagged) run, as a seed always did; only the
        // loader's own for a tagged one.
        const kept = run === null ? [] : oldValues.map((_, i) => i);
        const keep = kept.filter((i) => (oldBy[i] ?? null) !== run);
        const by = [
          ...keep.map((i) => oldBy[i] ?? null),
          ...values.map(() => run),
        ];
        (next[id] ??= {})[segmentId] = [
          ...keep.map((i) => oldValues[i]),
          ...values,
        ];
        if (by.some((r) => r !== null)) (next[byName] ??= {})[segmentId] = by;
        else if (next[byName]) delete next[byName][segmentId];
      }
      await act(async () => {
        // Production's late channel (browser/rsc-router.tsx): merged with
        // the reads that landed on the page, then its entry written.
        applyLateHandles(
          { store, eventController },
          next,
          segments.map((s) => s.id),
          store.getHistoryKey(),
        );
        eventController.flushRouteState();
      });
    },
    beforeReload: ({ cause, url }) => {
      // Absolute and with no hash, as the server names it.
      const target = new URL(url ?? "", eventController.getLocation().href);
      target.hash = "";
      act(() => store.beforeReload(cause)(target.href));
    },
    handleData: (h) => {
      const merged =
        eventController.withClientHandles(
          eventController.getHandleState().data,
          h.$$id,
        )[h.$$id] ?? {};
      return Object.fromEntries(
        Object.entries(merged).filter(([, values]) => values.length > 0),
      );
    },
    segmentId: (at) => segmentIdIn(shownSegments(), at),
    pathname: () => new URL(eventController.getLocation().href).pathname,
    params: () => eventController.getParams(),
    store,
    eventController,
  };

  if (serverHtml === undefined) return Object.assign(result, { router });
  return Object.assign(result, {
    router,
    serverHtml,
    recoverableErrors,
    shellError,
  });
}

/**
 * renderToString's error for a root that suspended: Fizz waits for that
 * promise in production, so it is no shell error.
 */
function isSynchronousSuspension(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.startsWith(
      "A component suspended while responding to synchronous input",
    )
  );
}

/**
 * Runs the server pass without `window` and `document`, the two globals
 * SSR-aware code probes. A DOM test environment defines both, so with them in
 * place a `typeof window` branch takes its client side, renders the client
 * HTML, and the mismatch it causes in production hydrates clean. `fn` must be
 * synchronous (renderToString, not a streaming entry): nothing else may run
 * while they are gone.
 */
function withoutBrowserGlobals<T>(fn: () => T): T {
  const scope = globalThis as { window?: unknown; document?: unknown };
  const windowDescriptor = Object.getOwnPropertyDescriptor(scope, "window")!;
  const documentDescriptor = Object.getOwnPropertyDescriptor(
    scope,
    "document",
  )!;
  try {
    delete scope.window;
    delete scope.document;
    return fn();
  } finally {
    Object.defineProperty(scope, "window", windowDescriptor);
    Object.defineProperty(scope, "document", documentDescriptor);
  }
}

/** A response's handle stream that yields `pushed` once. */
async function* handleStream(
  pushed: HandleDataSeed,
): AsyncGenerator<HandleData> {
  yield pushed;
}

function makeMetadata(
  pathname: string,
  segments: ResolvedSegment[],
  params: Record<string, string>,
): RscMetadata {
  return {
    pathname,
    segments,
    params,
    matched: segments.map((s) => s.id),
    isPartial: false,
  };
}
