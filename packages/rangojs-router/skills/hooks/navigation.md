# Navigation Hooks

### useNavigation()

Track reactive navigation state (state-only, no actions):

```tsx
"use client";
import { useNavigation } from "@rangojs/router/client";

function NavIndicator() {
  const nav = useNavigation();

  // State properties
  nav.state; // 'idle' | 'loading' — loading during a navigation AND a server action
  nav.isNavigating; // boolean — a navigation is in flight (false during an action)
  nav.isStreaming; // boolean — RSC data is still streaming (navigation or action)
  nav.location; // The page on screen, until the next page shows
  nav.pendingUrl; // The page being fetched (or null)

  return nav.state === "loading" ? <Spinner /> : null;
}

// With selector for performance (re-renders only when selected value changes)
function IsLoading() {
  const isLoading = useNavigation((nav) => nav.state === "loading");
  return isLoading ? <Spinner /> : null;
}
```

#### Navigation versus server action

`state` is `"loading"` while a navigation is in flight and also while a server
action runs. That is deliberate: something on this screen is loading, so a
spinner or a progress bar has a signal for an action too. When a bar should
show for navigations only, read `isNavigating`: true from the start of a
navigation until its commit, false during an action (where `state` is still
`"loading"`). `isStreaming` covers the action's response as well as a
navigation's.

| Event           | `state`     | `isNavigating` | `isStreaming`                |
| --------------- | ----------- | -------------- | ---------------------------- |
| a navigation    | `"loading"` | `true`         | true until the stream ends   |
| a server action | `"loading"` | `false`        | true until the response ends |
| neither         | `"idle"`    | `false`        | `false`                      |

#### Pending UI, Back/Forward included

A link click, `router.push()` and a Back/Forward that has to fetch its entry
report a pending navigation the same way. While the page being left is still
on screen:

| What you want to show                          | Read                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| a request is out, nothing has arrived          | `pendingUrl` is the URL being fetched; `null` once the response arrives             |
| the new page is not on screen yet              | `state === "loading"`; `"idle"` commits together with the new page and its URL      |
| the page has not fully arrived yet             | `isStreaming`: true from the start of the request until the stream ends             |
| which page is on screen while the request runs | `location`, or `usePathname()` / `useSearchParams()` (see [`./urls.md`](./urls.md)) |

`pendingUrl` covers the network wait, and `useLinkStatus()` covers more: a
link's `pending` stays `true` after `pendingUrl` turns `null`, while the
response streams and React holds the page being left, until the destination
commits (see [useLinkStatus()](#uselinkstatus)). For a spinner on the clicked
link, read `useLinkStatus()`; `pendingUrl` names the URL only while the
request is out.

Once the response has arrived a loader
may still be streaming, and React keeps the page being left on screen where a
navigation holds its content (a same-route change, a `transition()` route,
with or without a view transition). `state` stays `"loading"` through that
part: `"idle"` commits with the destination's `useSearchParams()`,
`usePathname()` and `useParams()`, so a component that reads both does not
see the navigation finished on the URL it is leaving. That holds when a
server action settles, or a newer navigation ends with no page (an external
redirect, a reload), while React holds the page: `"idle"` waits for the page.
A newer navigation that fails shows the error screen, and `"idle"` arrives
with it. A newer click shows at once (`"loading"`, its `pendingUrl`), also
while an action is in flight. After a server action, `"idle"` arrives with
the action's revalidated content.
`isStreaming` can outlast that commit (a loader still streaming below a
boundary that already showed), so use it for a progress indicator that should
last until the new page is complete.

While React holds a page, every field follows one rule, whatever the reader
reads (a selector, the full state): work that starts shows at once
(`"loading"`, `isStreaming` and `isNavigating` turning `true`, a newer click's
`pendingUrl`), and what settles waits for the page (`"idle"`, `false`, a
`null` `pendingUrl`). So a progress bar that reads
`useNavigation((n) => n.isStreaming)` stays up until the held page shows, even
when the response stream ended earlier, and agrees with every other
`useNavigation()` reader on the screen. A page that ends the hold urgently (a
Back to a page without `transition()`, a link with `transition={false}`)
shows with its own values in every `useNavigation()` reader, and with its URL
in `usePathname()`, `useParams()`, `useSearchParams()` and `useSegments()`,
also when it is the URL React was holding.

The rule holds for readers mounted before the page was handed to React. A
reader that mounts while the page is held (a menu opened during the wait)
never saw the hand-over and reads the live values, the destination's `idle`
and location, until the page shows. This is by design (#1046): its first
render has no page of its own to wait for.

On Back/Forward the address bar changes at once, before any of this: during
the wait `window.location` is the entry being fetched, the same URL as
`pendingUrl`, and `location` is the page on screen. A Back/Forward served
from the client's history cache restores its page in one commit and reports
no pending state.

`location` moves in that commit too. A component that first mounts while
React holds the page being left (a dropdown opened on the old page, a lazy
component or a `<Suspense>` there that resolves during the hold) reads the
destination's `state`, `location` and URL hooks, because each hook seeds its
first value from the router's live state (issue #1046; by design). A menu
opened while a click's page is held therefore highlights the destination
link. Components already mounted keep the page on screen's values until the
destination commits.

A second click while React holds the first click's page works the same way:
`"loading"` and the second click's `pendingUrl` show at once, and `location`
stays the page on screen. It moves to the first click's page only if that
page shows before the second one arrives; if the second page replaces it
first, the first page never shows and its URL is never `location`.

**One exception: inside an optimistic `clientUrls()` frame.** When a
cross-route navigation shows the destination's `loading()` frame at the click,
`usePathname()`, `useSearchParams()` and `useParams()` report the frame's
destination (see [`./urls.md`](./urls.md)), but `useNavigation()` reports the
real navigation: `state` is `"loading"` and `location` is the committed URL,
the page that is still the router's. So `location` is "which page is
committed", not always "which page the eye sees", and a status reader should
sit in chrome that survives the swap (see `/client-urls`).

### useRouter()

Access stable router actions. The returned object never changes identity, so
components using it do not re-render on navigation. Call its methods from
event handlers or effects:

```tsx
"use client";
import { useRouter } from "@rangojs/router/client";

function NavigationControls() {
  const router = useRouter();

  return (
    <>
      <button onClick={() => router.push("/products")}>Products</button>
      <button onClick={() => router.replace("/login", { scroll: false })}>
        Log in
      </button>
      <button onClick={() => router.refresh()}>Reload data</button>
      <button onMouseEnter={() => router.prefetch("/dashboard")}>
        Dashboard
      </button>
      <button onClick={() => router.back()}>Back</button>
      <button onClick={() => router.forward()}>Forward</button>
    </>
  );
}
```

| Method                   | Behaviour                                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `push(url, options?)`    | Navigate and add a history entry. Returns a promise.                                                                          |
| `replace(url, options?)` | Navigate and replace the current history entry. Returns a promise.                                                            |
| `refresh()`              | Re-fetch the current route's server data, keeping client state. Returns a promise.                                            |
| `prefetch(url, opts?)`   | Prefetch a target. `{ key: ":source" }` scopes the entry to the source page (parity with `<Link prefetchKey>`, see `/links`). |
| `back()`                 | `history.back()`; on the first entry of the session it replaces to the app root instead of leaving the app.                   |
| `forward()`              | `history.forward()`.                                                                                                          |

`push` / `replace` options: `scroll` (`false` keeps the current scroll
position), `revalidate` (default `true`, see below), `transition` (`false`
skips the route's `transition()` for this navigation, see below), and `state`
(location state: `[MyState(value)]` for typed entries, or plain
structured-clone-safe data; see [`./state.md`](./state.md)).

A forward navigation (Link, push, replace, setSearchParams) whose server answer
redraws nothing (every segment held) does not scroll, whatever `scroll` says.
Back/Forward still restores its scroll.

Target resolution: a path starting with `/` is app-absolute and gets the
router `basename` prefixed. A relative path (`"cart"`, `"./cart"`) resolves
against the current `include()` mount, so `router.push("cart")` inside
`include("/shop", ...)` navigates to `/shop/cart`. A parameterized mount is
filled from the current route params: inside `include("/:accountId", ...)` at
`/acme/board`, `router.push("cart")` navigates to `/acme/cart`; a missing
mount param rejects the returned promise.

#### Skipping revalidation

Pass `revalidate: false` to skip the RSC server fetch for same-pathname navigations (search param or hash changes). The URL updates and all hooks re-render, but server components stay as-is.

```tsx
// Update search params without server round-trip
router.push("/products?color=blue", { revalidate: false });
router.replace("/products?page=3", { revalidate: false });
```

A `router.refresh()` still loading when such a step is taken (or the refresh another tab's action starts) lands on that step: its answer for the earlier URL is dropped and it runs again for the URL then on screen, so the address bar and the URL hooks stay on the step, and `useNavigation()` stays `"loading"` until the refreshed page commits.

If the pathname changes, `revalidate: false` is silently ignored and a full navigation occurs. This also works on `<Link>`:

```tsx
<Link to="/products?color=blue" revalidate={false}>
  Blue
</Link>
```

Plain `<a>` tags can opt in via `data-revalidate="false"`.

#### Skipping the transition

Pass `transition: false` to present one navigation without the route's
`transition()`: the commit is urgent (the `loading()` skeleton streams) and no
view transition runs, the same result as a `transition({ when })` predicate
returning `false`. No predicate is called. Back/forward, actions and
revalidation are unaffected.

```tsx
router.push("/photos/2", { transition: false });

<Link to="/photos/2" transition={false}>
  Next
</Link>;
```

Plain `<a>` tags can opt in via `data-transition="false"`. See
`/view-transitions` → "Conditional transitions".

### useSegments()

Access current URL path and matched route segments:

```tsx
"use client";
import { useSegments } from "@rangojs/router/client";

function Breadcrumbs() {
  const { path, segmentIds, location } = useSegments();

  // path: ["shop", "products", "123"] (split on "/", no leading slash on any element)
  // segmentIds: ["L0", "L0L1", "L0L1R0"] (layouts and routes only; opaque internal short-codes, not route names)
  // location: URL object

  return <nav>{path.join(" > ")}</nav>;
}

// With selector
const isShopRoute = useSegments((s) => s.path[0] === "shop");
```

The selector is applied when the router store changes (a navigation or new
handle data), as with `useNavigation` and `useAction`. A new selector function
on a re-render takes effect at the next change. To derive from a prop, select
the state and derive in render:

```tsx
const segments = useSegments();
const part = segments.path[depth];
```

While React holds the page being left, `useSegments()` keeps that page's
values. The new page's `path` and `location` commit with it, so its effects
read them; `segmentIds` come with the page's handle data and can land right
after its commit, as handle values do (see
[handle-and-actions](./handle-and-actions.md#when-handle-values-change-by-design)).

### useLinkStatus()

Track pending state inside a Link component. `pending` is `true` while this
link's navigation is in flight, until the page it brings commits:

```tsx
"use client";
import { Link, useLinkStatus } from "@rangojs/router/client";

function LoadingIndicator() {
  const { pending } = useLinkStatus();
  return pending ? <Spinner /> : null;
}

// Must be inside Link
<Link to="/dashboard">
  Dashboard
  <LoadingIndicator />
</Link>;
```

A click marks the link that was clicked: with two links to the same `to` on
the page, only the clicked one reads `pending`, and a click on the other moves
it there. A navigation no link started (Back/Forward, `router.push()` or
`replace()`, a form post, an action's redirect) marks every link to its URL.
The mark belongs to the `<Link>` instance: a link that remounts while its
navigation is in flight (a new `key`, a parent of another type) is a new link
and reads `false`, so keep it mounted where a spinner should stay.

The spinner ends in the commit that shows the destination: its `loading()`
skeleton without `transition()`, or the page itself under `transition()`,
where React holds the page being left until the new one is ready. Through a
server redirect, the clicked link stays pending until the target page
commits. A newer navigation and an abort end it at once, outside the narrow
case below. A failure ends it with the error: a route's `errorBoundary()` commits like a page, and a
failure the router shows at its root (a network error, a response it cannot
read) replaces the page, links included.

`pending` follows the same rule as `useNavigation()`: a change commits in the
lane of the notification that carries it. The click's notification goes out
a task after the click and commits urgently, so the spinner shows at once,
and an abort or a newer click ends it the same way. The hook starts no
transition of its own, so it never takes the page's transition types. A
fully prefetched click whose page commits before that task shows no pending
state: its page is already there.

One narrow case is a known trade: when another flow's commit (a server
action's) is handed to React in the same task as the click, before the
click's notification goes out, the notification commits with that commit.
If React holds it, the spinner, and `useNavigation()`'s `loading`, show when
it lands; a newer click or an abort delivered that way ends an earlier
spinner when it lands too.

The two hooks answer different questions. `pending` is this link's
navigation; `useNavigation()` is the router's, and its `"idle"` waits for any
page or tree React holds. So a link whose navigation is aborted while React
holds another flow's commit reads `pending: false` while `state` stays
`"loading"` until that commit lands: the frame any link that is not the
destination reads during a navigation.

`pending` lasts longer than `useNavigation().pendingUrl`, which turns `null`
when the response arrives. While the response streams, a link reads `pending`
and `pendingUrl` is `null`.

### useBeforeReload()

Run a callback right before the router reloads the document because the page is
older than the server: a deploy happened while the tab was open. Use it to keep
typed text, and to say after the reload what was not saved.

```tsx
"use client";
import { useBeforeReload } from "@rangojs/router/client";

useBeforeReload(({ url, cause }) => {
  sessionStorage.setItem(
    "draft:new-post",
    JSON.stringify({ title, notSaved: cause === "action" }),
  );
});
```

| Field   | Value          | Meaning                                                                                        |
| ------- | -------------- | ---------------------------------------------------------------------------------------------- |
| `url`   | `string`       | The absolute address about to load: the page's own, or a navigation's target                   |
| `cause` | `"action"`     | The page's last server action met the newer server. It did not run                             |
| `cause` | `"navigation"` | A navigation, a `router.refresh()` or a background revalidation met it, and no action was lost |

- It only tells. The callback cannot stop, delay or redirect the reload, and a
  returned promise is not awaited: write to `sessionStorage`, or send with
  `navigator.sendBeacon()`.
- The latest rendered callback runs, so it reads current state.
- A callback that throws is logged. The other callbacks and the reload go on.
- It runs once for a reload: when several requests were out, the first answer
  runs it and the others are silent. It runs again when a lost action's answer
  comes after a navigation's, and when the page stayed after all (the user
  cancelled your `beforeunload` prompt, or the address was a download) and
  another request meets the newer server. So overwrite the record instead of
  adding to it.
- A navigation never hides a lost action: until the page sends another action,
  later calls say `"action"` too.
- It is the same in development and production. With no JavaScript there is
  nothing to run: a form post is a document request already.

It does not run for any other way off the page: a reload or a link the user
follows, `location.reload()`, a link to a response route or another app, or a
page handler that answers with a raw `Response`. After an action, that last one
means the action did run, so "not saved" would be wrong. Listen to
`pagehide` to hear of those too. It also fires on this reload, right after the
callback, so do not let it overwrite the callback's record.

See `/server-actions` → "The page is older than the server" for a form that
puts the text back.
