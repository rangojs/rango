# Changelog

## 0.40.0 (2026-12-31)

### Added: `useBeforeReload()` tells the app before a deploy reloads the page ([#1484](https://github.com/rangojs/rango/pull/1484))

**Before.** When a tab opened before a deploy sent a server action or a
navigation, the router reloaded the document at once. Typed text was gone, and
the app could neither keep it nor say that the save never ran.

**Now.** A client component can keep what it needs right before the page goes:

```tsx
"use client";
import { useBeforeReload } from "@rangojs/router/client";

useBeforeReload(({ cause }) => {
  sessionStorage.setItem(
    "draft:new-post",
    JSON.stringify({ title, notSaved: cause === "action" }),
  );
});
```

- `cause: "action"` means the page's last action did not run. `"navigation"` is
  a navigation, a refresh or a revalidation, with no action lost.
- `url` is the address about to load.
- The callback runs synchronously right before the reload, and cannot stop it.
  It can run more than once if the page stays, so overwrite the record.
- It runs only for a page older than the server, not for other ways off the
  page. The server marks that reload with a new response header,
  `X-RSC-Version-Mismatch: 1`; `X-RSC-Reload` is unchanged.

In tests, `router.beforeReload({ cause: "action" })` on a `renderRoute()` result
runs the callbacks.

## 0.39.0 (2026-12-25)

### Added: support for `@cloudflare/vite-plugin` 2 and `cloudflare.config.ts` ([#1479](https://github.com/rangojs/rango/pull/1479))

**Before.** The router accepted only version 1 of the plugin. Version 2 builds
to `.cloudflare/output` instead of `dist/`, and the router still looked for the
built Worker in `dist/rsc`. The build succeeded, but left every `Prerender` and
`Static` page out of the Worker, so they rendered live on each request, and
logged "Failed to evict handler code".

**Now.** The router accepts `^1.42.1 || ^2.0.0` and writes prerendered, static
and shell pages into whichever folder the plugin builds to. Apps on version 1
keep working with no change.

`buildEnv: "auto"` reads a Wrangler file, which version 2 no longer uses:

| In the Vite root                           | `buildEnv: "auto"`                                         |
| ------------------------------------------ | ---------------------------------------------------------- |
| A Wrangler file only                       | Works as before, local data in `.wrangler/state`           |
| `cloudflare.config.ts` and a Wrangler file | Reads the Wrangler file, local data in `.cloudflare/state` |
| `cloudflare.config.ts` only                | Stops the build with an error (before: an empty `ctx.env`) |

With no config file at all, `buildEnv: "auto"` still gives an empty `ctx.env`,
and the build now warns about it.

To move an app, replace `wrangler.json` with a `cloudflare.config.ts`, drop
`configPath` from `cloudflare()`, and deploy with `cf deploy`. The `/cloudflare`
skill has the full setup.

## 0.38.4 (2026-12-21)

### Fixed: an action lost on the network keeps the page when your code catches the error ([#1476](https://github.com/rangojs/rango/pull/1476))

**Before.** When a server action's request or its answer was lost on the
network, the router replaced the whole page with its Connection Error screen,
even when the component caught the error. Typed text and an open intercept
were gone, and the screen could also cover a page the user had moved to since.

**Now.** The call rejects with the error (`error.name` is `"NetworkError"`)
and the page stays for your `catch` to show a message:

```tsx
try {
  await saveComment(text);
} catch {
  setError("Could not confirm the comment was saved. Check your connection.");
}
```

A `<form action>`, `useActionState` or `useTransition` action shows the
nearest `<ErrorBoundary>`. The Connection Error screen still shows when nobody
handles the error, unless the user has moved to another URL since. Code that
reads the error only from `useAction()` still gets that screen: add a `catch`
to the call. A form in a layout that stays on screen across pages needs an
`<ErrorBoundary>` of its own: with none, its error takes the whole page.

### Fixed: an action's update shows when the action it overlapped with fails ([#1476](https://github.com/rangojs/rango/pull/1476))

**Before.** Two actions overlapped on one page. The first saved and left its
redraw to the second. When the second was lost on the network, or its answer
could not be read, the page kept showing the data from before the first.

**Now.** The page is refetched once in the background and shows the first
action's update. If the connection is still down, that refetch fails too, and
the update shows when the page next loads its data.

### Fixed: an answer cut mid-way shows Connection Error in Chrome

**Before.** When the connection dropped while the server was still sending its
answer, Chrome's error was not recognised as a network failure. A navigation
showed the "Internal Server Error" screen, and a server action rejected with
the browser's `TypeError: network error`. Safari's error was recognised.

**Now.** Both are a lost connection: the navigation shows the Connection Error
screen, and the action rejects with an error whose `name` is `"NetworkError"`.

## 0.38.3 (2026-12-10)

### Fixed: an action no longer rejects when a navigation interrupts the page refresh that follows it ([#1474](https://github.com/rangojs/rango/pull/1474))

**Before.** When two server actions on one page overlapped, the router
refreshed the page once both answered. If the user clicked a link while that
refresh was rendering, the action call rejected with `AbortError: Navigation
aborted`, although the action had succeeded on the server. Under
`useActionState` or a form action, the route's error boundary showed.

**Now.** The action resolves with its value and the navigation goes ahead. A
refresh that fails for a real reason still rejects the action as before.

## 0.38.2 (2026-12-06)

### Fixed: an action's update reaches the page when an action sent before a navigation lands after it ([#1467](https://github.com/rangojs/rango/pull/1467))

**Before.** Two server actions overlapped across a navigation: action A was
sent from one page, a navigation committed (a link, a replace, a move inside an
intercept), and action B was sent from the new page. When B answered first, it
left its redraw to A, because A was still in flight. A then landed on a page
the user had left, drew nothing and, when it called `keepClientCache()`, owed
no refetch. B's write succeeded on the server, but the page kept its old data
until something else redrew it. The same landing also cleared the pending
consolidation of two actions sent from the new page, so the last of them drew
only its own answer.

**Now.** Overlapping actions are tracked per page they were sent from. An
action sent from a page the user left no longer holds back or clears the redraw
of actions sent from the page on screen: B draws its own answer when it lands,
and actions of the same page still consolidate as before.

### Fixed: Back after an instant-frame click lands where the page was left ([#1469](https://github.com/rangojs/rango/pull/1469))

**Before.** A click to a `clientUrls()` route whose destination shows at once
(its `loading()`, or an inline `<Suspense>`) replaced the page before the
server answered. The browser then shortened the scroll to fit the frame, and
the router saved the page's position only at the commit, after that. Back
from the destination landed near the top: scrolled to 4302 on a long list,
the position saved and restored was 799. A fully prefetched click, which
commits with the frame, was not affected.

**Now.** The position of the page being left is read the instant before the
frame replaces it, and every save of that page (the commit, Back pressed while
the frame shows, leaving the document) uses it until history moves. A frame
given up with no commit (a click to a server route while it shows,
`refresh()`, a redirect out of the group) puts the page back where it was.

- With no frame on screen nothing changes: a navigation that keeps the page
  until its commit (no boundary, a same-route link, an intercept) saves where
  the user scrolled while waiting, as before.
- Only with `<Html.ScrollRestoration>` mounted; without it the browser keeps
  scroll, as before.

### Fixed: an action's write shows in an open intercept the user moved within while it ran ([#1471](https://github.com/rangojs/rango/pull/1471))

**Before.** A server action was sent from an open `intercept()` (a review
sheet over a chat, say), and while it ran the user moved to another page of
the same intercept: a shallow `navigate(..., { revalidate: false })`, a link,
or Back and Forward between its entries. The same held when the intercept
opened while the action ran. The action landed on a page the user had left,
so it drew nothing, and the refetch it owed that page was dropped because an
intercept was on screen. The intercept kept showing data from before the write
until something else redrew it. Outside an intercept, the same order refetched
the page.

**Now.** The action refetches the intercept on screen once it lands, from the
page the intercept was opened over. The intercept and the layouts around it
re-run every loader and show the write; the page underneath stays as it was,
the same nodes, until the intercept closes, and Back revalidates it.
`useNavigation()` stays `idle`, and `useInterceptSource()` keeps reporting the
same source. Two cases still refetch nothing: an intercept that shows an
action's `errorBoundary()`, which stays on screen, and an intercept whose
`when` no longer selects it, which is never replaced by the full page while
the user is on it.

### Fixed: the URL hooks no longer snap back to an earlier step when the user moves while an action's update is still loading ([#1472](https://github.com/rangojs/rango/pull/1472))

**Before.** After a server action that landed on a page the user had left, the
router refetched the page on screen in the background. If the user then moved
without a request while that refetch was loading, a
`navigate("?step=2", { revalidate: false })` from a wizard or a filter, its
answer landed on the entry the user had left. `usePathname()` and
`useSearchParams()` went back to the earlier step while the address bar showed
the new one, and stayed there until the next navigation. Back's revalidation of
a stale page did the same to the hooks. Inside an open `intercept()` the same
order put an earlier step back in the intercept.

**Now.** A background refetch draws only onto the history entry it started
on. When the user moved, it draws nothing and runs again for the page then on
screen, so the hooks keep matching the address bar and the action's write
still shows there. Back's revalidation is dropped instead, and the page it was
for revalidates the next time Back or Forward shows it.

### Fixed: a refresh no longer undoes a step the user took while it was loading ([#1473](https://github.com/rangojs/rango/pull/1473))

**Before.** While a `router.refresh()` was loading, or the refresh another
tab's action starts, a step that sends no request on the same page, such as
`navigate("?step=2", { revalidate: false })` from a wizard, aborted nothing.
The refresh's answer then replaced the new history entry's URL with the one
the refresh started on: the address bar, `usePathname()` and
`useSearchParams()` all went back to the earlier step, and the user's step was
lost.

**Now.** A refresh commits only onto the history entry it started on. When the
user moved, its answer commits nothing and the refresh runs again for the URL
then on screen, so the step stays and the page still gets fresh data.
`useNavigation()` stays `"loading"` until that second answer commits.

## 0.38.1 (2026-12-02)

### Fixed: a link inside an open intercept that changes only the search stays in the intercept ([#1463](https://github.com/rangojs/rango/pull/1463))

**Before.** A link from inside an open `intercept()` to the intercept's own
path left the intercept for the full page whatever its search said. A filter
form or a `?comment=` link in a drawer over a chat
(`/review/21` to `/review/21?comment=7`) closed the drawer and drew the
review's full page in place of the chat.

**Now.** Only a link to the intercept's own URL, its path and its search,
leaves it ("View full details"). A link that changes only the search is
another URL of the intercepted route: the server resolves it from the page
under the intercept, as it does a link to another item, so it opens in the
intercept again over the same page, with the new search.

- From `/item/2?tab=notes`, a link to `/item/2?tab=notes` opens the full page
  and a link to `/item/2` stays in the intercept. A "View full details" link
  on an intercept whose URL carries a search must carry that search too.

### Fixed: an intercept whose `when` reads only `from` no longer blocks the instant frame on pages it rejects ([#1464](https://github.com/rangojs/rango/pull/1464))

**Before.** A click to a `clientUrls()` route draws the destination at once
unless an intercept may take it from the page on screen. Every intercept on
the page's layout counted, whatever its `when` said, so an intercept that
opens only from one page turned the instant frame off for its target on every
page under that layout. Links from the other pages waited for the server.

**Now.** An intercept whose `when` reads only `from` is decided per page. The
pages it rejects keep the instant frame; the page it accepts still opens the
intercept. A `when` that reads `to`, `request`, `env` or `segments` stays as
before on every page.

```tsx
// urls.tsx: a sheet over the chat page only.
layout(AppLayout, () => [
  include("/app", appClientUrls, { name: "app" }),
  intercept("@quick", ".app.review", ReviewSheet, {
    when: ({ from }) => from.routeName === "app.chat",
  }),
]);
// A link to /app/review/1 from /app/settings now draws the review page's
// loading() at the click; from /app/chat it opens the sheet.
```

The page render calls such a `when` once with only `from` set, to decide; a
selector that reads anything else there, or throws, keeps the old behaviour
and is not logged.

## 0.38.0 (2026-12-02)

### Added: `useInterceptSource()`, the address of the page under an open intercept ([#1460](https://github.com/rangojs/rango/pull/1460))

**Before.** When an `intercept()` opened a modal or a drawer over a page, the
address bar, `usePathname()` and `useNavigation().location` moved to the
intercept's URL while the page stayed on screen under it. No public API gave
that page's own address, so a page that reads loaders or reacts to the
address could not tell "a modal is open over me" from "I was left", and apps
read the router's private `history.state` fields to find out.

**Now.** `useInterceptSource()` from `@rangojs/router/client` returns the
path, search and hash of the page under the open intercept, or `null` when
none is open:

```tsx
"use client";
import { useInterceptSource, usePathname } from "@rangojs/router/client";

// On the /chat/:id page, with a settings drawer intercepted over it.
function LiveUpdates({ chatPath }: { chatPath: string }) {
  const pathname = usePathname(); // "/settings" while the drawer is open
  const source = useInterceptSource(); // "/chat/42" while it is open, else null
  useSubscription(chatPath, pathname === chatPath || source === chatPath);
  return null;
}
```

- A link from inside the intercept to another intercepted URL keeps the same
  page; Back and Forward onto an intercept's entry give that entry's page;
  Back out of it, a link to a page no intercept takes, a reload,
  `router.refresh()` or a direct visit at the intercept's URL read `null`.
- A Back/Forward onto an intercept's entry that the server answers with the
  URL's full page (its `when` no longer selects the intercept) now commits
  that page as a full page: the hook reads `null`, and the entry is a full
  page from then on, so a later Back/Forward onto it restores that page from
  the history cache instead of fetching it, or reloading the document from
  another page.
- A navigation, Back/Forward, refresh or `prefetch: false` fill that fails,
  or an action whose request fails on the network, reads `null`: its error
  boundary replaces the whole page, the page under an intercept included.
- It changes with `usePathname()`, in the commit that brings the page it
  describes: a held navigation keeps the page on screen's value, and the
  commit that moves the address to the intercept's URL carries it, before the
  intercept's own segment has streamed or drawn.
- It returns a string, so a reader renders only when the address under the
  intercept changes: other navigations, loader data and handle values do not
  render it.
- `renderRoute`'s `router.navigate(url, { intercept: true })` models an
  intercepted navigation in a unit test: the page on screen stays under the
  view, and the hook reads it there and after a back/forward onto the entry.

Without it nothing changes: an app that never reads the hook behaves as before.

## 0.37.1 (2026-11-28)

### Fixed: a loader refresh that lands while a server action's update is on its way stays on the page ([#1458](https://github.com/rangojs/rango/pull/1458))

**Before.** Since 0.37.0 a refresh (`load()` / `refetch()`, a
`useRefreshLoaders()` refresh) is kept in the page's history entry. An update
that keeps the loader, such as a server action on a route whose loader is
bound with `revalidate(false)`, builds its page from that entry. Once one
refresh had landed, the next such update reset the loader's readers when it
committed. A newer refresh that had landed in the meantime flipped back to
the older one, under the newer title. A refresh still in flight was dropped:
`isLoading` fell to `false` and its reply never showed. Back onto the page
then showed the newer data, which the screen never had.

**Now.** The update leaves the readers alone: the newest refresh stays on
screen with its title, and one in flight keeps `isLoading` until it lands.

```tsx
"use client";
function Chat() {
  const { data, load } = useLoader(ChatLoader);
  useEffect(() => {
    const id = setInterval(() => void load(), 5000);
    return () => clearInterval(id);
  }, [load]);
  return (
    <form action={markRead}>
      <h1>{data.name}</h1>
      <button>Mark read</button>
    </form>
  );
}
// urls: loader(ChatLoader, () => [revalidate(false)])
// A poll replies while markRead's update is on its way: its data stays.
```

- It holds for `useLoader`, a `key` reader and a `refreshGroup` reader, for
  several refreshes in that window, and on a page reached by a navigation
  that kept a layout's loader.
- Each reader keeps the refresh it asked for: a plain reader and a `key`
  reader of one loader that each refreshed no longer both switch to the
  newest one.
- A reader of the loader that mounts with the update shows the newest
  refresh too.
- A refresh that failed keeps its `error` across the update, until the next
  refresh. Before, the update cleared it.
- A refresh in flight across the update that then fails reports its failure
  as any refresh does (`error`, or the error boundary with `throwOnError`).
  Before, the update dropped it silently.
- Only what belongs to the page stays: on a page reached by a navigation
  that kept the loader, the update never shows the previous page's refresh,
  nor the reply to a refresh sent from it.
- An action or a navigation that re-runs the loader replaces a refresh with
  the server's data, as before. A navigation to another page, Back and
  Forward included, that hands the readers other data still resets them to
  it, as before, even when it kept the loader. A navigation to the URL on
  screen counts as an update of the page: its refresh stays.
- A loader whose result is a string, a number, a boolean or `null` still
  resets, as before.

Nothing changes in your code.

Testing: `renderRoute`'s `action()` and `navigate()` keep a loader when the
data they carry for it is the object the page on screen was given (the
render's data when the call names none): its segment comes from the page's
history entry, as production keeps a loader the server did not send, so a
`load()` that landed before stays the page's data. Pass a new object to
re-run the loader. `refresh()` re-runs every loader, as production's
`router.refresh()` does.

## 0.37.0 (2026-11-19)

### Added: client components push handle values with `usePushHandle()` ([#1447](https://github.com/rangojs/rango/pull/1447))

**Before.** Only the server wrote handles: a handler or a loader body with
`ctx.use(Handle)`. A value a client component learned or changed after the
server rendered had no way into a handle: a live chat's unread count, the
draft title of a page being edited, a project a `useFetchLoader()` read
brought, optimistic state. The tab title and the breadcrumb trail kept the
server's values while the page showed newer ones.

**Now.** `usePushHandle(Handle)` returns `push`, the client side of
`ctx.use(Handle)`. Call it during render:

```tsx
"use client";
import { Meta, usePushHandle } from "@rangojs/router/client";

function ChatTitle({ unread }: { unread: number }) {
  const push = usePushHandle(Meta);
  if (unread > 0) push({ title: `Chat (${unread})` });
  return null;
}
```

The values land in the component's own segment, after that segment's server
values, so a `Meta` title or a `Breadcrumbs` crumb with the same `href` takes
the client's value. The order is the tree's, never arrival order: a server
value that resolves late never overwrites a client value, nor the reverse,
and two components that push one handle in one segment show in tree order,
whichever commits first (one nested inside the other shows before it).
`push(promise)` works as on the server: the value keeps the place it was
pushed in, readers keep what they showed until it resolves, and a rejected
or `null` result is dropped. Values show with the render that pushed them (a
reader mounted in the same navigation reads them before the browser paints),
leave when the component unmounts, and are never stored in a history entry.
They are never in SSR HTML or a `ppr` shell: a value the first paint must
show is pushed on the server, and development warns when a client value
lands in a segment the server pushed nothing into and changes what the
document showed. `push` after its render committed (an effect, an event
handler, a child that re-renders on its own) throws. `useHandle` is
unchanged. Where a handle value should come from (the server for what it
knows when a segment renders, `usePushHandle` for live data and live edits
on the page, and what to prefer in `clientUrls()` groups): `/hooks` skill,
`handle-and-actions.md`.

Testing: `renderRoute`'s `handles` take a segment
(`[handle, values, segment?]`), specs take `slots`, and the router handle
gains `handleData(handle)`, `segmentId(segment?)`, `pushLateHandles()`,
`action({ handles })` and `respondToLoads({ loaders, handles })`.

### Changed: `useHandle()` keeps its reference while the content is equal ([#1448](https://github.com/rangojs/rango/pull/1448))

**Before.** `useHandle()` compared a new value with the last one a single
level deep. A re-delivery decodes fresh objects (an action's revalidation, a
refresh, a Back/Forward, a late push), so `useHandle(Breadcrumbs)`,
`useHandle(Meta)` and a default `T[][]` collect returned a new array on each
one even when nothing changed, and an effect keyed on the value ran again.
The workaround was to select a single item
(`useHandle(H, (s) => s.at(-1)?.at(-1))`). The same one-level rule made any
two `URL`s or dates equal, so `useSegments((s) => s.location)` or a selector
returning a date kept the old value.

**Now.** An equal value keeps the reference the reader already holds, and
the reader does not render. Equal is the rule `usePushHandle` values are
compared with: arrays and plain objects by their entries, React elements by
type, key and props, dates by time, anything else (a promise, a `URL`, a
function, a `Map`) by identity, down to 32 levels, each shared sub-object
compared once. A real change still brings a new reference in the commit its
page's values land in. The same rule applies to a `useSegments()`
selector's result. Selecting an item is now optional for plain data and host
elements. It is still needed when the value holds what a response decodes
fresh each time: a client component element (a crumb's
`content: <OrderIcon />`), async server content, or a promise. Those count
as a change on every re-delivery, so key the effect on a primitive, such as
`useHandle(Breadcrumbs, (c) => c.at(-1)?.href)`.

Testing: `renderRoute`'s `router.refresh()` takes `handles`, the values the
response carries.

### Fixed: a loader read's handle values, on late pushes, the hydration window and several routers ([#1449](https://github.com/rangojs/rango/pull/1449))

**Before.** On a `load()` / `refetch()` or `useRefreshLoaders()` read:

- a push the loader made after its body returned (from a timer, or a promise
  it did not await) was dropped without a word;
- a read applied while the document was still hydrating wrote the document's
  values into the history entry, so Back to that page showed the old title;
- a read on one router made a read of the same loader on another router on
  the page stale, so that router's title never took the new value.

**Now.**

- The reply still carries only what the body pushed before it returned, and
  development warns, naming the loader and the handle, that the push came too
  late. Push a promise, or reserve the slot with `.defer()`, before returning.
- The history entry keeps the values the read applied, written when they
  apply, so Back shows them.
- Each router decides its own reads. Within one loader bucket, a newer read
  that fails still leaves an older one's values unapplied, as it leaves its
  data: the page keeps what it showed, as with a navigation superseded by one
  that fails.

### Fixed: Back shows a refreshed page as you left it, its data and its title together ([#1454](https://github.com/rangojs/rango/pull/1454))

**Before.** After a `load()` / `refetch()` or a `useRefreshLoaders()`
refresh, the page showed the new data and the new title. Leave it with a
link to the same route (another item) and come Back, and it showed the old
data under the new title, a screen you never saw: the history entry kept the
read's title but not its data. A push from the document's own render that
arrived after the refresh (a streamed loader's late title or crumb) replaced
the refresh's title with the document's older one. A read that replied after
you left the page, or across an action that kept the loader, dropped its
title while its data landed. A `load()` from a component outside the page's
route tree (a `useFetchLoader` in a root-level header) retitled the page
although its data stayed in that component.

**Now.** A refresh changes the page as one unit: its data and the handle
values it pushed land together, exactly when the loader store takes the data
for the page it was requested for, and the history entry keeps both.

```tsx
"use client";
function Chat() {
  const { data, load } = useLoader(ChatLoader); // pushes Meta { title }
  return <button onClick={() => load()}>{data.name}</button>;
}
// Rename, refresh, open another chat, Back: the renamed chat under its new
// title.
```

- Back onto the page shows the refreshed data with the title and crumbs the
  refresh pushed, whichever reader shows it (`useLoader`, a `key` or
  `refreshGroup` reader, `useHandle` with a selector).
- A late push from the document keeps the values of every loader a refresh
  replaced since; its other values apply as before.
- A refresh that replies after you left lands on its own page's history
  entry only, and one that replies across an action that did not re-run the
  loader lands with its title. An action or a navigation that re-runs the
  loader replaces both, as before.
- A `load()` from a component outside the page's route tree keeps its data
  and changes no handle value, even for a loader the page registers;
  development warns once and points at refreshing the page's own data from
  inside the route, or `useRouter().refresh()`. One that shares a `key` with
  a reader inside the route refreshes the page's data, so it is a page read:
  the title changes with the data.

Nothing changes in your code.

Testing: `renderRoute`'s Back restores the page from the router's history
cache, and its `action()` and `refresh()` re-cache the entry, as production
does, so a test can pin what Back shows after a refresh.
`router.pushLateHandles(handles, { pushedBy })` tags the values with the
loader whose run pushed them and goes through production's late handle
channel.

### Fixed: a route's `Cache-Control: no-store` survives scoped prefetches, `prefetch: false` responses and stale partials ([#1451](https://github.com/rangojs/rango/pull/1451))

**Before.** Four partial responses that must not be reused were sent
`Cache-Control: private, no-cache` whatever the route set: a prefetch scoped
to its source page (a `revalidate()` that read `currentUrl`, an intercept
target), a prefetch that defers `prefetch: false` work, the fill that follows
it, and a stale partial (after an action, Back/Forward, `router.refresh()`).
A signed-in app whose middleware sends `private, no-store` had those
responses weakened to `no-cache`, which lets the browser keep the body on
disk.

**Now.** A route header that says `no-store` (any case, with any other
directives) is kept unchanged on all four. A route that set nothing, or a
weaker header, still gets `private, no-cache`, and a middleware that writes
`Cache-Control` after `next()` still has the last word.

```ts
const signedIn: Middleware = async (ctx, next) => {
  ctx.header("Cache-Control", "private, no-store");
  await next();
};
```

On those four responses Chromium now reports the route's streamed `no-store`
body as canceled in DevTools, as it already did on its navigations, though
every byte arrives. Playwright's `response.finished()` never settles on such
a response: in e2e tests wait for the response's headers
(`page.waitForResponse(...)`), then for what the page shows.

## 0.36.1 (2026-11-18)

### Fixed: a loader read on its own applies the handle values it pushes ([#1443](https://github.com/rangojs/rango/pull/1443))

**Before.** A loader that wrote a handle (`ctx.use(Meta)({ title })`, a
breadcrumb) had it applied on a document load and on a navigation, but a read
of the same loader on its own, `load()` / `refetch()` or a
`useRefreshLoaders()` group refresh, failed: the `_rsc_loader` request renders
no segment, so the push threw "Handle ... used outside of handler context" and
the read rejected with a 500 instead of delivering the loader's data. An app
that refreshes a live part of its page through the loader that names it (a
renamed chat, a cart count in the title) kept the old title and lost the
refresh.

**Now.** The read's reply carries what the loader's body pushed, the loaders
it reads with `ctx.use()` included. The browser applies it after the data, in
place of the loader's earlier values in the segment that registers it, so
`useHandle()` readers and `<Html.Meta />` (the document's `<title>`) show the
new values. A pushed promise applies once it settles, and never holds the data.
The values apply only while the page the read was sent from is still on
screen, and a newer read of the loader wins. A value pushed by a loader the
body awaits that the page also registers stays that loader's: the page keeps
its own run's value instead of adding the read's copy. A loader that no
segment on the page registers with `loader()` (`useFetchLoader()` of an
unregistered loader) has no segment to own its values: they are not applied,
and development warns once. A read for data the page does not show, a
`load()` with `params` (a hover preview of another item) or with a body (a
form post), keeps its data and drops its pushes, so the title and crumbs stay
those of what the page shows. Nothing changes in your code.

Testing: `serveShellRequest(router, "/page?_rsc_loader=<id>", { headers: {
accept: "text/x-component" } })` now has `readLoader()`, the read's answer as
the browser reads it: `{ result, error, handles, pushedBy }`.

## 0.36.0 (2026-11-17)

### Changed: `useLinkStatus()` marks only the clicked link ([#1441](https://github.com/rangojs/rango/pull/1441))

**Before.** With two `<Link>`s to the same address on a page, a click on one
made `useLinkStatus().pending` true under both: a link's pending state was
matched by URL alone.

**Now.** Only the clicked link reads `pending`, through a server redirect too,
until its page commits; a click on the other link moves it there. A navigation
no link started (Back/Forward, `router.push()` or `replace()`, an action's
redirect) still marks every link to its URL, as before. Nothing changes in
your code: a spinner inside a `<Link>` that reads `useLinkStatus()` now shows
on the link the user clicked.

## 0.35.0 (2026-11-04)

### Breaking: `loader(Def, { ssr: false })` is now `loader(Def, { ssr: "await" })` ([#1378](https://github.com/rangojs/rango/pull/1378))

**Before.** The option that makes the server render wait for a loader was
spelled `ssr: false`. It read as "keep this loader out of SSR", the meaning
`ssr: false` has elsewhere in React tooling, when it does the opposite: it
guarantees the loader's data is in the server's HTML.

**Now.** The value says what the render does with the loader. `ssr: "await"`
makes the document render await it before the first flush and a `ppr` shell
capture (at runtime, or at build time on a `Prerender` + `ppr` route) bake
its value, exactly as `ssr: false` did.
`ssr: "stream"` is the default, the same as leaving `ssr` out. There is no
alias: `ssr: false` is a type error, and at runtime `loader()` throws
`loader() ssr: false was replaced: use loader(Def, { ssr: "await" }) ...`.
`ssr: true` is a type error too and throws, as does any value other than
`"stream"` or `"await"`. The same holds for `loader()` inside `clientUrls()`.

```ts
// Before
loader(ProductLoader, { ssr: false });
loader(ProductLoader, { ssr: false, prefetch: false }, () => [
  cache({ ttl: 60 }),
]);

// Now
loader(ProductLoader, { ssr: "await" });
loader(ProductLoader, { ssr: "await", prefetch: false }, () => [
  cache({ ttl: 60 }),
]);
```

`loading(fallback, { ssr: false })` is unchanged: there `false` means the
fallback is not server-rendered on a document request.

The dev warning for a read that still suspends during SSR, and the error
messages that pointed at `ssr: false`, now name `ssr: "await"`.

## 0.34.1 (2026-11-04)

### Fixed: a link inside an open intercept to the page under it shows that page's data when the params match the intercept's ([#1376](https://github.com/rangojs/rango/pull/1376))

**Before.** From an open intercept (`/item/2` over `/list/1`), a link to the
page's route with the intercept's own param value (`/list/2`) closed the
intercept and re-rendered the route, but its loaders were compared with the
intercept's URL (`id: "2"`), found equal, and kept: `useLoader()` showed
`/list/1`'s data at `/list/2`. The same happened with the query: from
`/item/1` over `/list/1?page=2`, a link to `/list/1` kept page 2's data. A
link back to the source page itself (`/list/1`) re-ran its loaders whenever
the intercept's params differed.

**Now.** The page under an open intercept is compared with the source page's
URL and params, and the intercept's slot with the intercept's own. `/list/2`
re-runs its loaders and shows its own data; `/list/1` keeps the data it
holds. The same holds for a page served from a `Prerender()` or `cache()`
record, and for the `currentUrl` and `currentParams` a `revalidate()` rule on
the page's segments reads (the slot's rules read the intercept's). Navigations
made with no intercept open are unchanged.

| From `/item/2` over `/list/1`, a link to | page's loaders, before | page's loaders, now | slot's loaders    |
| ---------------------------------------- | ---------------------- | ------------------- | ----------------- |
| `/list/2`                                | kept (stale)           | re-run              | slot closes       |
| `/list/1`                                | re-run                 | kept                | slot closes       |
| `/list/1?page=2`                         | re-run                 | re-run              | slot closes       |
| `/item/1` (opens in the intercept)       | held                   | held                | re-run, as before |

### Fixed: `useLoader(L, { refreshGroup })` without a `key` frees its refreshed data when it unmounts ([#1375](https://github.com/rangojs/rango/pull/1375))

**Before.** Each mount of a grouped read with no `key` refreshed into a
client-side entry of its own, and that entry stayed in memory for the rest of
the session after the component unmounted: one per mount, holding the last
refreshed value.

**Now.** The entry is freed once the component unmounts, or once a refresh
still in flight at that moment settles. What readers show is otherwise unchanged:
a remount already started from fresh route data, and a reader that stays
mounted still resets its refresh when its route data changes. Keyed reads
(`{ key, refreshGroup }`) keep their shared entry as before.

One case changes: a hidden React `<Activity>` cleans up its children's effects
as an unmount does, so a grouped read with no `key` inside one is back on the
route's data when it shows again, until the next refresh. Give the read a `key`
to keep its refreshed value across the hide.

## 0.34.0 (2026-11-02)

### Changed: a hover prefetch skips `prefetch: false` work again; mark a loader or `loading()` `prefetch: "intent"` to run it on hover ([#1373](https://github.com/rangojs/rango/pull/1373))

**Before (0.33.0 to 0.33.2).** A hover prefetch, and `useRouter().prefetch()`,
ran every `loader(Def, { prefetch: false })` and the work behind every
`loading(fallback, { prefetch: false })`. A pointer passing over a list of
links ran the expensive loader once per link, and an app could not keep a
loader out of hovers while still prefetching the rest of the page.

**Now.** `prefetch: false` keeps the work out of every prefetch, hovers
included: the click that adopts a hover's prefetch shows the fallback and
sends one follow-up request for it, as after a viewport prefetch. The new
value `prefetch: "intent"` keeps the work out of viewport and render
prefetches only; a hover or `useRouter().prefetch()` runs it.

```tsx
// Before: a hover ran ReviewsLoader.
loader(ReviewsLoader, { prefetch: false }),

// Now: a hover skips it; to run it on hover, mark it "intent".
loader(ReviewsLoader, { prefetch: "intent" }),
loading(<OrdersSkeleton />, { prefetch: "intent" }),
```

| Request                                                      | unflagged | `prefetch: false`        | `prefetch: "intent"`     |
| ------------------------------------------------------------ | --------- | ------------------------ | ------------------------ |
| Document, navigation                                         | runs      | runs                     | runs                     |
| Viewport, render (`X-Rango-Prefetch: 1`)                     | runs      | skipped, filled at click | skipped, filled at click |
| Hover, `useRouter().prefetch()` (`X-Rango-Prefetch: intent`) | runs      | skipped, filled at click | runs, no fill            |
| A hover over a link already cached or in flight              | as cached | as cached                | as cached                |

- A route whose flags are all `"intent"` answers a hover's prefetch like a
  navigation: no `private, no-cache`, no `Vary: X-Rango-Prefetch`, no source
  scope, and its click sends nothing. Any `false` flag keeps the response
  deferring and page-only.
- `"intent"` works wherever `false` does: `loader()` and `loading()` in
  `urls()`, `loader()` in `clientUrls()` and inside `intercept()`. A loader
  marked `"intent"` cannot call `ctx.rendered()`, as with `false`.
- `loader()` and `loading()` now reject any other value with
  `prefetch must be a boolean or "intent"`.
- Middleware that skips side effects in prefetches should test for the
  presence of `X-Rango-Prefetch`, not for `=== "1"`: a hover's prefetch sends
  `intent` and runs every loader not marked `false`.
- In tests, `serveShellRequest(router, url, { partial: { prefetch: true },
headers: { "X-Rango-Prefetch": "intent" } })` serves a hover's prefetch.

### Fixed: a link inside an open intercept to another item of its route opens it in the intercept ([#1372](https://github.com/rangojs/rango/pull/1372))

**Before.** From an open intercept (`/item/2` over `/list`), a link,
`router.push` or `router.replace` to another item of the same intercepted
route (`/item/1`) rendered the item's full page.

**Now.** The item opens in the intercept over the same page, with the URL
updated, and `when()` sees the page under the intercept as `from`, as the
intercept skill documents. Back steps through the items, then closes the
intercept. Links to routes with no intercept from that page, and reloads,
still render the full page. A navigation from inside an open intercept always
fetches: it does not reuse the history cache or a prefetch.

## 0.33.2 (2026-11-02)

### Fixed: `router.refresh()` keeps the page's location state ([#1369](https://github.com/rangojs/rango/pull/1369))

**Before.** `useRouter().refresh()`, and the refresh another tab's server
action triggers, replaced the history entry with one that held only the
state the server set on the refreshed response. Every `useLocationState`
reader lost its value in the commit that showed the refreshed page (a
"load more" list dropped the pages it carried), and Back then Forward onto
the entry restored nothing.

**Now.** A refresh keeps the entry's location state, typed slots and plain
`state`, on the entry and in every reader, with the same value identity.
State the server sets on the refreshed response merges over it. A flash value
already shown stays on screen until the next navigation and is not written
back to the entry, so Back/Forward and a reload do not show it again. A
refresh of an open intercept still renders the full page, now with the
entry's location state.

### Fixed: a remounted `useLoader` shows its own route's data, not an earlier page's refresh ([#1370](https://github.com/rangojs/rango/pull/1370))

**Before.** After a `load()` (or a `useRefreshLoaders()` refresh) of a loader
registered on the route, the refreshed value stayed in the client's shared
store, and a reader that mounted later showed it instead of the data its own
navigation brought: on
another page with the same loader, on a new visit to the refreshed page, and
after passing through a page without the loader. A reader that stayed
mounted across a navigation drew the refresh for a frame before the new
route data, and a `load()` still in flight when the user left landed on the
next page, with its spinner and its error.

**Now.** A refreshed value belongs to the route data of the readers on screen
when `load()` was called. A reader whose route data is other data (a new
page, a new visit, a navigation or action that brought new data) shows that
data from its first frame, and its `isLoading`, `error` and `throwOnError`
ignore a refresh requested for other data. Readers of the same route data
still converge on the refresh, and Back onto a refreshed page from the
history cache shows the refresh again.

`renderRoute` now answers `useLoader().load()` and refresh-group refreshes
from the loader values the test gives (the render seeds, or
`router.respondToLoads({ loaders })`), through the testing kit's
`@vitejs/plugin-rsc/browser` alias: a test no longer mocks that module or
stubs `fetch` to drive a refresh.

## 0.33.1 (2026-11-01)

### Fixed: no "MISSING SEGMENT" error for an action whose page left while it was in flight ([#1366](https://github.com/rangojs/rango/pull/1366))

An action sent from one page whose response landed after a navigation to
another (a `clientUrls()` destination's mount effect runs at the click, before
the navigation commits) logged `[Browser] MISSING SEGMENT: <id> not in cache!`
for the previous page's held segments, a `revalidate(false)` loader for one.
The response commits nothing, as before, and is no longer reconciled against
the new page, so nothing is logged. Such an action still runs in the previous
page's request context: pass what it needs as arguments.

### Docs: moving a layout's `<Outlet />` between branches remounts its children ([#1367](https://github.com/rangojs/rango/pull/1367))

A layout that returns a bare `<Outlet />` on one branch and a wrapped one on
another remounts every page below it when the branch flips: state resets and
mount effects run again. The `/layout` skill now states the rule (keep one
shape, or a stable `key` on the outlet when the only difference is a
top-level fragment), and `/app-structure` lists it among its rules.

## 0.33.0 (2026-11-01)

### Changed: `prefetch: false` on an `ssr: false` loader of a `ppr` route keeps it out of a prefetch that has no document shell ([#1364](https://github.com/rangojs/rango/pull/1364))

**Before.** On a `ppr` route, `loader(Def, { ssr: false, prefetch: false })`
ignored `prefetch: false`, and development warned that the loader "is
registered with ssr: false and prefetch: false on a ppr route". Every
viewport prefetch of a page whose shell no document request had captured ran
the loader.

**Now.** A speculative prefetch defers such a loader unless it serves the
loader from a pin of a shell a document request captured, as a route
without `ppr` defers it. The same holds for an `ssr: false` loader behind the
fallback of a flagged layout. The warning is gone.

| The prefetch                                           | The flagged `ssr: false` loader                         |
| ------------------------------------------------------ | ------------------------------------------------------- |
| Replays a document-captured shell (`HIT`)              | served from its pin, never run; the click sends nothing |
| Replays a navigation-only shell, or misses (cold page) | deferred; the click sends one fill that runs it         |
| Serves an explicit `cache()` hit                       | deferred; the click sends one fill that runs it         |
| Hover (`X-Rango-Prefetch: intent`), navigation, fill   | unchanged: runs or is served as before                  |

A cold prefetch still schedules the background shell capture, which runs the
loader once. A prefetch that defers it is scoped to its source page and
carries `Cache-Control: private, no-cache`, as every deferring prefetch does.
Such a loader is now deferrable, so `await ctx.rendered()` in it throws, on
every request, as in any loader that can be deferred: drop the `ctx.rendered()`
call or the `prefetch: false` flag.

### Changed: a prefetch answered from storage carries `Cache-Control` again, so the browser can reuse it ([#1356](https://github.com/rangojs/rango/pull/1356))

**Before.** Since 0.25.0 no prefetch response carried `Cache-Control` (#1170).
A prefetch of a page served whole from a `cache()` record, a Prerender entry
or the document cache went to the server again from every new document, and
after the in-memory entry expired, though nothing in it could fail.

**Now.** A prefetch with nothing live in it carries
`Cache-Control: private, max-age=<prefetchCacheTTL>`, as every prefetch did
before 0.25.0, and the browser HTTP cache answers a later prefetch, or the
click, of that URL with it. Nothing live means:

| Prefetch answer                                                                                                                  | `Cache-Control`                |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Document cache fresh HIT (its loaders' output replayed)                                                                          | `private, max-age=<ttl>`       |
| Every segment it sends from a `cache()` record or a Prerender entry, no loader runs                                              | `private, max-age=<ttl>`       |
| A segment rendered live beside stored ones (a layout above a `cache()` the page lacks)                                           | none of the router's           |
| A loader runs (a stored route's or a Prerender route's)                                                                          | none of the router's           |
| A live render, a failed one included                                                                                             | none of the router's           |
| Scoped to its source page, or carrying `prefetch: false` deferred units                                                          | `private, no-cache`, as before |
| Document cache STALE hit, stale `cache()` record, stale on-demand Prerender entry, navigations, fills, `prefetchCacheTTL: false` | unchanged                      |

A stored copy is safe to keep: no server cache stores a render that reported
an error, so only a live part can fail after the 200's headers left. The
header is set after every middleware and replaces a route's own on such a
prefetch, as before 0.25.0, unless the route's says `no-store`, `no-cache` or
a zero `max-age` (`max-age=0`, with or without `must-revalidate`);
the document cache still stores the answer by the route's `s-maxage`. A
redirect a middleware returns after the render, and a response carrying a
per-client header (a state cookie rotation, `x-rango-keep-cache`) or location
state, get none. A server action bumps the state's write part (below), so a
prefetch after it misses the copy from before the write. Nothing to change in
your code, with one exception: the browser keeps the copy for up to
`prefetchCacheTTL` (default 300 s), across reloads and new tabs, and only
this client's own server actions or a state rotation make it miss. A tag
invalidation that does not pass through this client's action (another user's
action, a webhook, a cron job, or this user's `fetch()` to a route handler
that calls `updateTag()`) does not, so a reload can show the page from before
it. When this browser invalidates the tag itself (its `fetch()` to a route
handler), call `invalidateClientCache()` in that handler: it rotates only the
calling browser's state. For an invalidation from another user, a webhook or
a cron job, lower `prefetchCacheTTL` or send `Cache-Control: no-cache` from
the route.

### Fixed: after a server action, a prefetch is no longer answered from the browser's HTTP cache with the value from before the write ([#1360](https://github.com/rangojs/rango/pull/1360))

**Before.** Since the action stopped rotating the state cookie (#1329, below),
the value every prefetch and navigation sends as `X-Rango-State` stayed the
same across a write. Responses vary on it, so a partial response that carries
its own `Cache-Control: max-age` (a route's own header) was answered from the
browser's HTTP cache after the write: a new hover and the click showed the
pre-write value with no revalidation, in the tab that ran the action, after a
reload, and in a tab opened later.

**Now.** The state value has a third part: `{build}:{invalidation}:{write}`.
The response of a server action without a directive bumps the write part in
its `Set-Cookie` (server side, so a form posted before hydration bumps it
too), and every later request of every tab sends the new value, so the
pre-write entries miss. The client's in-memory caches compare only
`{build}:{invalidation}`, so the action still marks prefetches stale and
flushes nothing. `invalidateClientCache()` still rotates the invalidation part;
`keepClientCache()` bumps nothing. A two-part value, from a tab open across
the deploy, still parses.

A tab that hears no broadcast of the action (its page shares no segment with
the acting page, or the app sets `crossTabSync: false`) no longer serves a
prefetch it made before another tab's write as fresh: its next prefetch or
navigation reads the bumped state, marks its history and prefetches stale,
and a click on the prefetched link shows the page, then revalidates it.

```text
/basket prefetched on hover (Cache-Control: private, max-age=60), cart:0
click "Add to cart"; hover /basket again; click it
  before: the hover is answered from the HTTP cache: /basket shows cart:0
  now:    the hover reaches the server: /basket shows cart:1
```

Nothing changes in app code. A test that reads the state cookie after an
action sees a third part; compare its first two parts to tell a rotation from
a write.

### Fixed: a link to a page in the tab's history shows it fresh after another tab's write ([#1362](https://github.com/rangojs/rango/pull/1362))

**Before.** A tab that hears no broadcast of another tab's server action or
`invalidateClientCache()` (its page shares no segment with the other tab's,
or the app sets `crossTabSync: false`) learns of the write when it next reads
the state cookie. A link or `router.push()` to a page in its history cache
looked up that page's entry before reading the cookie, so the request named
the entry's segments as held. The server kept the route and every layout
loader with no `revalidate()`, and the tab showed the page as it was before
the write. Back read the cookie first and was not affected.

**Now.** A navigation reads the state cookie before it looks up the target's
history entry, as Back does. The entry is marked stale first, the request
names none of its segments as held, and the page renders fresh.

```text
tab B: /shop/basket (cart:0), then /account; no broadcast reaches it
tab A: "Add to cart"
tab B: link to /shop/basket
  before: cart:0, held from the history entry
  now:    cart:1
```

Nothing changes in app code.

### Breaking: a server action marks prefetches stale instead of flushing them, and stops rotating the state cookie ([#1329](https://github.com/rangojs/rango/issues/1329), [#1343](https://github.com/rangojs/rango/pull/1343))

**Before.** Every action without `keepClientCache()` flushed the prefetch
cache and rotated the `rango-state` cookie. Every visible link prefetched
again after each action, and other tabs flushed theirs.

**Now.** A prefetch made before the action stays. A click on it shows the
page at once, then revalidates it in the background, as Back does on a page
an action made stale; `useNavigation()` stays idle and nothing remounts. The
pre-write values show for one round trip, a layout loader that re-runs on
navigation included. Visible links do not prefetch again; a new hover
replaces a stale prefetch with a fresh one. A stale prefetch answers only a
click, once: a second click on the same link fetches the page, and so do
Back/Forward onto a page the history cache no longer holds and leaving an
intercept. Other tabs that share a segment
with the page mark their history and prefetches stale and refresh. The
cookie's invalidation part is not rotated; only its write part is bumped
(above), so a partial response a route caches with its own `Cache-Control`
misses in the browser's HTTP cache after the write. Tabs
that share no segment with the page, and apps with `crossTabSync: false`,
get no message and do not refresh; they mark their caches stale when they
next read the bumped state (above). For the old full flush, call `invalidateClientCache()` in
the action: other tabs then adopt the rotated state, flush and refresh.
`keepClientCache()` is unchanged.

```text
/product/1: /cart prefetched (cart:2), click "Add to cart"
  before: the prefetch is dropped; the click on /cart requests it (cart:3)
  now:    the click on /cart shows the prefetch at once (cart:2),
          then one background revalidation (cart:3)
```

```ts
// The old behavior, for an action whose write makes every prefetch wrong.
"use server";
import { invalidateClientCache } from "@rangojs/router";

export async function switchCurrency(currency: string) {
  await prefs.set({ currency });
  invalidateClientCache();
}
```

`@rangojs/router/testing`: `renderRoute`'s router handle gains `prefetch(url)`
and `action({ loaders, keepClientCache })`, so a test can run an action and
then a click on a stale prefetch, and `revalidations()` to read the
revalidation requests it made.

### Fixed: `revalidate()` sees `currentUrl` without the page's `#fragment` ([#1359](https://github.com/rangojs/rango/pull/1359))

**Before.** On a partial request, `currentUrl` kept the `#fragment` of the page
on screen, while `nextUrl` never has one. A rule comparing the two addresses
(`currentUrl.href === nextUrl.href`) saw `/t/42#questions` and `/t/42` as two
addresses, so on a page with an anchor in its address, a rule of the form
"same address: decide as usual, otherwise hold" held its segment, even after
an action had made it stale. The page showed what it held before the write.

**Now.** The server drops the fragment from the client path, the rewrite
target and the intercept source when it builds the navigation snapshot
(`router/navigation-snapshot.ts`), for every request lane (navigation,
prefetch, action, fill). `currentUrl` and `nextUrl` of one address are equal;
route matching, params, query and `fromRouteName` are unchanged, and no
client code changes.

### Fixed: `rango generate` reads the exported `createRouter` chain, not a helper router earlier in the file ([#1354](https://github.com/rangojs/rango/pull/1354))

**Before.** A router file with several `createRouter` chains took routes and
basename from the first chain with a readable mount, exported or not. With
`const helper = createRouter({ basename: "/x" }).routes(urls(...))` above
`export const router = createRouter({}).routes(buildUrls())`, the command
exited 0 and wrote the helper's routes under `/x`, so the app got the wrong
routes and basename without a message.

**Now.** The exported chain (`export const`, `export default`, or a name in
`export { ... }`) always wins over one that is not exported, in routes and
basename alike. A chain inside an exported function or class (a test
factory) is not the exported router and does not count. When its mount cannot be read, `rango generate` reports it as
unresolvable, as it does for a single-chain file, instead of falling back to
the helper. Among several exported chains the first one with a readable mount
still wins, and a file whose chains are all non-exported is read as before.

### Changed: a hover prefetch runs `prefetch: false` work, so the click sends no follow-up request ([#1353](https://github.com/rangojs/rango/pull/1353))

**Before.** Every prefetch deferred `loader(Def, { prefetch: false })` and the
work behind `loading(fallback, { prefetch: false })`, the hover's included. A
visitor who hovered a link and clicked it still waited for a second request
after the click: the page committed with its fallback and the fill brought
the deferred part.

**Now.** A hover is intent to click, and so is `useRouter().prefetch()`.
Their prefetch sends `X-Rango-Prefetch: intent` and asks for exactly what the
navigation would, only earlier: the flagged loaders and `loading()` work run
in it, and the click that adopts it commits the whole page with no fill. This
holds for a hover on a `"hover"`, `"viewport"` or `"adaptive"` link and on a
delegated plain anchor.

| Prefetch                                      | Header                     | `prefetch: false` work |
| --------------------------------------------- | -------------------------- | ---------------------- |
| Hover, `useRouter().prefetch()`               | `X-Rango-Prefetch: intent` | runs in the prefetch   |
| Viewport, render                              | `X-Rango-Prefetch: 1`      | deferred, as before    |
| Hover over a link already cached or in flight | none sent                  | as the cached entry    |

- A hover sends its prefetch only when the link has none cached or in flight.
  A link a viewport prefetch already answered is used as it is, with what it
  deferred, and its click sends the fill as before. There is no upgrade and
  no second render.
- There is no hover delay: every cursor pass over a `"hover"` link with
  nothing cached runs the flagged work. Touch devices have no hover.
- A hover prefetch that defers nothing is answered like a navigation: no
  `private, no-cache`, no `Vary: X-Rango-Prefetch`, no source scope (an
  intercept target stays source-scoped).

No API change. A test that serves a prefetch with `serveShellRequest(router,
url, { partial: { prefetch: true } })` still gets a speculative one; add
`headers: { "X-Rango-Prefetch": "intent" }` for a hover's. Code that checks
`X-Rango-Prefetch === "1"` to recognise a prefetch should check that the
header is present.

### Fixed: the document cache no longer serves one page's navigation to another page with the same layouts ([#1355](https://github.com/rangojs/rango/pull/1355))

**Before.** `createDocumentCacheMiddleware()` keyed a client navigation by its
URL and the segments the client held, not by the page it came from. Under a
layout whose `revalidate()` re-renders a category hero only when the category
changes, `/c/audio -> /c/audio?sort=x` kept the hero and was stored. `/c/tv`
holds the same segments, so its click to `/c/audio?sort=x` got that answer and
kept the tv hero above the audio list, for every visitor until the entry
expired. An intercept whose `when` reads the page being left had the same gap.

**After.** A navigation whose answer depends on the page it came from (a
`revalidate()` that read `currentParams`, `currentUrl` or `fromRouteName` kept
a segment, or an intercept targets the route) is sent `cache-control: private,
no-cache` over the route's own header and is not stored, even when a
middleware sets `Cache-Control` after `next()`. These are the answers the
browser's prefetch cache already scopes with `x-rsc-prefetch-scope`. A
navigation whose rule re-rendered the segment is right from every page and is
stored and served as before, and documents are unchanged. Nothing changes in
your code.

**What it costs.** A client navigation to a route an intercept targets, from
any page, and any navigation that kept a segment from its source, is no longer
stored by `documentCache` or by a CDN, and the browser no longer reuses it
under the route's `max-age`: each one is rendered again. Only these
navigations lose the route's `Cache-Control`; every other partial and every
document keeps its own.

### Fixed: `@rangojs/router/testing/e2e` stops the whole dev or preview server, not only `pnpm` ([#1352](https://github.com/rangojs/rango/pull/1352))

**Before.** `useFixture` started `pnpm dev` or `pnpm preview` without making it a
process-group leader, so its teardown's group kill threw `ESRCH` and fell back
to stopping `pnpm` alone. The vite process `pnpm` spawned kept running after the
suite, holding its port and memory, and a teardown could time out waiting on it.

**After.** The server is spawned detached and the teardown signals its whole
process group, waits until no process of the group is left, and sends SIGKILL
(logging the pid) to a group that still has one after the wait. Windows is
unchanged: the server is not detached there and `taskkill /t` ends the tree.
Nothing changes in how you call `useFixture`.

### Changed: `rango generate` reads an inline `createRouter().routes(urls(...))` and stops on a root tree it cannot read ([#1349](https://github.com/rangojs/rango/pull/1349))

**Before.** `rango generate` read a router's tree only from a variable or a
builder function. An inline call, `createRouter({}).routes(urls(...))` or
`createRouter({ urls: urls(...) })`, was skipped: the command exited 0,
printed nothing and wrote no `router.named-routes.gen.ts`, so `href()` and
`reverse()` had no route names to check. A mount argument of any other shape,
such as `.routes(buildUrls())`, was skipped the same way.

**Now.** An inline `urls(...)` or `clientUrls(...)` call is read like a
builder function, includes and all, under its own name or a renamed import
(`import { urls as u } from "@rangojs/router"`), and `as`, `satisfies` and
parentheses around a mount are unwrapped. `vite dev`'s static generation uses
the same reader, so it now also writes `router.named-routes.gen.ts` for an
inline `urls()` router. A mount argument the static parser cannot read
is reported as `unresolvable-routes`, naming the mount: plain
`rango generate` exits 1 and writes nothing, `--static` warns, and
`--runtime` reads the real tree. A variable whose value is not a `urls()`
call (`const tree = buildUrls()`) is still not reported. Test files, Flight
tests' `*.rsc-test.*` included, are no longer read as router roots by
`rango generate` or `vite dev`, so their inline routers get no
`named-routes.gen.ts` beside them; the default `discovery.exclude` lists
`*.rsc-test.*` too.

### Changed: a prefetch a `revalidate()` kept from the page being left is shared by the pages with equal values of what it read ([#1344](https://github.com/rangojs/rango/pull/1344))

**Before.** Since 0.32.0, a `revalidate()` that read the page being left
(`currentParams`, `currentUrl`, `fromRouteName`) and kept its segment made
the prefetch page-only, keyed by the page's full URL. The documented locale
rule (`currentParams.locale !== nextParams.locale || undefined`) keeps the
layout on every same-locale navigation, so in an i18n app nearly every page
prefetched its links again, page 2 of a list included.

**Now.** The server records what the rules that kept a segment read and
answers `x-rsc-prefetch-scope: params; <label>` with those values; the
browser stores the answer under them and serves it to every page whose
committed params give the same values. Under the locale rule, one prefetch
of a link serves every page of that locale, and a page of another locale
asks for its own. A category rule groups by category, so the #1331 hero
stays off `/cart`.

- A param read by name groups by that param. Spreading `currentParams`, or
  passing it to `JSON.stringify` or `structuredClone`, reads every param.
  The page's set of params is always part of the group.
- `fromRouteName` groups by the source's route name.
- `currentUrl`, an intercept, a `prefetch: false` deferral, and a kept answer
  that sends no segment stay page-only (`x-rsc-prefetch-scope: source`).
- A rule on a route, or on a segment inside its `path()`, that read the page
  being left and kept the segment through the route's default (returning
  `undefined`, or the `defaultShouldRevalidate` it was given) stays
  page-only: that default compares the target with the page being left.
- A prerendered target kept on equal params is shared by the pages with the
  same params.

No change in your code. `prefetchKey` stays `":source"` only. To share more,
read the params a rule needs by name rather than spreading `currentParams`.

### Fixed: a handle a `loading()` route or slot pushes after an `await` shows in its own place in `useHandle` ([#1262](https://github.com/rangojs/rango/pull/1262))

**Before.** The router does not wait for a route or parallel slot handler
under `loading()`: it goes on to the route's slots, the next slot or the
route while that handler runs. A `ctx.use(Handle)` push the handler made
after its first `await` (a fetch, a timer, any promise) was filed under the
segment the router had reached by then, so `useHandle` showed it out of
order. The same went for a loader the handler started after the `await`, for
the pushes of a `"use cache"` function given the ctx, on a miss and on the
replay of a hit, and for a loader that another loader's body started after
an `await`, in any route.

```tsx
// Under a layout that pushes { label: "Shop" }.
path(
  "/product/:id",
  async (ctx) => {
    const product = await getProduct(ctx.params.id);
    ctx.use(Breadcrumbs)({ label: product.name });
    return <Product product={product} />;
  },
  { name: "product" },
  () => [
    loading(<ProductSkeleton />),
    parallel({
      "@reviews": (ctx) => {
        ctx.use(Breadcrumbs)({ label: "Reviews" });
        return <Reviews />;
      },
    }),
  ],
);
// Before: useHandle(Breadcrumbs) gave Shop, Reviews, Product.
// After:  Shop, Product, Reviews.
```

**After.** Each push lands under the segment whose handler or loader made
it, wherever the `await` sits, on the document and on a navigation. No
change in your code. A handler without `loading()` and a push function bound
before the `await` (`const push = ctx.use(Handle)`) were filed right before,
and are unchanged.

### Fixed: under a store `keyGenerator` that ignores `defaultKey`, a document request and a plain navigation never render an intercept's record ([#1298](https://github.com/rangojs/rango/pull/1298))

**Before.** A store `keyGenerator`'s result was the record key as returned.
The default key it receives starts with the request kind (`doc:`,
`partial:`, `intercept:<intercept>:`), and a result that did not keep it
gave a document request, a client navigation and every intercept navigation
to the URL one record. So the defects #1293 fixed under `cache({ key })`
happened without any `key()`: after an intercept navigation stored its
record, a reload of the item URL rendered the intercept and no page, and a
layout's `loading(..., { ssr: false })` fallback showed on a navigation after
a document load as it never does live, or streamed on a document load after
a navigation.

```ts
const store = new MemorySegmentCacheStore({
  // A tenant per host, ignoring defaultKey.
  keyGenerator: (ctx) => `tenant:${ctx.url.host}${ctx.url.pathname}`,
});
// /list -> /item/1 stored the intercept's record under that key; a reload
// of /item/1 then rendered the layout with ItemModal and no ItemPage.
```

**Now.** A route record keeps its request kind whatever the `keyGenerator`
returns. A result that starts with its kind, which every result built on
`defaultKey` (`` `${defaultKey}|${tenant}` ``) and the default key itself
do, is the key as before, byte for byte. A result that does not gets the kind
as a last part: `items` is stored as `items|doc`, `items|partial` or
`items|intercept%3A…`. An empty result, which was the key `""` for every
kind, is stored as `|doc`, `|partial` or `|intercept%3A…`; where a result
partitions a nested `cache()` or a ppr shell, `""` still fails key
resolution, as before.

**The documented `${x}:${defaultKey}` examples change keys.** The store
`keyGenerator` JSDoc and the caching skill showed the prepend form
(`` `${locale}:${defaultKey}` ``). It kept the request kind, but its result
does not start with it, so its records get new keys: `en:doc:…` is now
stored as `en%3Adoc%3A…|doc`. On `MemorySegmentCacheStore` and a custom
store each such record misses once and is stored again, and the old one
expires with its TTL; `CFCacheStore` and `VercelCacheStore` already miss
every record once on a rango upgrade, so they lose nothing more. Build on
`defaultKey` instead, `` `${defaultKey}|${locale}` ``, as the examples now
do: a result that starts with `defaultKey` is the record key as you return
it.

On a `ppr` route under a `cache()` whose store has a `keyGenerator` that
ignores `defaultKey`, the first navigation after a document request is now
answered from the PPR shell (`x-rango-ppr-replay: HIT`) instead of the
document's record (`BYPASS`), as under a `keyGenerator` built on
`defaultKey`. The PPR shell partition (the raw result), a loader's entry and
a response route's entry are unchanged. Your `keyGenerator` keeps working
unchanged.

### Fixed: a server action from an open intercept keeps that intercept when several target the route ([#1294](https://github.com/rangojs/rango/pull/1294))

**Before.** When several intercepts target one route, each with its own
`when()`, a server action submitted while one of them was open re-rendered
the first intercept declared for the route, whichever was open: an action
skipped `when()`. With `@modal` (from /list) declared before `@drawer` (from
/other), an action from the drawer opened over /other opened the modal next
to it, and the drawer's loaders did not re-run, so it kept the data it had
before the action. Two intercepts on one layout that fill the same slot showed
the other intercept's content and loader data in that slot. The same happened
under `cache()`, over a `Prerender()` route, and inside an `include()` whose
intercepts target the route by its own name and by its local name.

**Now.** An action re-renders the intercept on screen, the one whose slot the
page holds: its loaders re-run as after any action, and no other intercept
opens. An open intercept still stays open after an action when its `when()`
would now reject, also beside a `parallel()` default of another intercept's
slot name. When the page holds the slots of more than one of the route's
intercepts (two that fill one slot share it, and a `parallel()` of an
intercept's slot name holds that slot whether or not an intercept is open
there), whether they are declared for the route's name or its local name
inside `include()`, the action sets aside the ones whose slot a `parallel()`
fills and renders the one left, its `when()` not evaluated. Among several
left, it evaluates their `when()` again, with `from` the intercept's source
page, and the first that passes renders; when none passes, the first of them
renders. When a `parallel()` fills every held slot, nothing but `when()` tells
them apart, and that rule applies to all of them. `when()` selects an
intercept; it does not authorize one: guard data in the target route's
middleware or the intercept's loaders. No change in your code.

### Fixed: a layout with `parallel()` slots under a route's loader no longer remounts after an action or a same-route navigation ([#1350](https://github.com/rangojs/rango/pull/1350))

**Before.** A child layout with `parallel()` slots gets a copy of its route's
loaders, so a slot's `useLoader()` can read them through the route's
`loading()` fallback. Two shapes sent that copy on one request and not on the
next, so the layout gained or lost a loader entry, and React remounted it and
its `<Outlet />`, resetting its local state:

- a route loader held with `revalidate(() => false)` and no `loading()`: the
  document sent no copy, but an action or a same-route navigation (and Back
  after it) sent the copy alone;
- `loading(fallback)` with the route's handler held (`revalidate(() => false)`
  on the route): the document sent the copy, but an action that re-ran the
  loader dropped it.

`loading(false)` also sent the loader's data twice on every document.

```tsx
path("/p", Page, { name: "p" }, () => [
  loader(Data, () => [revalidate(() => false)]),
  layout(Inner, () => [parallel({ "@side": SideReadingUseLoaderData })]),
]);
// Before: an action on /p, or a link to /p?x=2, remounted Inner.
// After:  Inner keeps its state.
```

**Now.** The copy is sent only when the route renders a `loading()` fallback
(including `loading(fallback, { ssr: false })`), and then on every request;
with no `loading()` or `loading(false)` it is never sent. Slots read the same
data. No change in your code.

### Fixed: a link clicked during a slow Back no longer keeps the previous page's layout ([#1357](https://github.com/rangojs/rango/pull/1357))

**Before.** A link clicked or hovered while a Back/Forward that missed the
history cache was still fetching sent the popped URL as the source page,
together with the segment ids of the page still on screen. The server judged
a held layout's `revalidate()` against the popped page and kept it, so a
layout rendered for another page stayed: the category hero showed above a
product page.

**Now.** Every request that sends held segment ids names the page on screen
(the committed URL, or an intercept's source) as the source, so the layout is
judged against the page it was rendered for. A queued prefetch whose page
moved before it ran is dropped. No change in your code.

### Fixed: `rango --help` and static `rango generate` run without vite installed ([#1348](https://github.com/rangojs/rango/pull/1348))

**Before.** With the optional `vite` peer not installed, every `rango`
command, `--help` included, failed with `ERR_MODULE_NOT_FOUND` for `vite`,
because the bundled CLI loaded the runtime-discovery module's vite imports
up front. Static runs also paid vite's load time.

**Now.** The CLI is split into chunks: the entry holds only the static path
(`typescript`, `picomatch`), and `rango generate --runtime` loads vite on
demand and names what to install when it is missing. No change in your code.

### Fixed: location state on a `ppr` shell HIT ([#1330](https://github.com/rangojs/rango/issues/1330), [#1339](https://github.com/rangojs/rango/pull/1339))

Two edges of the new document location state on a `ppr` route:

- **A degraded HIT kept the redirect's state.** A shell HIT that cannot
  finish its tail reloads the page into a full render. When that HIT had
  read the one-shot cookie a document redirect left, its headers had already
  cleared it, so the reload showed no flash. The reload script now sets the
  cookie again first (from script, so without `HttpOnly`, for the moment the
  reload takes), and the reload shows the state.
- **A loader's write never rides a HIT.** A HIT's headers leave before its
  tail runs, and they are `private, no-store` only when state was set before
  the render. A loader that called `getRequestContext().setLocationState()`
  during the tail could put state on a HIT whose headers allowed shared
  caching. The tail now sends exactly the state set before the render.

Setting location state from a loader is not supported: a loader has no
`setLocationState`, and a call through `getRequestContext()` may be dropped
(the payload takes the state before loaders settle). Set it from middleware,
the handler or an action. The `/loader`, `/ppr` and `/hooks` `state.md`
skills and the `setLocationState` JSDoc now say so.

## 0.32.0 (2026-10-30)

### Fixed: a prefetch held by a `revalidate()` that read the source page no longer shows another page's layout ([#1333](https://github.com/rangojs/rango/pull/1333))

**Before.** A layout whose `revalidate()` compares the page you leave with
the page you go to (`currentParams`, `currentUrl`, `fromRouteName`), such as
a template that shows a category hero on category pages, could show the
wrong copy of itself. A prefetch of `/cart` sent from a product page kept
the layout, which is right for the product page. The prefetch is shared by
every page, so a click on the same link from a category page took the same
answer and kept the category page's layout: the cart rendered under the
category hero, and stayed there on the next navigation. Production's
`"viewport"` default made this likely; development, which prefetches
nothing by default, did not show it.

**Now.** When a `revalidate()` reads the page navigated away from and keeps
the segment, the response is stored for the page that prefetched it
(`x-rsc-prefetch-scope: source`), as an intercept target's already is. A
click from another page prefetches its own answer, or asks the server. A
`revalidate()` that re-renders, or that reads only the destination
(`nextParams`, `nextUrl`, `isAction()`, `toRouteName`), keeps one shared
prefetch.

A prerendered target is covered too: its stored entry runs a held layout's
`revalidate()` only when the params change, so on equal params the kept
layout scopes the prefetch the same way. So does a prerendered page kept on
a search-only change (`/item/1?tab=a` to `/item/1?tab=b`): a click from
`/item/2` no longer shows item 2.

No change in your code. `prefetchKey=":source"` stays for a response that
differs by source in ways the server cannot see; the router now scopes the
`revalidate()`-driven case itself.

### Fixed: `rango generate --runtime` resolves through plugins that set up in `configResolved` ([#1332](https://github.com/rangojs/rango/pull/1332))

**Before.** `rango generate --runtime` forwarded the app's resolver plugins
straight from the unresolved Vite config, so their `config` and
`configResolved` hooks never ran. A resolver that builds its state there,
such as vite-tsconfig-paths, matched nothing, and discovery failed with
`Cannot find module '~routes/shop'`. A plugin with `apply: "build"` was
forwarded into the serve-mode discovery too.

**Now.** `--runtime` resolves the Vite config as `vite dev` would, without
rango() and rsc(), and forwards the resolver plugins from the result. An
alias added by a plugin's `config()` hook resolves, and `apply: "build"`
plugins, string or function form, are left out. `define` and
`resolve.conditions` set from a plugin's `config` hook are still not picked
up (`docs/manifests.md`).

### Added: location state on document responses ([#1334](https://github.com/rangojs/rango/pull/1334))

**Before.** `ctx.setLocationState()` and `redirect(url, { state })` reached
`history.state` only through client navigations and actions. A document
response dropped the state: a `<form action={fn}>` posted without JS (or
before hydration), a payment provider redirecting the shopper back to a
handler, a link from an email.

**Now.** A document response carries it:

- a page load or no-JS form post that renders a page carries the state in
  its bootstrap payload; the client writes it into the entry when it starts,
  and `useLocationState` returns it once the page has hydrated (as it does
  for stored state);
- a document request that redirects carries the state in a one-shot cookie
  (`<stateCookieName>-ls`, `__Host-` on https, `HttpOnly`, `SameSite=Lax`,
  60 seconds) that the target's document request reads and clears, so a
  refresh does not show a flash again. A prefetch or `fetch()` of the target
  (`Sec-Fetch-Dest` other than a browsing context) leaves it to the
  navigation. The cookie holds JSON: give state
  that crosses a document redirect plain JSON data. State over 4000 bytes,
  or that JSON cannot encode, is dropped with a warning;
- such a document, and the redirect carrying the cookie, are sent
  `Cache-Control: private, no-store`; the document cache neither stores nor
  serves them. A `ppr` route keeps its shell: state set by middleware or the
  cookie rides the live payload of a HIT or MISS (no shell holds it), and a
  route whose handler sets state is not captured and renders in full.

```ts
// Works the same for a client action, a no-JS form post and a request from
// outside the app.
path("/checkout/callback", async (ctx) =>
  redirect("/orders/confirmed", { state: [Flash({ text: "Paid" })] }),
);
```

If a handler or middleware calls `setLocationState` on every request, it is
now delivered on document loads too; a `clearOnReload` slot it sets applies
on the load it arrived with. On a `ppr` route, set state from middleware: a
shell HIT runs no handler. Without JS the state reaches no reader (only the
client applies it), and a `no-store` page is kept out of the browser's
back/forward cache. A document redirect from one router to a path another
router on the same origin serves loses its state: each router reads only its
own cookie.

### Docs: one location-state definition keeps only its last write ([#1334](https://github.com/rangojs/rango/pull/1334))

Entries accumulate across definitions, but for one definition the last write
wins: two `setLocationState(Toasts(...))` calls in one response, or
`redirect(url, { state: [Toasts(a), Toasts(b)] })`, deliver only the later
value. The `setLocationState`, `createLocationState` and `redirect` JSDoc and
the `/hooks` `state.md` skill now say so. Write an array once to combine
messages.

## 0.31.0 (2026-10-30)

### Changed: `rango generate` reads a const `createRouter({ basename })` and stops on one it cannot read ([#1324](https://github.com/rangojs/rango/pull/1324))

**Before.** `rango generate` read `basename` only as a string literal. Any
other value, such as `basename: BASE` or `basename: SITE.basename`, was
dropped without a word, so every pattern in `router.named-routes.gen.ts`
lacked the prefix and the `href()` / `reverse()` types disagreed with the
real URLs. `rango generate --runtime` dropped the basename in every case.
`vite dev` and `vite build` were not affected.

**Now.** `rango generate` reads a string literal, a top-level `const` in the
router file, an `export const` imported by name from a relative module, and
`CONST.prop` on a const object literal; `as` and `satisfies` are unwrapped.
When it cannot read the value (`process.env.BASE ?? "/shop"`, a call, a
`let`, a default import), it reports it with the unresolvable-include
diagnostics: plain `rango generate` exits 1 and writes nothing, `--static`
warns and writes the patterns without the prefix, and `--runtime` reads the
real basename. `--runtime` now always applies the basename.

If plain `rango generate` now stops on your router, use a literal or a
top-level const for `basename`, or run it with `--runtime`.

### Fixed: `rango generate --runtime` works on apps with loaders, handles and their own resolver plugins ([#1325](https://github.com/rangojs/rango/pull/1325))

**Before.** `rango generate --runtime` failed with
`Loader is missing $$id` on any app that exports a `createLoader` or
`createHandle`. Its discovery server ran only the RSC plugin, and it kept
only `resolve.alias` from your Vite config, so an app with its own resolver
plugins also failed on their imports.

**Now.** `--runtime` discovers routes on the same server `vite dev` and
`vite build` use, with your config's resolver plugins and its `resolve`,
`define` and `oxc` settings. A router whose gen file does not exist yet no
longer fails the run, and a Vite config that fails to load prints a warning.
Resolver plugins run without their `config` and `configResolved` hooks, so
one that sets itself up there, such as vite-tsconfig-paths, does not resolve
under `--runtime` yet.

No change in your code.

### Fixed: `vite build` writes `clientUrls()` search keys in source order ([#1323](https://github.com/rangojs/rango/pull/1323))

**Before.** For a `clientUrls()` route with a `search` schema, `vite build`
wrote the keys in `router.named-routes.gen.ts` alphabetically and
`rango generate` wrote them in source order, so running one after the other
left a diff in the checked-in file.

**Now.** Both write them in source order. An app whose `clientUrls()` search
keys are not already alphabetical gets a new cache version once on its first
deploy with this release.

No change in your code.

## 0.30.1 (2026-10-28)

### Fixed: per-app cache versions stay the same across build directories with rolldown 1.2.15 ([#1320](https://github.com/rangojs/rango/pull/1320))

**Before.** rolldown 1.2.15, which a fresh install of vite 8.2 or later
resolves to, changed the comment it prints above each module of the server
build, and the per-app cache versions hashed the new comments. Building
unchanged code with `vite build` started from another directory gave every
app a new data and document version, and building it from a checkout at
another path did so for every app with a server component that imports CSS,
so the deploy threw away caches that were still valid. Adding a server action
to one app also changed the versions of the other apps.

**Now.** The same source builds to the same versions in any directory, on
vite 8.0.16 through 8.3.5, and a new action changes only the apps that reach
it. With rolldown 1.2.15, the first deploy with this fix gives every app a new
version once; builds on an earlier rolldown keep their versions.

No change in your code.

## 0.30.0 (2026-10-28)

### Fixed: the URL hooks show the page's URL when an urgent page ends a hold ([#1316](https://github.com/rangojs/rango/pull/1316))

**Before.** While React held a `transition()` page, an urgent commit to the
URL it held (a `transition={false}` link, a `prefetch: false` fill whose
answer changed the tree) showed the new page for one screen with
`usePathname()`, `useParams()`, `useSearchParams()` and `useSegments()`
selectors still reading the page being left.

**Now.** Every reader shows the new page's URL on its first screen. Each such
reader renders once more on that page, and React bails out of it.

No change in your code.

### Changed: `renderRoute`'s `navigate()` shows its page while React holds one, without `act()` ([#1313](https://github.com/rangojs/rango/pull/1313))

**Before.** While React held a `transition()` page, a `router.navigate()`
that committed urgently (`transition: false`, or with `streamUntil`) kept
the old page on screen, and React printed "A component suspended inside an
`act` scope", unless the test wrapped the call in
`await act(async () => { ... })`.

**Now.** `await router.navigate(...)` shows its page with or without `act()`,
and React prints no warning. A `<Link>` click over a held page still goes
inside `await act(async () => { ... })`.

### Changed: `useAction()` keeps a call's result and error until the action's next call ([#1314](https://github.com/rangojs/rango/pull/1314))

**Before.** `result`, `error` and `revalidationError` cleared about 100 ms
after the call settled. A form that rendered `useAction(save).error.message`
showed the message for a blink, and a "Saved" line rendered from `result`
vanished on its own, on a `transition()` page even before the page the
action refreshed had shown. A component that mounted after the call settled
read nothing. To keep a value, you copied it into local state from an
effect.

**Now.** The call's state (`result`, `error`, `revalidationError`, and its
`payload` and `actionId`) stays until the same action is called again: past
the settle, through navigations and Back/Forward, and in every reader, one
that mounts later included. The next call reads `loading` with no `result`,
`error` or `revalidationError`, then its own. A call that settles after a
later call of the same action started still changes nothing the hook
reports, and a latest call that was aborted still reads `idle` with nothing.
A string id (`useAction("save")`) reads the latest call of any action with
that export name, settled or not. A document load starts with nothing. The
router keeps one settled call per action.

If you copied `result` or `error` into local state to keep it, you can read
the hook directly. To clear a message before the next call, keep a
dismissed flag in your component.

## 0.29.0 (2026-10-27)

### Fixed: a second click over a held page no longer waits on a breadcrumb's pending content ([#1311](https://github.com/rangojs/rango/pull/1311))

**Before.** On a `transition()` route, clicking a second link before the
first page showed could keep the old page on screen until a handle value's
promise content resolved: a breadcrumb whose `content` is read with `use()` in
a `<Suspense>` that was already revealed. The new page was ready, and the
screen stayed on the old one for seconds.

**Now.** A handle value that changes while React holds a page no longer holds
that page: every handle value for a page React holds in a transition, its own
included, is applied right after that page commits. A crumb's pending content
waits in its own boundary and the page shows when its response arrives.
Without view transitions the values land before paint. With view transitions,
the transition captures the page being left's crumb and title, never the
clicked-through page's any more, and the new values apply right after.

Unchanged: `useSegments()`'s path and location still commit with their page.
A page that commits at once gets its handle values in its commit, and late values
(`push(promise)`, streaming) still arrive when they settle.

No change in your code.

### Fixed: `useNavigation()` readers agree while React holds a page ([#1310](https://github.com/rangojs/rango/pull/1310))

**Before.** On a `transition()` route, React holds the next page until it is
ready. A progress bar reading `useNavigation((n) => n.isStreaming)` dropped
when the response stream ended, while a status line reading the full
`useNavigation()` kept `isStreaming: true` and `"loading"` over the same old
page until the new one showed. Which one you got depended on whether the
reader happened to have a value React had not committed yet. A page that
ended the hold urgently (a Back to a page without `transition()`, a link with
`transition={false}`) could show with a selector still reading the held
page's `"loading"` or location.

**Now.** While React holds a page, every field commits by one rule, for every
`useNavigation()` reader mounted before the page was handed over, through a
selector or the full state: work that starts shows at once (`"loading"`,
`isStreaming` and `isNavigating` turning `true`, a newer click's
`pendingUrl`), and what settles commits with the page (`"idle"`, `false`, a
`null` `pendingUrl`). A page that ends the hold urgently shows with its own
values in every `useNavigation()` reader.

Two readers still differ. A `useNavigation()` reader that mounts while the
page is held reads the live values, the destination's. And when a page ends
the hold urgently, `usePathname()` can read the path of the page being left
on that page's first screen, until React finishes the render of the page it
held.

No change in your code.

### Fixed: an earlier action's background revalidation keeps the error boundary a later action shows ([#1303](https://github.com/rangojs/rango/pull/1303))

**Before.** The user fires a slow action on one page and moves to another
before it lands. Its response is not shown, so the page on screen gets one
background revalidation once the last action in flight ends. On that page the
user fires a second action, which throws into the page's `errorBoundary()`.
The boundary showed, and about one round trip later the revalidation brought
the page back over it: the error vanished without explanation, though the
second action's `await` rejected.

**Now.** The revalidation keeps the boundary on screen, as the same node: its
`<Suspense>` content keeps streaming, and the handle values it pushed stay.
Every layout, slot and loader above the boundary re-renders with the earlier
action's write, as a revalidation that holds nothing does, whatever their
`revalidate()` decides for the second action. Nothing at or below the
boundary runs. When nothing is above it (the router's default error boundary
at the root), no request is sent. A navigation's error boundary (a handler
that threw on a GET) is a read, and the revalidation re-renders it as before.

A link to a page whose history entry shows an action's error boundary now
renders the page again, from that page or another one. So does a link from
another page to a page whose GET failed into a boundary. Before, either could
serve the entry's cached copy and show the old error.

After an action's boundary shows, the next link from the page re-runs what is
at or below the boundary: the route or layout it replaced, their loaders and
everything under them, so they show data read after the write. Before, the page kept holding them, so a link
could show a loader at the boundary with its data from before the action.
Under the router's default error boundary at the root, a link re-renders the
whole page; before, it kept every layout loader's data from before the
action.

No change in your code.

### Fixed: Back, Forward and another tab's action keep the error boundary an action shows ([#1306](https://github.com/rangojs/rango/pull/1306))

**Before.** An action threw into the page's `errorBoundary()`, and the user
followed a link away, then went Back. The boundary came back from the history
cache, and about one round trip later the page's background revalidation
rendered the page over it. When the entry was not revalidated (the action
called `keepClientCache()`), the boundary stayed, but a link to the page
itself left the error on screen. In another tab, any action made this tab
refresh, and the refresh rendered the page over the boundary.

**Now.** Back and Forward keep the boundary on screen, as the same node. The
revalidation re-renders every layout, slot and loader above it with what was
written since, and nothing at or below it. Another tab's action refreshes
the page the same way. A link to the page renders it again. A
`router.refresh()` your code calls still renders the whole page, the
boundary included, and a navigation's error boundary (a handler that threw on
a GET) is re-rendered as before.

No change in your code.

### Fixed: `onError` reports `duration`, `env`, an intercept's slot and a streamed handler's `isPartial` ([#1304](https://github.com/rangojs/rango/pull/1304))

- `duration` was never set. It is now the time from the request's start to
  the error, `dispatch()` from `@rangojs/router/testing` included. A
  `background` error counts from the start of the request that started it.
- `env` was unset on an error the segment walk catches (a route, layout or
  slot handler that throws). It is now the request's `env`.
- An intercept handler's error reported the layout that declares the
  intercept (`segmentType: "layout"`, its `segmentId`). It now reports the
  intercept's slot (`segmentType: "parallel"`, `segmentId` ending in the
  slot name), as a streamed intercept handler already did. The error
  boundary's fallback and the `handler.error` telemetry event receive the
  same `segmentType` and `segmentId`.
- A streamed (`loading()`) handler's rejection on a navigation reported
  `isPartial` unset. It now reports `true`, as a handler that throws before it
  returns does.

### Fixed: `onError` names a parallel slot or orphan layout that throws, not the entry that owns it ([#1305](https://github.com/rangojs/rango/pull/1305))

**Before.** A parallel slot handler that threw (with no `loading()`, or before
it streamed under one), or a routeless (orphan) layout's handler that threw,
reached `onError` as an error of the layout or route that owns it: that
entry's `segmentType` and `segmentId`. A slot's rejection under `loading()`
reported the slot, so one slot showed up under two identities.

**Now.** Both report the segment that threw: `segmentType: "parallel"` and the
slot's id, or the orphan layout's id. The owning entry's error boundary still
renders the fallback in the same place, and its fallback receives the same
`segmentType` and `segmentId`. No change in your code.

### Fixed: `useAction()` follows the latest call when an earlier call returns after it ([#1309](https://github.com/rangojs/rango/pull/1309))

**Before.** With the same action called twice and the later call returning
first, `useAction()` went back to the earlier call, which was still running:
an AddToCart button showed "Adding…" again, never showed the later call's
result, and ended on the earlier call's result.

**Now.** The hook reports the last call to start. It shows that call's result
when it returns, and an earlier call that settles afterwards changes nothing
the hook reports, a result or an error alike (its revalidation still
re-renders the page, and an error-boundary response still replaces it). A
latest call that was aborted reports `idle` with nothing, never an earlier
call. A string id (`useAction("addToCart")`) follows the latest call of any
action with that export name; a function or a full id follows the latest call
of that action. The hook tracks one call at a time, so a reader that filters
on `payload` cannot track an earlier call once a later one starts.

### Fixed: a server action during a held navigation leaves the page its transition types ([#1309](https://github.com/rangojs/rango/pull/1309))

**Before.** With `transition()` and a view transition, a `useAction()` state
change while React held the next page (a Save pressed during the wait)
committed in a transition of its own and took the page's transition types,
so a `<ViewTransition>` keyed by `push` did not animate the page.

**Now.** `useAction()` sets every state urgently, and `useLinkStatus()`
sets `pending` urgently and ends it with the page; neither starts a
transition of its own, so the page's commit carries its types. A
`useAction()` value never waits for the page.

### Fixed: `useNavigation()` reaches `idle` with the page React holds ([#1309](https://github.com/rangojs/rango/pull/1309))

**Before.** On a `transition()` route, a filter UI that reads
`useSearchParams()` and `useNavigation()` (#1164) removes a chip; React holds
the new page while its data loads. If a server action settled during that
wait, or a newer navigation ended with no page (an external redirect, a
blocked redirect payload, a reload), `useNavigation()` committed `idle` while
the old page and its search were still on screen, and the removed chip came
back until the new page arrived.

**Now.** While React holds a page, `idle` arrives with that page. The same
holds for an action's revalidated content: the `idle` that ends an action
arrives with it. A newer navigation that fails shows the error screen, and
`idle` arrives with it; while a `<form action>` is still pending, React holds
that error screen until the action ends, and `state` reads `"loading"` until
then. Work that starts during the wait still shows at once: a newer click's
`"loading"` and `pendingUrl`, also while an action is in flight.
`useLinkStatus()` answers for its own link: a link whose navigation is
aborted ends its `pending` at once, while `useNavigation()` keeps `"loading"`
until a tree React holds for another flow lands.

No change in your code.

### Fixed: `useNavigation().location` stays the page on screen when a second click goes out ([#1309](https://github.com/rangojs/rango/pull/1309))

**Before.** Click a link to item 2 on a `transition()` route; React holds item
2's page while its data loads. Click item 3 during the wait: the full
`useNavigation()` state showed `pendingUrl` item 3 and `location` item 2,
while item 1 was still on screen. If item 3's page replaced item 2's first,
item 2 never showed, yet `location` had named it.

**Now.** `location` is the page on screen until the next page shows, and
`pendingUrl` is the page being fetched. The second click shows `"loading"`
and its `pendingUrl` at once and keeps `location` on item 1. `location` moves
to item 2 only if item 2's page shows, and to item 3 with item 3's page. A
selector that reads only `location.href` already behaved this way.

No change in your code.

### Changed: `renderRoute` restores the page on back/forward, and `navigate()` takes `streamUntil` ([#1310](https://github.com/rangojs/rango/pull/1310))

**Before.** `renderRoute` kept the tree on one page. A `popstate` after
`router.navigate(url, { state })`, such as `window.history.back()`, left the
destination on screen and only handed readers the entry's location state. A
navigation had no response stream, so `useNavigation().isStreaming` stayed
`false`.

**Now.** A back/forward onto the entry `renderRoute` mounted, or one a
`navigate()` wrote, restores that entry's page with its params, location
state and handle values, as production's history-cache restore does;
`transition({ when })` decides it as kind `"pop"`. An entry the test writes
over with `history.replaceState()` restores nothing: readers take it as
history holds it, as before. A stale entry's revalidation and a restore that
fetches stay at e2e.

`navigate(url, { streamUntil })` keeps the navigation's response stream open
past the commit until the promise settles, or until a newer navigation aborts
it, as in production:

```tsx
const tail = deferred<void>();
await router.navigate("/items/2", { streamUntil: tail.promise });
// useNavigation(): "idle", isStreaming true
await act(async () => tail.resolve());
// useNavigation(): "idle", isStreaming false
```

A test that went back after a `navigate()` with `state` and expected the
destination to stay on screen now sees the page it went back to. A test that
only checks the entry's location state writes it with
`history.replaceState(entry, "")` before the `popstate`.

A navigation started while React holds a page goes inside
`await act(async () => { ... })`. A synchronous `act()` drops React's retry
of the held page, and an urgent commit after it never renders.

### Added: `onError` marks an error from a background refresh with `background: true` ([#1304](https://github.com/rangojs/rango/pull/1304))

**Before.** A stale `cache()` record, document cache entry, PPR shell,
`"use cache"` function or cached loader is served stale and refreshed beside
the request. An error in that refresh reached `onError` like the visitor's
own: the same `request`, `url` and `phase`, and `handledByBoundary: true` for
a fallback no one saw. An error tracker counted a refresh that failed behind a
page that rendered fine as a failed page view. A PPR route whose recapture
failed reported the same handler error a visitor's own render would.

**Now.** `OnErrorContext.background` is `true` for an error from work whose
output goes only to a cache: a stale record's refresh, the write of a
navigation that kept a layout mounted, a stale document's re-run, a shell
capture, a stale `"use cache"` function's or cached loader's refresh. The
refresh's own failure, reported with `phase: "cache"`, carries it too.
`handledByBoundary` is `false` on such an error: the failed render is not
stored, and the stale entry keeps serving. Every other error leaves
`background` unset and reports as before, a `router.prerender()` warm's own
render included.

An error object both the visitor's render and a refresh reach, such as a
memoized rejection, is now reported by each. Before, whichever reported first
took the place of the other, so a refresh's report could stand in for the
visitor's.

```ts
createRouter({
  onError: ({ error, background }) => {
    errorTracker.capture(error, { level: background ? "warning" : "error" });
  },
});
```

### Added: `useNavigation().isNavigating` is typed ([#1309](https://github.com/rangojs/rango/pull/1309))

**Before.** `useNavigation()` always returned `isNavigating`, but
`NavigationState` did not declare it, so `useNavigation((n) => n.isNavigating)`
failed to typecheck. The docs said `state` reads `"loading"` during a
navigation; it also reads `"loading"` while a server action runs, so a
progress bar driven by `state` ran on every action.

**Now.** `isNavigating` is part of `NavigationState`: `true` only while a
navigation is in flight. Drive a navigation progress bar from it, and an
action spinner from `state`. The values are unchanged.

```tsx
const isNavigating = useNavigation((n) => n.isNavigating);
```

### Changed: `useLinkStatus()` stays pending until the page shows ([#1309](https://github.com/rangojs/rango/pull/1309))

**Before.** A link's `pending` ended when the response started streaming.
Under `transition()`, React then held the page being left for the rest of the
wait, with the spinner already gone. Through a server redirect, the clicked
link's spinner ended before the redirect was read.

**Now.** `pending` is `true` from the click's notification until the commit
that shows the destination: its `loading()` skeleton, or under
`transition()` the page itself, which React holds until it is ready.
Through a server redirect the clicked link stays pending until the target
page commits. A newer navigation or an abort ends it at once, and a failure
ends it with the error. Like `useNavigation()`, a change commits in the lane
of the notification that carries it: one that another flow's commit flushes
inside its transition (a server action's, handed to React in the click's
task) commits with that commit, so in that narrow case the spinner shows,
or a newer click or an abort ends it, when that commit lands. `useNavigation().pendingUrl` is unchanged: it still
turns `null` when the response arrives, so while the response streams a
link reads `pending` and `pendingUrl` is `null`. `renderRoute` does the
same: `pending` is held with a `transition` navigate()'s commit.

## 0.28.0 (2026-10-25)

### Fixed: a rewritten request's telemetry events carry one `requestId` ([#1269](https://github.com/rangojs/rango/pull/1269))

**Before.** With `createRouter({ telemetry })` and no request-id header
(`x-rsc-router-request-id`, `x-request-id` or `cf-ray`), a request that
middleware rewrote with `throw rewrite()` reported two generated ids. The
rewritten pass's events (`request.start`, `loader.*`, `cache.decision`,
`request.end`) carried one, and a stream-idle `request.timeout` another, so a
sink that groups events by `requestId` could not tie the timeout to the
request it cut off. `dispatch()` from `@rangojs/router/testing` already
reported one id for a rewritten request, so the testing primitive and
`router.fetch` disagreed.

**Now.** Every event of a rewritten request, through any number of rewrites,
carries the visitor's id, in `router.fetch` and `dispatch()` alike. A request
that sends a request-id header reports that header's value, as before. No
change in your code.

### Fixed: a no-JS form post's telemetry events carry one `requestId` ([#1274](https://github.com/rangojs/rango/pull/1274))

**Before.** With `createRouter({ telemetry })` and no request-id header, the
re-render after a no-JS form post (progressive enhancement), rewritten or not,
reported its own generated id on `request.start`, `loader.*`,
`cache.decision` and `request.end`, while a stream-idle `request.timeout`
carried the visitor's id. A sink that groups events by `requestId` saw two
requests.

**Now.** The re-render's events carry the visitor's id, the one the
`request.timeout` carries. A request that sends a request-id header reports
that header's value, as before. No change in your code.

### Fixed: a PPR shell capture sends no telemetry events ([#1276](https://github.com/rangojs/rango/pull/1276))

**Before.** With `createRouter({ telemetry })`, a document request or a
navigation that missed a `ppr` route's shell started a background capture,
and the capture sent the sink its own `loader.*` events. A live loader, which
the capture holds back, reported a `loader.start` with no `loader.end`. An
`ssr: false` loader, which runs in the capture, reported its `loader.start`
and `loader.end` a second time, and a `loader.error` when it failed only
there. On a navigation these events carried the id of a request the capture
builds, so a sink that groups events by `requestId` saw a second request. A
handle pushed after handle collection completed also reported its
`handler.error` twice, once from the visitor's render and once from the
capture.

**Now.** The capture sends nothing to the sink, as its `request.*`,
`cache.decision`, `revalidation.decision` and other `handler.error` events
already did not. The visitor's request reports its own `loader.*` and
`handler.error` events once, under one id. `onError` is unchanged. No change
in your code.

### Fixed: a stale `cache()` HIT's background refresh sets no fresh-reads cookie on the visitor's response ([#1259](https://github.com/rangojs/rango/pull/1259))

**Before.** With `CFCacheStore` or `VercelCacheStore`, a handler under a
stale `cache()` entry that called `revalidateTag()` or `updateTag()` during
the background refresh could set the fresh-reads cookie
(`rango-state-fresh` by default) on the response of the visitor whose request
served the stale entry. It did whenever that response's cookies were merged
after the refresh reached the call, for example from a global middleware that
awaits work after `next()` and returns the response. The visitor mutated
nothing, yet the response carried a `Set-Cookie`, which the document cache
does not store, and the visitor's next requests skipped the stores' isolate
memos for a few seconds. Once the response was sent, the same call printed a
development warning blaming a streaming loader or render.

**Now.** The refresh's invalidation still runs, but sets no cookie and prints
no warning, as the refresh's other response writes already reach nothing. No
change in your code.

### Fixed: a stale `"use cache"` entry's, cached loader's or document cache entry's background refresh sets no fresh-reads cookie on the visitor's response ([#1264](https://github.com/rangojs/rango/pull/1264))

**Before.** With `CFCacheStore` or `VercelCacheStore`, a `"use cache"`
function, or a loader bound with its own `cache()`, that called
`revalidateTag()` or `updateTag()` while it refreshed a stale entry in the
background could set the fresh-reads cookie (`rango-state-fresh` by default)
on the response of the visitor whose request served the stale entry, as the
stale `cache()` refresh above could. So could a route handler, middleware or
render that called it while `createDocumentCacheMiddleware()` re-ran a stale
page in the background. There the re-run's own response carried the cookie
too, so the document cache did not store the refreshed page, and later
requests kept getting the stale one. Each refresh runs on that visitor's
request context. Once the response was sent, the same call printed the
development warning blaming a streaming loader or render.

**Now.** The refresh's invalidation still runs, but sets no cookie, prints no
warning, and no longer keeps the refreshed page out of the document cache. An
invalidation the request itself makes (in a server action, or in a route
handler, middleware or render outside a background refresh) sets the cookie
as before. No change in your code.

### Fixed: a stale document cache entry's background re-run no longer writes cookies or headers on the visitor's response ([#1267](https://github.com/rangojs/rango/pull/1267))

**Before.** When `createDocumentCacheMiddleware()` served a stale entry, it
re-ran the page in the background on the visitor's own request context. A
cookie (`cookies().set()`) that middleware, a route handler or the render
wrote in that re-run, or a header that a route handler or route middleware
wrote (`ctx.headers.set()`, `ctx.header()`) and the stored entry lacks, could
reach the visitor's `STALE` response, for example when a global middleware
above the cache awaited work after `next()` and then returned the response:
the visitor got `Set-Cookie` and headers from a render whose body they never
received. The other way round, a cookie that middleware set on the visitor's
response after `next()` could land on the re-run's response, and the document
cache, which stores no response with a `Set-Cookie`, then kept the refreshed
page out, so later requests kept getting the stale one.

**Now.** The re-run writes to a response of its own. It starts from what
middleware ahead of the cache wrote to the response before `next()`, as a
cache miss does, and is stored by the same rules: its headers are kept with
the entry, and a cookie it sets keeps the refreshed page out of the cache. The
visitor's `STALE` response carries the stored entry and the visitor's own
writes. An `invalidateClientCache()` in the re-run rotates no client's state
cookie, as in a stale `cache()` refresh. A loader that middleware ahead of
the cache started through `getRequestContext().use()` runs again in the
re-run, as after a rewrite: its side effects happen twice per stale hit, and
if it reads the route's params, the refreshed page holds them where a cache
miss reuses the run that started before the match. No change in your code.

### Fixed: global middleware keeps the `STALE` response while a stale document cache entry re-runs ([#1278](https://github.com/rangojs/rango/pull/1278))

**Before.** On a stale hit, `createDocumentCacheMiddleware()` returns the
stored entry and re-runs the rest of the middleware chain in the background
through its `next()`. That re-run shared the response the visitor's chain
held, so when a global middleware's post-`next()` work outlasted the re-run:

- A global middleware ahead of the cache that returns nothing after
  `await next()` answered with the re-run's response, whose body the cache had
  already read into the store: the request failed with
  `TypeError: Body is unusable: Body has already been read`.
- A header that middleware ahead of the cache set after `next()`
  (`ctx.header()`, `ctx.headers`) went to the re-run's response, not the
  visitor's.
- A header that a global middleware after the cache set before `next()`, past
  an `await`, landed on the visitor's `STALE` response instead of the
  refreshed entry.
- The re-run's `handler-classify` entry reached the visitor's
  `Server-Timing`.

**Now.** The re-run builds its own response. The middleware ahead of the
cache sees the `STALE` response after `next()`, writes land on it, and the
re-run's headers go to the refreshed entry. No change in your code.

### Fixed: a middleware that answers while its `next()` still runs keeps its answer ([#1278](https://github.com/rangojs/rango/pull/1278))

**Before.** A middleware that settled while the `next()` it called was still
running shared its response with the render it abandoned. It may have
returned or thrown its own `Response`, thrown an error, or thrown or returned
a `rewrite()`, which after `next()` is an error. Examples are a timeout
fallback (`Promise.race([next(), timeout])`), a fire-and-forget `next()`, and
a throw that a middleware ahead catches. When a middleware ahead was still
working after `next()` once that render finished, the outcome depended on
timing:

- A middleware ahead that returns nothing after `await next()` could answer
  with the abandoned render's page instead of the fallback, or instead of the
  fallback it answered a caught error with.
- A header that a middleware ahead set after `next()` could land on the
  abandoned render's response and be lost.

```ts
const timeoutFallback: Middleware = (ctx, next) =>
  Promise.race([
    next(),
    new Promise<Response>((resolve) =>
      setTimeout(
        () => resolve(new Response("Try again", { status: 503 })),
        2000,
      ),
    ),
  ]);
```

**Now.** The middleware ahead get what the middleware settled with: its
`Response`, which they see after `next()` and write on, or its error, which
they can catch and answer with a fallback. The abandoned render builds its
own response, which nothing serves. A middleware that waits for its `next()`
behaves as before. No change in your code.

### Fixed: a stale `cache()` record a PPR shell recapture reads refreshes under `cache()` rules ([#1263](https://github.com/rangojs/rango/pull/1263))

**Before.** When a `ppr` route's shell capture read a stale `cache()` record,
the background refresh it started rendered under the capture's guard instead
of the `cache()` rules. A loader that a cached handler awaits may read
`headers()` or `cookies()` under `cache()`, but in that refresh the read threw,
the refresh failed with `[RSC] Handler error … cannot be called while
capturing a shared shell`, and the record was not rewritten. A document served
from the shell does not read the record; its recapture does. So each
recapture replayed the stale record, and the page showed the old content
until the record expired or a request outside the shell refreshed it.

**Now.** The refresh renders as any other background refresh of the record,
under `cache()` rules, and the next recapture replays the refreshed record.
The capture itself still refuses those reads. No change in your code.

### Fixed: a cached handler's `ctx.dynamic()` in a background refresh no longer refuses the PPR shell capture that started it ([#1265](https://github.com/rangojs/rango/pull/1265))

**Before.** When a `ppr` route's shell capture read a stale `cache()` record,
the background refresh it started re-ran the cached handler, and a
`ctx.dynamic()` call there refused the capture, with the warning
`Shell capture … was refused: ctx.dynamic() was called while capturing the
shared shell`. The capture had not run that handler: it replayed the record,
as a fresh `cache()` HIT does, and a fresh HIT's capture is stored. So the
route kept its old shell, or had none and served each request as a MISS, for
as long as its recaptures read the record stale: with `cache({ ttl: 0 })`
until the shell expired, otherwise until a recapture found the record
refreshed.

**Now.** The refresh's `ctx.dynamic()` reaches neither the capture nor the
visitor's request; it renders the record only. A recapture over a stale
record stores the shell as one over a fresh record does. `ctx.dynamic()` in
the capture's own render still refuses it. No change in your code.

### Fixed: a `"use cache"` function that takes `getRequestContext()` no longer fails writes outside its body ([#1268](https://github.com/rangojs/rango/pull/1268))

**Before.** A `"use cache"` function called with the request context
(`getRequestContext()`) as an argument marked that context while its body ran
on a miss. The request context's writers check that mark: `set()`,
`header()`, `setCookie()`, `deleteCookie()`, `setStatus()`, `onResponse()`,
`setLocationState()`, `cookies().set()` and `.delete()`, and a handler's
`ctx.setTheme()` and `ctx.setLocationState()`. So a write from code running
beside the body threw `ctx.set() cannot be called inside a "use cache"
function`. That included the PPR shell capture and the stale `cache()`
record's background refresh the request started, whose writes check the
request's context: the refresh failed and the record stayed stale, and the
capture rendered the route's error boundary and stored it as the shell every
later visitor got. A capture or a HIT tail that passed its own context did
not check the mark, so the same code threw on a MISS only.

**Now.** The request context is not marked as an argument, as it already was
not when the body reached it through `getRequestContext()`. A write made in
the body's own async chain still throws, on every pass. A handler or
middleware `ctx` argument keeps its mark. No change in your code.

### Fixed: a `cache()` route whose handler reads its own loader shows the loader's handle values once ([#1266](https://github.com/rangojs/rango/pull/1266))

**Before.** Under `cache({ ttl, swr })`, a route or layout handler that
awaited its own loader, declared with `loader()` (`await ctx.use(ProductLoader)`),
showed that loader's handle values twice on every cache HIT after a stale
HIT's background refresh rewrote the record: duplicated breadcrumbs, meta
tags or any other `useHandle` value the loader pushes. The refresh skips
loaders, so the handler's read ran the loader as a handler-invoked loader,
and the record kept its pushes; each HIT then replayed them and the loader's
live run pushed them again. On a client-side navigation that kept the layout
mounted, the record written for the navigation already held them, so the
first HIT showed them twice. The refresh also ran such a loader's body
instead of reading its own `cache()`. And a layout declared inside a route
that owns loaders had its handler's handle values filed under the route by
the refresh, and by the build of a `Prerender` route, so after either they
came in another order than on a live render.

**Now.** The refresh starts a loader the handler reads as the route declares
it, its own `cache()` included, as the first render does, so the record holds
what that render's record holds and every HIT shows the values once. Loaders
no handler reads still do not run in the refresh. Because such a loader's
own `cache()` is read again, the refreshed record also carries that
`cache()`'s tags, as the first render's does, so invalidating one of them
evicts the route record as well; before, the refreshed record lost them. The
refresh and the `Prerender` build file a layout's handle values under that
layout, as a live render does. No change in your code.

### Fixed: a PPR shell capture whose handler fails stores no error page as the shell ([#1272](https://github.com/rangojs/rango/pull/1272))

**Before.** A `ppr` route's background shell capture runs the route's
handlers again. When a route, layout or parallel slot handler threw (or threw
`notFound()`) during the capture only, while the visitor's render of the same
request succeeded, for example because an upstream failed for a moment, the
capture stored the boundary that caught it as the shell: a declared
`errorBoundary()` or `notFoundBoundary()`, or the default error page. Every
later document request was a HIT that served that page with a 200 until the
shell expired or a recapture replaced it, and client navigations replayed it
the same way.

**Now.** The capture stores nothing and reports the failure through
`onError`, and the route keeps serving MISSes; the next capture after the
key's backoff stores the healthy page. A stale shell whose recapture fails
this way keeps serving until its `ttl` + `swr` ends (a build-time shell,
until a recapture stores), as a failed `cache()` refresh does, and the
recaptures log and call `onError` once per backoff window: when you delete a
page, invalidate its tag. A render that fails for the visitor too was never
captured, and still is not. No change in your code.

### Fixed: a `cache()` route's background re-render runs no intercept loader that nothing reads ([#1273](https://github.com/rangojs/rango/pull/1273))

**Before.** With an intercept open, the background re-render that writes a
`cache()` record ran every loader the intercept declares with `loader()`: the refresh a stale HIT starts under
`cache({ ttl, swr })`, and the re-render that writes the record of a
client-side navigation that kept the layout mounted. The record never holds a
loader's value or its handle values, so each of those runs was thrown away:
one more call to your backend per re-render, its side effects again, and a
failing loader reported to `onError` a second time.

**Now.** The re-render runs only the intercept loaders its handler reads
with `ctx.use()`, as it already did for the route's own loaders, and starts
each as the intercept declares it. The record, its handle values and its tags
are unchanged, and a loader the intercept's handler reads still shows its
handle values once. The re-render no longer emits `loader.start`,
`loader.end`, `loader.error` or `revalidation.decision` telemetry for those
intercept loaders, and an intercept loader with its own `cache()` is refreshed
by its next live read rather than by the re-render, as the route's own loaders
already are. No change in your code.

### Fixed: a `cache()` route's background re-render under an intercept no longer runs the intercepted route's handler ([#1277](https://github.com/rangojs/rango/pull/1277))

**Before.** With an intercept open over a route under `cache()`, the
background re-render that writes the intercept's record (the refresh a stale
HIT starts under `cache({ ttl, swr })`, and the re-render that writes the
record of a client-side navigation that kept the layout mounted) also rendered
the intercepted route's own page, which a render under an intercept skips. Its
handler, and any loader it reads, ran on every such re-render. The record
stored that page, so every HIT from it sent the page's payload, which the
browser never shows. The record also carried the page's `cacheTag()`s, which
a record the visitor's own render wrote does not, so `revalidateTag()` on one
of them evicted the intercept's record only when a re-render had written it.

**Now.** The re-render skips the intercepted route's page as the visitor's
render does and writes the record a MISS writes: the record and its HITs no
longer carry the route's page or its tags. What the intercept shows, and the
page under it, are unchanged. No change in your code.

### Fixed: `onError` reports `isPartial: true` for an error in the background re-render a navigation starts ([#1281](https://github.com/rangojs/rango/pull/1281))

**Before.** When a handler threw in the background re-render of a `cache()`
record (the refresh a stale HIT starts under `cache({ ttl, swr })`, and the
re-render that writes the record of a client-side navigation that kept the
layout mounted), `onError` received `isPartial` unset, even when a client
navigation, an intercept included, started the re-render. The same error in
the navigation's own render reports `isPartial: true`, so an `onError` that
tells navigation failures from document failures filed these as document
failures.

**Now.** The errors the re-render's segment walk catches (a handler that
throws) carry the `isPartial` of the request that started it, as that
request's own render reports it: `true` for a client navigation, unset for a
document request. A streamed (`loading()`) handler's rejection still reports
it unset, as it does in the navigation's own render. No change in your code.

### Fixed: an intercept handler that throws in a `cache()` record's background re-render reaches `onError` ([#1281](https://github.com/rangojs/rango/pull/1281))

**Before.** When an intercept's own handler threw only in the background
re-render of its `cache()` record (the refresh a stale HIT starts, or the
write of a navigation that kept the layout mounted), the re-render failed and
wrote nothing, as intended, but neither `onError` nor the `handler.error`
telemetry event heard of it. The same throw in a route or layout handler, or
in the intercept's own handler on a navigation, is reported.

**Now.** It is reported as on a navigation (`phase: "handler"`,
`isPartial: true`), and the re-render still writes nothing, so the stale
record keeps serving. No change in your code.

### Fixed: a `"use cache"` function that returns a server component reading `cookies()` or `headers()` no longer serves one visitor's value to the next ([#1271](https://github.com/rangojs/rango/pull/1271))

**Before.** A server component that a `"use cache"` function returns renders
when the value is stored. That render ran outside the guard that makes
`cookies()` and `headers()` throw inside a cached function, so the read went
through: the entry stored the first visitor's value, and every later request
was served it until the entry expired. A stale entry's background refresh
stored the value of the visitor whose request triggered it. A write through a
`ctx` the component received (`ctx.set()`, `ctx.headers.set()`) was not
refused there either, and was lost on a hit.

```tsx
async function Session() {
  const user = cookies().get("session")?.value;
  return <span>{user}</span>;
}

async function Account() {
  "use cache";
  return <Session />; // stored with the first visitor's session
}
```

**After.** What the function returns is encoded once, inside its guard, on a
miss and on a refresh, and a miss renders the decoded copy of it, as a hit
does. Every read and write the guard refuses in the function body is refused
in the returned tree too, with the same error: `cookies()`, `headers()`,
`ctx.request.headers`, a `{ cache: false }` `ctx.get()`, the theme reads,
`ctx.rewrittenFrom`, a loader the tree reads whose run made one of those
reads, and the `ctx` writers. A refused read fails the request as the same
read in the body does: at the value's root the call throws, and below the
root that part renders as an error, to its nearest error boundary. Nothing is
stored, the refusal is logged and goes to `onError` (phase `"cache"`,
category `cache-write`, or `stale-revalidation` for a refresh), and a stale
entry keeps serving. A read behind state the page's render could reach
before the encode did, such as a `React.lazy` or a memoizing thenable created
in the function, is refused the same way; rendering the value twice had let it
through.

One case is not covered yet: a handle value the function pushes with
`ctx.use(Handle)` that holds a lazy component or a memoized promise. A handle
value that reads the request directly is refused and not stored, but a cached
function should not push lazy state that reads the request.

Server components that read only their props, client components, and nested
`"use cache"` calls and `cacheTag()` in the returned tree work as before. A
value Flight cannot encode (a function, a class instance) in the data the
function returns is not stored and returns the live value, as before; one
inside a promise in that data now rejects that promise, as it would on a hit.
A miss now returns a copy of the value, as a hit always did, and returns once
the copy's root has arrived: a server component at the root of the value
renders before the call resolves, not in the page's render. Any other write
a miss skips (a component in the value that throws) is now logged too, as a
refresh's already was.

If your app returns such a component, read the value outside the cached
function and pass it in (it becomes part of the key), or render the component
outside the cached function:

```tsx
async function Account(user: string | undefined) {
  "use cache";
  return <span>{user}</span>;
}

// in the handler
<div>{await Account(cookies().get("session")?.value)}</div>;
```

### Fixed: a `cache()` HIT under an intercept runs the intercept's loaders, not the intercepted route's ([#1282](https://github.com/rangojs/rango/pull/1282))

**Before.** With an intercept open over a route under `cache()`, a HIT of the
intercept's record also ran the loaders the intercepted route declares, which
the MISS skips with the route's page. A route loader that nothing under the
intercept reads ran on every HIT: one more call to your backend, its side
effects, and its `onError` report. Its segment was listed in the response. A
loader that the route and the intercept both declare ran once, as the
route's, so the handle values it pushes (a breadcrumb read with `useHandle`)
showed on the MISS and were missing on every HIT. The intercept variant a
`Prerender()` route bakes was served the same way.

**Now.** A HIT runs only the intercept's loaders, as the MISS does: it shows
every handle value the MISS shows, and the route's loaders neither run nor
appear in the response. No change in your code.

### Fixed: a `cache()` HIT lists a segment's handle values in the order the first render does ([#1286](https://github.com/rangojs/rango/pull/1286))

**Before.** Under `cache()`, where a route's, a layout's or an intercept's
handler and its loaders both push to a handle (a breadcrumb read with
`useHandle`), every HIT listed the loader's value after the handler's, while
the render that wrote the record listed a value the loader pushed before its
first `await` ahead of the handler's. Breadcrumbs reordered between the first
visit and every later one: `["layout", "shared-loader", "modal", "index"]`
became `["layout", "modal", "shared-loader", "index"]`. A `Prerender()`
route's page, a PPR shell HIT and the navigation that replays its shell
listed a live loader's value the same way.

**Now.** A HIT lists them as the first render does: a value the loader pushes
before its first `await` comes ahead of the handler's, one it pushes after an
`await` behind it, whether the record was written by that render or by a
background refresh. The fill after a `prefetch: false` prefetch keeps its
order: it lists the deferred loader's value after the handler's, from a
record or not. No change in your code.

### Fixed: an intercept over a `Prerender()` route no longer sends the route's page ([#1283](https://github.com/rangojs/rango/pull/1283))

**Before.** The intercept variant a `Prerender()` route bakes, at build and on
the dev server, stored the route's whole page next to the intercept: the
route's handler output, its own layouts and parallel slots, and the handle
values they push. A render under an intercept skips all of them. Every
client-side navigation that opened the intercept from the bake sent the
page's payload, which the browser never shows, and the page's handle values.
A request that kept nothing mounted also listed the page's segments as
matched, so a breadcrumb read with `useHandle` showed the page's values over
the intercept.

**Now.** The variant stores what a render under the intercept resolves, as a
`cache()` intercept record does: the layouts above the route and the
intercept, with their handle values. What the intercept shows, and the page
under it, are unchanged, and a direct load of the URL still serves the full
page. The next build bakes the new variant. No change in your code.

### Fixed: a navigation to a `Prerender()` route keeps the layout on screen when the params change ([#1288](https://github.com/rangojs/rango/pull/1288))

**Before.** A client-side navigation served from a `Prerender()` route's bake,
at build or on the dev server, sent every segment the browser held again when
the params changed, the layouts above the route included, with their handle
values. A `/list` to `/item/1` navigation, or one that opens an intercept over
`/item/1`, replaced the layout on screen with the copy the build rendered, and
its breadcrumbs read with `useHandle` with the build's values. A live route
keeps that layout and its values.

**Now.** The layout stays as it is on screen, with its handle values, as on a
live route: layouts stay held on navigation, even when the params change. The
route's own segments are sent as before. A layout whose `revalidate()` asks
for a re-render when the params change gets the baked copy, as it gets a live
render on a live route. No change in your code.

### Fixed: a navigation served from a `cache()` record keeps the layout's handle values on screen ([#1292](https://github.com/rangojs/rango/pull/1292))

**Before.** A client-side navigation served from a route's `cache()` record
kept the layouts the browser held, but sent their handle values again from
the record. A `/list` to `/item/1` navigation, or one that opens an intercept
over `/item/1`, replaced the breadcrumbs a held layout pushed, read with
`useHandle`, with the values the record stored, which differ from the ones on
screen when a crumb carries render-time data. A loader that reads a handle
with `ctx.get()` after `await ctx.rendered()` read those stored values too.
An uncached navigation sends none of them.

**Now.** A held layout keeps its handle values, as on an uncached navigation:
the navigation replays the stored handler values of the segments it sends
only. A layout whose `revalidate()` asks for a re-render is sent with its
stored values, as before, and a `ppr` route's stored copies of a loader's
pushes still follow the loader. A loader that reads a handle with `ctx.get()`
after `await ctx.rendered()` no longer sees a held layout's values on a
navigation served from the record, as on an uncached one: read the value in
a loader of its own, or give the layout a `revalidate()` that re-renders it.
A document request is unchanged. No change in your code.

### Fixed: an orphan layout's parallel slot follows its `revalidate()` on a navigation served from `cache()` or a `Prerender()` bake ([#1296](https://github.com/rangojs/rango/pull/1296))

**Before.** A parallel slot declared in an orphan layout (a layout with no
routes, declared among a layout's children or a route's) had its
`revalidate()` rules ignored when a navigation was served from a `cache()`
record or a `Prerender()` bake. A held slot whose rule asked for it, such as
`revalidate(() => true)` on an `/item/1` to `/item/2` navigation, stayed as it
was on screen, where a live route sends it. Under `cache()` the same happened
when the params did not change, and the slot of an orphan layout inside a
`path()` whose rule returned `false` was sent again when the params changed,
where a live route keeps it. A layout's own slot that shared its name with a
slot of one of its orphan layouts answered to the orphan's slot's rules on
those navigations instead of its own.

**Now.** The slot is sent or kept as its rules say, as on a live route, and a
layout's own slot that shares its name with an orphan's slot keeps its own
`revalidate()` rules. Two `Prerender()` behaviours are unchanged: a bake
consults no `revalidate()` rule of a held layout or slot when the params did
not change, and it sends a route's own segments (an orphan layout inside the
`path()` and its slots included) whenever the params changed. No change in
your code.

### Fixed: a navigation reports parallel slot and orphan layout handlers in Server-Timing and traces, as the document does ([#1285](https://github.com/rangojs/rango/pull/1285))

**Before.** A client navigation or an action's revalidation left out two
kinds of handler that the document request reports. With `debugPerformance`
on, it sent no `handler:<id>` Server-Timing row (`d2-handler-…`) for a
parallel slot's handler (`parallel({ "@side": … })`) or for a layout declared
among a route's children (an orphan layout, such as a layout after a bare
`cache()`). With `tracing` on, a slot's handler had no `rango.handler` span.
A navigation to a route served from the static store (`Static()`) sent a
`handler:<id>` row for a handler that did not run, where the document sent
none. In development, a slot handler under `loading()` that returned a
`Response` (e.g. `redirect()`) printed the "returned a Response … NOT sent as
an HTTP redirect" warning on navigations only, not on document loads.

**Now.** Every request reports the handlers it runs the same way:

- A parallel slot's handler has its `handler:<parallel id>.<slot>` row and a
  `rango.handler` span (`rango.handler_id` is `<parallel id>.<slot>`).
- An orphan layout's handler has its `handler:<id>` row.
- A route served from the static store has no `handler:<id>` row (a static
  hit runs no handler), as on the document.
- The dev warning for a streamed slot handler's `Response` prints on document
  loads too.

What renders is unchanged. No change in your code. A dashboard that reads the
per-segment rows of navigations sees the slot and orphan rows appear, and a
`Static()` route's row disappear (documents never had it).

### Fixed: an intercept over a `Prerender()` route shows only the intercept the navigation selected ([#1287](https://github.com/rangojs/rango/pull/1287))

**Before.** When several intercepts target a `Prerender()` route, a
client-side navigation selects one of them: the innermost whose `when()`
passes. The build cannot evaluate `when()`, so the intercept variant it bakes
(and the one the dev server renders) holds every intercept that targets the
route, and every navigation served from it sent all of them with their handle
values. With two intercepts in different slots guarded by different `when()`
conditions, the one the navigation did not select rendered in its slot next
to the selected one. A request that kept nothing mounted also listed the
other intercepts as matched, so a breadcrumb read with `useHandle` showed
their values. The same happened with `@outer` on the root layout and `@modal`
on the layout that holds the route, where a live render shows only `@modal`.
The build also ran and baked the intercepts declared in the route's own
layouts, which a navigation never selects.

**Now.** A navigation served from the bake carries only the intercept it
selected, with that intercept's handle values, as a live render does. The
build bakes only the intercepts a navigation can select. Two intercepts on one
layout that fill the same slot share that slot's segment, so the bake cannot
tell them apart: neither is baked, and they render live, as on a route that is
not pre-rendered. No change in your code.

### Fixed: a `cache()` route with several intercepts serves each navigation the intercept it selected ([#1289](https://github.com/rangojs/rango/pull/1289))

**Before.** When several intercepts target one route under `cache()`, each
with its own `when()`, a client-side navigation selects one of them. The
intercept's record was keyed by the URL alone, so the record the first
intercept stored answered every intercept navigation to that URL. With
`@modal` selected from /list and `@drawer` from /other, opening the item from
/other after /list returned the `@modal` slot and its content: the browser
found the `@drawer` slot missing, printed "Missing 1 segments. Refetching
all...", and fetched the whole page again, a second request on every such
navigation. Two intercepts on one layout that fill the same slot share its
segment id, so there the browser showed the other intercept's content.

**Now.** Each intercept keeps its own record, and a navigation gets the
intercept it selected in one request, from that intercept's record once one is
stored. `updateTag()` and `revalidateTag()` on the `cache()` tags evict every
intercept's record. Records stored before this release are not read again: a
new router version already misses them on `CFCacheStore` and
`VercelCacheStore`; on a store without the version in its keys
(`MemorySegmentCacheStore`, a custom store), each intercept navigation renders
once and stores a new record, and the old one expires with its TTL. No change
in your code.

### Fixed: under `cache({ key })`, a document request and a plain navigation never render an intercept's record ([#1293](https://github.com/rangojs/rango/pull/1293))

**Before.** A `cache()` with its own `key()` stored one record per `key()`
result, whatever the request kind: a document request, a client navigation
and every intercept navigation to the URL read and wrote the same record. An
intercept's record holds the layouts and the intercept's slot, not the route's
page. So after an intercept navigation stored its record, a document GET of
the item URL, or a navigation from a page where the intercept's `when()`
fails, rendered the intercept and no page. With two intercepts selected by
`when()`, each read the other's record. Under a layout's
`loading(..., { ssr: false })`, which a document renders without its fallback,
a navigation after a document load showed no fallback while the page
streamed, and a document load after a navigation streamed the fallback.

```ts
cache({ ttl: 600, key: (ctx) => `page:${ctx.url.pathname}` }, () => [
  layout(ShopLayout, () => [
    path("/list", ListPage),
    path("/item/:id", ItemPage, { name: "item" }),
    intercept("@modal", ".item", ItemModal, {
      when: ({ from }) => from.url.pathname === "/list",
    }),
  ]),
]);
// /list -> /item/1 stored the intercept's record; a reload of /item/1
// then rendered ShopLayout with ItemModal and no ItemPage.
```

**Now.** The `key()` result replaces the URL part of the key, never the
request kind: a document request, a navigation and each intercept navigation
keep their own record, as under the default key. The `key()` still decides
sharing within one kind, so a `key()` that ignores a param still shares one
document record (and one navigation record) across its values.
`updateTag()` and `revalidateTag()` evict every kind's record. The stored key
gains the kind as its last part (`key:page%3A%2Fitem%2F1` is now
`key:page%3A%2Fitem%2F1|doc`, `|partial` or `|intercept%3A…`), so records
stored before this release are not read again: `CFCacheStore` and
`VercelCacheStore` already miss them under the new router version; on
`MemorySegmentCacheStore` or a custom store each request kind renders once and
stores a new record, and the old one expires with its TTL. On a `ppr` route
under a keyed `cache()`, the first navigation after a document request is now
answered from the PPR shell (`x-rango-ppr-replay: HIT`) instead of the
document's record (`BYPASS; reason=explicit-cache-hit`), as on a `ppr` route
without a `key()`. The PPR shell partition and a response route's entry are
unchanged. No change in your code.

### Fixed: an orphan layout's handle values belong to that layout ([#1291](https://github.com/rangojs/rango/pull/1291))

**Before.** An orphan layout (a layout with no routes, declared among a
layout's children or a route's) whose handler pushed to a handle with
`ctx.use(Handle)`, and which declared no loader of its own, filed its values
under the segment that ran before it: the parent layout on a document or on a
navigation that re-ran that layout, the route when a route declared the
layout. A `cache()` record and a `Prerender()` bake stored them there too. A
breadcrumb read with `useHandle` listed a route's orphan layout's value after
the route's own, though the layout wraps the route. On a navigation that kept
the parent layout mounted, when the orphan's `revalidate()` re-rendered it,
the push threw `Handle "…" used outside of handler context` and the
navigation rendered an error boundary.

**Now.** The orphan layout's values are filed under the orphan layout on every
request, as a regular layout's are: the document, every navigation, a
`cache()` record and its HITs, and a `Prerender()` bake (the next build bakes
them under the layout). No change in your code.

### Fixed: an orphan layout that re-runs and pushes nothing clears its handle values ([#1295](https://github.com/rangojs/rango/pull/1295))

**Before.** An orphan layout (a layout with no routes, declared among a
layout's children or a route's) that re-ran on a navigation or a server
action, and whose handler pushed nothing to a handle this time, kept the
values it pushed on the previous request: a breadcrumb read with
`useHandle` still listed its old crumb. The layout re-runs when its
`revalidate()` says so, and, when it is declared inside a route's `path()`,
by default on every action and whenever the route's params or search
change. A regular layout that re-runs and pushes nothing drops its old
values.

**Now.** The orphan layout replaces its handle values whenever its handler
re-runs, as a regular layout does: with what it pushes now, or with nothing.
No change in your code.

### Fixed: Back/Forward onto an intercept entry restores it over its own source page ([#1236](https://github.com/rangojs/rango/pull/1236))

**Before.** The browser's history cache kept one entry per intercepted URL,
whatever page the intercept was opened over. Open `/item/1` as an intercept
from `/list`, follow a link in it to `/search`, and open `/item/1` again from
there: the second entry's tree replaced the first's. Going Back twice then
showed the intercept over `/search` instead of `/list`, with no request, so
nothing corrected it.

**Now.** An intercept entry is cached per source page, so each restores over
the page it was opened from, still with no request. No change in your code.

### Fixed: an action's error boundary for a page the user already left no longer cancels the actions on the page they are on ([#1237](https://github.com/rangojs/rango/pull/1237))

**Before.** A user fires action A on one page, navigates, and fires action B
on the new page. A throws into an `errorBoundary()` and its response arrives
while B is still in flight. The boundary is not shown, because its page is
gone, but it still aborted B: `useAction(B)` went back to idle with no
result, B's `await` resolved with `undefined`, and the client cache was not
invalidated for B's write.

**Now.** A boundary for a page the user already left aborts nothing. B
completes as usual: `useAction(B)` and its `await` get its real result. A
boundary the user leaves while it renders is dropped after it has aborted the
other actions, as before. A's call still rejects with its error, `useAction(A)` reports it, and
the page on screen gets the background revalidation an action owes when the
user navigated away. A boundary that shows still aborts the other actions in
flight, so none commits over it. No change in your code.

### Fixed: `useAction()` reports the error of an action whose error boundary shows ([#1237](https://github.com/rangojs/rango/pull/1237))

**Before.** An action that throws gets an error-boundary response: its route's
`errorBoundary()`, or the router's default one. When that response kept
streaming after its first rows (a fallback with a `<Suspense>` tail, or a slow
connection), `useAction(action).error` stayed `null`. The boundary showed, but a
component reading the action's state, such as a toast in a layout above the
boundary, never saw the error.

**Now.** `useAction(action).error` holds the error once the response finishes
streaming. Until then the action counts as in flight, as a successful one
does: `useNavigation().state` reads `"loading"`. No change in your code.

### Fixed: an action that throws into an `errorBoundary()` shows its write above the boundary ([#1300](https://github.com/rangojs/rango/pull/1300))

**Before.** A layout above a route's `errorBoundary()` shows a loader value,
such as a cart count. An action writes the cart, then throws, and the user
stays on the page. The boundary replaced the route, but the layout kept the
count from before the write, and so did the next page under that layout
that a link led to, while another tab and a fresh load showed the write. The
error-boundary response carried the boundary alone: no loader above it ran,
and the response left out the parallel slots the page held, so the handle
values a slot pushed (a breadcrumb, a `Meta` value) were dropped. Under a
boundary declared in a routeless (orphan) layout, it listed that layout
alone, so the handle values of every layout above it were dropped too.

**Now.** The error-boundary response is the action's own revalidation, cut at
the boundary. Above it, it re-runs what a successful action would: every
loader on the page, as its `revalidate()` decides (`isAction(ref)` and
`actionId` match as on a success, also in a production build), and any
layout or slot a `revalidate()` opts in. At the boundary it carries the
boundary, and nothing at or below it runs. A route's `errorBoundary()`
replaces the route: its handler and loaders do not run. A layout's
`errorBoundary()` replaces what the layout renders in its outlet: the
layout's own loaders, slots and orphan layouts revalidate as on a success,
and nothing inside the outlet runs. The boundary and the fresh data commit
together, the next page under the layout keeps them, the page's slots keep
their handle values, and the handle values the re-run loaders push carry the
write, as their data does. The boundary now shows once the slowest loader
above it has answered, as a successful action's response does. A loader
above it that throws reports to `onError` with phase `"loader"` and shows its
error where it is read, as on a success.

A `revalidate()` above the boundary now runs on a thrown action, with
`actionResult` set to the thrown value, as thrown (usually an `Error`). A
predicate that reads fields of `actionResult` must check their shape first.
Unguarded, a read that throws logs `[revalidate] ... threw` and the segment
takes the default decision:

```ts
loader(CartLoader, () => [
  revalidate(({ actionResult, defaultShouldRevalidate }) =>
    Array.isArray(actionResult?.items)
      ? actionResult.items.length > 0
      : defaultShouldRevalidate,
  ),
]);
```

A `redirect()` a `revalidate()` above the boundary throws now redirects, as
it does after a successful action. It used to show the boundary.

Unchanged: with no declared boundary the router's default error boundary
replaces the page alone, an action sent from an intercept gets the boundary
alone, and a form post without JavaScript renders as before. When the
revalidation returns nothing or fails with anything but a redirect, the
boundary shows alone, as before; in development a failure logs a warning.

### Changed: `dispatch()` answers as production in a few edge cases ([#1242](https://github.com/rangojs/rango/pull/1242))

**Before.** `dispatch()` from `@rangojs/router/testing` kept its own copy of
the handler's steps around a response route: the global middleware passes,
the response route's timeout, the redirect interception and the response's
finalization. In a few cases its answer differed from the one `router.fetch`
sends.

**After.** It runs the production handler's request stages, so these cases
answer as production does:

- An action request (`?_rsc_action`, not a partial) whose final pass ran no
  global middleware, answered with a 3xx (a trailing-slash redirect, or a
  redirect from a response route or its route middleware): the 3xx, through
  the open-redirect guard, instead of a `204` + `X-RSC-Redirect`.
- A partial request (`?_rsc_partial`) to a trailing-slash path: a global
  middleware that reads the response after `next()` sees the `204` +
  `X-RSC-Redirect` instead of a `308`. The response is unchanged.
- A response route's `renderStartMs` timeout with no global middleware:
  `onResponse` callbacks the route registered before the deadline no longer
  apply to the 504 or `onTimeout` response.
- A content-negotiated response route whose route middleware short-circuits:
  the response carries `Vary: Accept`.
- A response route for a type with no MIME (image, stream, any) whose handler
  returns a value that is not a `Response`: the 500 carries production's
  message, `Response route handler for "…" must return a Response object`.
- A throwing `onTimeout` logs `[RSC] onTimeout callback error:` instead of
  `[dispatch] onTimeout callback error:`.
- A response-route timeout on a rewritten pass: `onError`, `onTimeout` and
  the `request.timeout` event carry the rewrite target's request and URL. The
  event keeps the `requestId` of `dispatch`'s own `request.start` and
  `request.end`.
- A stream-idle timeout's `onError` call and `request.timeout` event carry
  `routeKey`.
- The same timeout, stream-idle or rewrite error reaches `onError` once per
  request.

No change in your code. A test that pinned one of the old answers now gets
production's.

### Changed: `dispatch()` classifies a request as production does ([#1252](https://github.com/rangojs/rango/pull/1252))

**Before.** `dispatch()` matched each URL with a lookup of its own before the
global middleware ran, and set the route's params and name there. It never
answered a reload, and it served an action that a rewrite moved to a response
route.

**After.** It classifies each pass with the production handler's classify
stage and answers its terminal plans inside the global middleware chain:

- A request whose `_rsc_v` names another deploy's document version (see
  `setBuildVersions`) gets the `X-RSC-Reload` production sends, on any route.
  On a component route `dispatch()` threw, on an unmatched path it answered
  404, and on a response route a request that was not a partial got the
  route's response.
- A partial request (`?_rsc_partial`) whose `_rsc_rid` names another router (a
  navigation from another app) gets the `X-RSC-Reload` too, where a component
  route threw and an unmatched path answered 404.
- An action request (`?_rsc_action`) that a rewrite moved to a response route,
  a redirect or an unmatched path rejects with production's error, `A rewrite
of a server action or form post must target a page route; …`, instead of
  serving the target.
- Global middleware sees the route in `ctx.routeName` and the request
  context's `params` after `await next()`, not before it. A trailing-slash
  redirect sets neither.

The error a component route throws, and when it throws (before any
middleware), is unchanged. A test that read `ctx.routeName` before `next()`
in global middleware reads it after `next()`, or from route middleware.

### Added: the build warns when an intercept over a `Prerender()` route renders live ([#1290](https://github.com/rangojs/rango/pull/1290))

An intercept a navigation selects over a `Prerender()` route is served from
the build's bake, except in three cases where the build does not bake it and
it renders live: two intercepts on one layout fill the same slot; its handler
or layout returned a `Response` at build time; or it targets the route by its
name inside an `include()` (`"item"` for the route `"shop.item"`, or for a
route named `"item"` in an unnamed `include()`), which only a fallback
selects and the build does not bake. Live, its handler
runs per request with the request's context, so a handler that only works
with `BuildContext` (a file read, say) fails there. Until now nothing said so.

`vite build` now prints one warning per route and slot (a route in an unnamed
`include()` is named by its URL):

```
[rango] Prerender route "item": intercept @modal is not pre-rendered: two intercepts on one layout fill @modal. A navigation that selects it renders it live, and its handler runs per request without BuildContext. To pre-render it, give each intercept its own slot.
```

Each warning ends with what pre-renders the intercept: give each intercept its
own slot, return a node from its handler or layout at build time, or declare it
inside the `include()` as `".item"`. What renders is unchanged, and no change
in your code is needed.

## 0.27.0 (2026-10-23)

### Breaking: Back or Forward onto a page a server action made stale re-runs its loaders and route, as the action's own revalidation does, and every stale request renders live ([#1231](https://github.com/rangojs/rango/pull/1231))

**Before.** After a server action, the browser marks every page in its history
stale: Back renders the cached page at once, then revalidates it in the
background. That revalidation took a navigation's defaults: it kept a layout's
loader, and a route whose params did not change. So after Back, a cart count a
layout's loader reads still showed its count from before the action, and
leaving an intercept with Back after an action in it put the count back to its
value from before the action. Only a loader that declared
`revalidate(({ stale }) => stale)` re-ran.

**After.** That revalidation takes the defaults of an action's own
revalidation: the route, every loader (a layout's included) and the route's own
children re-render; the layouts above the route keep their content. Back shows
the write with no opt-in. It renders live, as the action does: no `cache()`
record or PPR navigation replay answers it, and it stores nothing (an action's
render is never stored, so a record can predate the write). `revalidate()`
still decides: `revalidate(false)`, or a predicate that returns `false`, keeps
a loader as it was. On that request `stale` is `true`, `isAction()` is `false`
and `actionId` is `undefined`.

**Every stale request renders live.** The browser marks a partial request
stale (`_rsc_stale`) in more places than Back after an action, and each one now
skips the route's `cache()` records (no read, no store) and the PPR navigation
replay:

- `router.refresh()`, and the cross-tab refresh: after an action, every open
  tab showing a page that shares a segment with it refreshes, and each of those
  refreshes renders at the origin;
- Back or Forward after `invalidateClientCache()`, or after the router's state
  cookie rotated (a sibling tab, a server `Set-Cookie`);
- the follow-up revalidation after an action the user navigated away from;
- the request that holds no segments after a prefetch and the page's own
  answer disagree, an action's redirect navigation, and the HMR repair
  refetch.

A ppr route answers such a request with `x-rango-ppr-replay: BYPASS;
reason=stale`, and `PprReplayBypassReason` (from `@rangojs/router/testing`)
gains `"stale"`. A `"use cache"` function is served by its own profile on these
requests, as on an action within its TTL: tag it and call `updateTag()` to
refresh it after a write.

```ts
// Before: the layout's count showed the write after Back only with an opt-in.
layout(ShopLayout, () => [
  loader(CartCountLoader, () => [revalidate(({ stale }) => stale)]),
  path("/products/:id", ProductPage, { name: "product" }),
  path("/cart", CartPage, { name: "cart" }),
]);

// After: the default re-runs it.
layout(ShopLayout, () => [
  loader(CartCountLoader),
  path("/products/:id", ProductPage, { name: "product" }),
  path("/cart", CartPage, { name: "cart" }),
]);

// To keep an expensive loader as it was on Back after an action:
loader(RecommendationsLoader, () => [
  revalidate(({ stale }) => (stale ? false : undefined)),
]);
```

**Migration.** A page handler or loader that reads a value its parent layout's
handler set with `ctx.set()` now re-runs on that Back without the layout, as it
already does after an action on its own page, and reads `undefined`. Get the
value from middleware, or make the layout's `revalidate()` contract return
`true` on `stale` as well as on its actions:

```ts
// Before
export const revalidateCartData: Revalidate = (ctx) =>
  ctx.isAction(addToCart) || undefined;

// After
export const revalidateCartData: Revalidate = (ctx) =>
  ctx.stale || ctx.isAction(addToCart) || undefined;
```

It costs one live render of the page you go back to, the work the action's
response does for its own page, once per page after each action. An action
that calls `keepClientCache()` marks nothing stale. A loader that fails on that
background revalidation leaves the page as it was and logs
`[Browser] Background revalidation failed`.

### Fixed: the page under an intercept stays when a redirect opens the intercept, or on Back/Forward over an intercept left early ([#1227](https://github.com/rangojs/rango/pull/1227))

**Before.** Under an intercept the server never renders the page under it:
that page comes from the segments the browser says it holds. A few requests
hold none, and their answer listed only the layouts and the intercept's slot,
so the page under the intercept disappeared, leaving the layout with an empty
outlet. A consumer hit this in two ways:

- a server action on a page that calls `redirect()` to a route intercepted
  from that page, or a link to a route that redirects to one;
- Back, then Forward, over an intercept whose handler pushed a handle value
  that had not resolved when the user left it.

In dev, every server edit with an intercept open did the same, and the page's
handle pushes (breadcrumbs, `Meta`) went with it.

**After.** The browser keeps the page the answer lands over, as the server
lists it for a request that holds it. Its handle pushes stay. It keeps its
last render: after a server action redirects into an intercept, the page under
it shows its pre-action data until the intercept closes, as it does after an
action submitted from inside an open intercept. The layouts and the
intercept are rendered fresh. No change in your code.

### Fixed: an action's write shows on the page the user navigated to while it ran ([#1228](https://github.com/rangojs/rango/pull/1228))

**Before.** A user clicks "Add to cart" and then a link, or goes Back, before
the action lands. The action's revalidation was dropped, so the new page kept
its pre-write data in every loader the navigation held, such as a layout's
cart count, until something else re-ran it. An action that failed after the
user left got nothing at all. And the refetch an action started when it landed
superseded a click still in flight, so that click's page never committed.

**Now.** Once the last action in flight settles, the router revalidates the
page on screen once, in the background, whenever an action's own response
could not reach it:

- Every loader on that page re-runs: the request holds no segments, so no
  `revalidate()` predicate is consulted.
- The result commits with no `loading()` fallback and no remount.
  `useNavigation().state` stays `"idle"`.
- It waits for the user's navigation and never cancels it. A click in flight
  when the action lands reads `"loading"` until its page commits.
- Several actions share one revalidation, and a `redirect()` replaces it.
- Nothing runs while an intercept is on screen. Leaving it with Back sends a
  stale revalidation, which re-runs the page underneath as the Breaking entry
  above describes.
- A user who stayed on the page gets no extra request.

No change in your code. `keepClientCache()` turns this off for that action.

### Fixed: the document cache never answers a stale request ([#1228](https://github.com/rangojs/rango/pull/1228))

**Before.** On a route with `s-maxage`, `createDocumentCacheMiddleware()` could
answer Back's revalidation after an action from a body cached before the write.
The page then kept showing pre-write data, even though the router had marked
it stale.

**Now.** A partial request carrying `_rsc_stale` is neither served from nor
stored in the document cache, and the server answers it with
`private, no-cache`. Stale requests are Back/Forward onto a page an action made
stale, the background revalidation after an action, and `refresh()`. For a
shared entry refreshed after a write, tag it and call `updateTag()`.

### Fixed: Back/Forward onto an intercept entry the client no longer holds no longer opens the intercept over another page ([#1229](https://github.com/rangojs/rango/pull/1229))

**Before.** After a reload, or once the history cache (`initBrowserApp`'s
`storeOptions.cacheSize`, 20 by default) evicted it, Back/Forward onto an
entry that showed an intercept opened the intercept over whatever page was on
screen.

**Now.** Only a client navigation from the source page shows an intercept.
When such an entry must be fetched and its source page is on screen, the
intercept opens over it as before; from any other page the entry loads as a
document (a full page load, from the top) and renders its URL's full page. A
document load never leaves an entry marked as an intercept, a reload on an
open intercept included. No change in your code.

### Changed: going Back or Forward out of an intercept no longer aborts its actions ([#1228](https://github.com/rangojs/rango/pull/1228))

**Before.** Back or Forward into or out of an intercept aborted every
action in flight, although the server had already received it and ran it.
`useAction()` went back to idle with no result, and the caller's `await`
resolved with `undefined`.

**Now.** The action keeps running. `useAction()` and the caller's `await` get
its real result, and the page underneath gets the background revalidation
above. This matches what already happened when a link left the intercept.

## 0.26.6 (2026-10-21)

### Fixed: an inline `"use server"` action rendered by `Static()` or `Prerender()` runs on plugin-rsc 0.5.37+ ([#1223](https://github.com/rangojs/rango/pull/1223))

**Before.** A `Static()` or `Prerender()` handler that renders an inline
`"use server"` function capturing a value (an article id, a build token) built
fine, but in production every call to that action failed on the server with
`DOMException [OperationError]`, and the client never got a result. A fresh
install hit this: the router's `^0.5.36` range already resolves plugin-rsc
0.5.38. plugin-rsc 0.5.37 binds the encrypted captures to the action id, and
the build-time render encrypted them under the development id
(`/src/urls/prerender.tsx#...`) while the production bundle decrypts under the
hashed id. Dev, runtime `cache()`/`"use cache"` hits and runtime PPR shells
were not affected.

**After.** The build rewrites the action id to the production hash before it
encrypts, so the action runs. No change in your code; rebuild.

### Changed: the router requires `@vitejs/plugin-rsc` `^0.5.38` ([#1223](https://github.com/rangojs/rango/pull/1223))

The router's range was `^0.5.36`, so a fresh install already resolved 0.5.38,
but the router's own tests ran on 0.5.36. They now run on the version a fresh
install gets.

If you set your own persistent key with `defineEncryptionKey`, one thing
changes when you move from 0.5.36: plugin-rsc 0.5.37 binds the encrypted values
an inline `"use server"` function captures to that function's action id. During
a rolling deploy from 0.5.36, a form or action whose encrypted captures were
issued by the old build fails to decrypt on the new one. Without a persistent
key, captures already never decrypt across builds, so nothing changes.

## 0.26.5 (2026-10-21)

### Fixed: `@rolldown/plugin-transform-imports` reaches route discovery, so a barrel import from a server component builds ([#1204](https://github.com/rangojs/rango/pull/1204))

**Before.** plugin-rsc's README recommends `@rolldown/plugin-transform-imports`
when a server component imports one export from a barrel package and another
module in that barrel imports `client-only` (vitejs/vite-plugin-react#1519).
Rango's discovery server forwarded only user plugins with `resolveId` or
`load`, so this transform-only plugin never ran there. Discovery loaded the
whole barrel, and `vite build` failed with `[rango] Build-time router
discovery failed: 'client-only' cannot be imported in server build`. In
Cloudflare-preset dev, every request answered 500 with the same error.
Node-preset dev worked.

**Now.** Discovery runs that plugin's import rewrite too, so the build and
Cloudflare-preset dev load only the subpath the app imports. Other
transform-only plugins are still not forwarded.

### Fixed: a script that dispatches `DOMContentLoaded` again no longer breaks the page ([#1207](https://github.com/rangojs/rango/pull/1207), [#1205](https://github.com/rangojs/rango/issues/1205))

**Before.** The browser entry closed the document's Flight stream on every
`DOMContentLoaded` event dispatched on `document`, the browser's own and any a
script sent with `document.dispatchEvent(new Event("DOMContentLoaded"))`. Some
third-party embeds send it again, for example at 2, 5 and 10 s. While the page
was still streaming, that closed the stream early: every pending boundary
rejected with `Error: Connection closed.` and the root error boundary replaced
the page. After the page had loaded, the second close threw an uncaught
`TypeError: Failed to execute 'close' on 'ReadableStreamDefaultController'`,
which reached error monitoring.

**Now.** Only the browser's own `DOMContentLoaded` closes the stream, once. An
event a script dispatches is ignored: a streaming page keeps streaming, and
nothing throws after the load. The stream is rango's own now
(`browser/document-flight-stream.ts`) instead of `rsc-html-stream/client`.

### Fixed: a PPR shell HIT keeps an `ssr: false` route's completed boundaries in place ([#1208](https://github.com/rangojs/rango/pull/1208), [#1206](https://github.com/rangojs/rango/issues/1206))

**Before.** For a route with a `loader(Def, { ssr: false })`, the live
document render raises React's `progressiveChunkSize` so completed
`<Suspense>` content ships where it belongs. The `ppr` shell capture did not:
it rendered with React's 12800-byte default, so once the shell passed that
budget, every completed boundary over about 500 bytes was stored as its
fallback plus a hidden `<div hidden>` segment and a `$RC` reveal script. Every
shell HIT then painted the fallback first and swapped the content in, a flash
the same page's live render never showed. Setting
`rango({ progressiveChunkSize: Number.MAX_SAFE_INTEGER })` worked around it.

**Now.** The capture applies the same auto-raise as the live render when the
route has an `ssr: false` loader, so the stored shell, and the HIT built from
it, carries the content in place. The resumed holes of a HIT use the captured
value too, as the live render does. An explicit `progressiveChunkSize` still
wins on both paths.

## 0.26.4 (2026-10-16)

### Fixed: the first dev request renders when the RSC dependency reload lands inside it ([#1194](https://github.com/rangojs/rango/pull/1194), [#1186](https://github.com/rangojs/rango/issues/1186))

**Before.** The 0.26.1 fix passed a request to the re-created router only when
the reload had landed before the request entered `router.fetch`. On a cold
`node_modules/.vite`, an app whose worker entry does work of its own before
`router.fetch` reached route discovery more than a second later, and the
optimizer's reload landed in between. Discovery then imported a `clientUrls()`
group after the runner's clear, and the request still answered 500 with
`clientUrls() revalidate() … has no server registration`.

**Now.** In dev, when the reload lands while a GET or HEAD request runs, the
router discards what that request produced, an error or a response, and runs it
again on the router the reload re-created. Other methods keep their outcome,
since a re-run would repeat a server action. A reload after the response is
returned, while its body streams, is not covered. Production builds contain
none of this code.

## 0.26.3 (2026-10-16)

### Fixed: a server-render error outside `<Suspense>` answers a recovery document instead of the host's raw 500 ([#1192](https://github.com/rangojs/rango/pull/1192))

**Before.** An error thrown while the document rendered on the server, with
no `<Suspense>` above it, took the whole response down: React's server
renderer runs no error boundaries, so the router rethrew and the host answered
its own 500. In production that body was a stack trace with server file paths
(a `<pre>` from the Node preview, miniflare's text on workerd); in dev, the
Vite overlay. A route `errorBoundary()` or `createRouter({ defaultErrorBoundary })`
changed nothing. The common trigger is a `useLoader` read of a failed loader
in a client component outside any `<Suspense>`; a loader's `notFound()` and
`redirect()` read the same way failed too (a 500 instead of a 404 or a
redirect), and so did a client component that throws only during SSR.

```tsx
path("/product/:id", ProductPage, { name: "product" }, () => [
  loader(ProductLoader), // reads with useLoader() in a client component, no <Suspense>
  errorBoundary(ProductError),
]);
// Before, the loader throws on a document load: the host's raw 500.
// Now: 500, ProductError with the layouts kept, as a client navigation shows.
```

**Now.** In production the router answers a small recovery document that
carries the same page data, and the generated browser entry renders it with
`createRoot` instead of hydrating it, so the document ends where a client
navigation to the URL ends:

| The read throws                       | Before  | Now                                                                                |
| ------------------------------------- | ------- | ---------------------------------------------------------------------------------- |
| An error                              | raw 500 | 500; the route's `errorBoundary()`, `defaultErrorBoundary`, or `RootErrorBoundary` |
| `notFound()`                          | raw 500 | 404; the not-found UI, layouts kept                                                |
| `redirect(url)`                       | raw 500 | the redirect's own 3xx with `Location`                                             |
| `redirect(url, { state })`            | raw 500 | 200, then the client replace to the target carries the state                       |
| A client component throws only on SSR | raw 500 | 500; the page renders in the browser                                               |
| The page data itself failed           | raw 500 | 500, a static error page with no scripts and nothing from the error                |

The recovery document is never stored: not by the document cache, not as a
`ppr` shell, not by a build-time prerender (a shell capture whose render
fails still refuses, as before). If the theme is configured, the visitor's
theme applies before the first paint, as on a hydrated page. `onError` gets
one report per failure, carrying the original error: a loader's own `loader`
report (before, a second `routing` report carried the masked copy), or one
`rendering` report (`handledByBoundary: false`) for an error that starts in
the server render itself. A loader's `notFound()` and `redirect()` are control flow:
they are no longer reported or printed as errors. What the server prints is
in the entry below.

In dev an error still reaches Vite's error overlay unchanged (the original
error and its source-mapped stack); `notFound()` and `redirect()` are answered
as in production. A hand-written browser entry should render a document whose
`<html>` has `data-rango-ssr-error` with `createRoot` instead of `hydrateRoot`
(see the `/router-setup` skill); one that hydrates it anyway ends on the same
screen after React reports hydration error #418.

`renderRoute({ hydrate: true })` from `@rangojs/router/testing` mirrors it: a
server-pass error outside `<Suspense>` no longer rejects; the tree renders with
`createRoot` and the result's `shellError` holds the error.

```tsx
const { shellError, getByTestId } = await renderRoute(
  [{ path: "/products", Component: ProductsPage }], // reads window on render
  { hydrate: true },
);
expect(shellError).toBeInstanceOf(ReferenceError);
expect(getByTestId("products")).toBeTruthy();
```

### Changed: an `ssr: false` loader error caught by a declared `errorBoundary()` answers 500 on a document ([#1192](https://github.com/rangojs/rango/pull/1192))

**Before.** On a document load, an `ssr: false` loader that threw answered 500
when the router's default error boundary rendered it (#1190), but 200 when the
route's own `errorBoundary()` or `createRouter({ defaultErrorBoundary })` did.

```ts
path("/account", AccountPage, { name: "account" }, () => [
  loader(Account, { ssr: false }), // throws
  errorBoundary(AccountError),
]);
// Before: 200 with AccountError. Now: 500 with AccountError.
```

**Now.** Every such error answers 500 wherever the status has not been sent:
a document and a `ppr` MISS. A `ppr` shell HIT keeps the 200 it sent with its
shell, and an error a loader without `ssr: false` streams after the shell
(under `loading()` or an inline `<Suspense>`) keeps 200, since the status is
already out. The page, the boundary and `onError` are unchanged.

### Changed: a server-side failure prints its original error once, where it happened ([#1192](https://github.com/rangojs/rango/pull/1192))

**Before.** What reached the server console depended on the lane. A loader
error or a server component error printed only when the document's server
render failed or rendered an errored `<Suspense>` boundary, and then it printed
the copy the browser gets: in production the masked `Error: An error occurred`
(or React's "omitted in production builds" text), with a stack inside React,
often two or three times (`[RSC] Error:`, the host). The same failure on a
client navigation, an action's revalidation or a prefetch printed nothing, and
so did a loader or handler error a boundary rendered (only `onError` saw it).

```ts
export const ProductLoader = createLoader(async (ctx) => {
  return db.product(ctx.params.id); // throws: connection refused
});
// Before, production server log: "Error: An error occurred" (or nothing).
// Now: [RSC] Loader error (ProductLoader) /product/1: Error: connect ECONNREFUSED ...
```

**Now.** Every server-side failure prints its original error, message and
stack, once per request, where it originated, in dev and production and on
every lane (document, client navigation, action revalidation, prefetch,
shell capture). Only what the browser receives stays masked.

| Failure                                                        | Before (production)                                              | Now                                                         |
| -------------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------- |
| A loader throws, read outside `<Suspense>`                     | masked copy, 2-3 times                                           | `[RSC] Loader error (<loader>) <path>:` and the original    |
| A loader throws under `loading()` or `<Suspense>`              | masked copy once (document only)                                 | the same line, once                                         |
| A loader error a boundary renders (`ssr: false`, any boundary) | nothing (the default boundary: `[RSC] Error:`)                   | the same line, once                                         |
| A server component throws in the Flight render                 | masked copy (document only)                                      | `[RSC] Rendering error <path>:` and the original            |
| A handler throws and a boundary renders it                     | nothing                                                          | `[RSC] Handler error (<segment>) <path>:` and the original  |
| A client component throws during the server render             | the original, 1-3 times                                          | the original, once                                          |
| A JS server action throws (a boundary or not)                  | nothing                                                          | `[RSC] Action error (<id>) <path>:` and the original        |
| A JS action's arguments do not decode                          | nothing                                                          | `[RSC] Action decode error (<id>) <path>:` and the original |
| A no-JS form action throws                                     | `[RSC] Progressive enhancement action error:` (no boundary only) | `[RSC] Action error (<id>) <path>:`, boundary or not        |
| An unhandled error                                             | `[RSC] Error:`                                                   | `[RSC] Error <path>:`                                       |
| A fetchable loader throws                                      | `[RSC] Loader error:`                                            | `[RSC] Loader error (<id>) <path>:`                         |
| `notFound()`, a redirect, `Skip`, a cancelled render           | printed when read outside `<Suspense>`                           | never                                                       |

A cancelled render is React's "The render was aborted by the server" or an
`AbortError` after the request itself was aborted (a client disconnect); a
loader's own `AbortController` or fetch timeout on a live request is a
failure and prints. A `rewrite()` thrown from a loader or a handler (it
belongs in middleware) renders a 500 and prints. In dev, Vite still prints
what reaches it on its own (`[vite] Internal server error:`): a shell error
rethrown for the overlay prints there too.

A cache that refuses to store a failed render (the document cache, a `cache()`
scope, a `ppr` capture) reports it to `onError` without printing it again.
`onError` gets the original too: a document whose loader read failed is
reported once, by the loader (phase `loader`), not again with the masked copy
the render saw.

## 0.26.2 (2026-10-16)

### Fixed: an `ssr: false` loader that throws on a document load renders the default error boundary instead of a blank page or a raw 500 ([#1190](https://github.com/rangojs/rango/pull/1190))

**Before.** On a route with no `errorBoundary()` (and no
`createRouter({ defaultErrorBoundary })`), an `ssr: false` loader that threw
on a document load took the whole document down. A full render answered with
the host's raw 500 (in production, an error text with a server stack; in dev,
the Vite overlay). On a `ppr` shell HIT whose loader run threw, the baked
content showed for a moment, then the page went blank and never hydrated: the
browser decodes an `ssr: false` loader while it builds the page's tree, and
with no fallback to place the build failed above every error boundary,
including the router's `RootErrorBoundary`.

```ts
path("/dashboard", Dashboard, { name: "dashboard", ppr: true }, () => [
  loader(Account, { ssr: false }), // throws: the account service is down
]);
// Before: HIT -> blank page; MISS -> raw 500 from the host.
// Now: the router's default error boundary in place of the route, layouts kept.
```

**Now.** The failure renders the router's default error boundary (the
"Internal Server Error" page, with the error's details in dev) in place of the
route, as a handler that throws with no `errorBoundary()` does, and a full
render answers 500. A shell HIT stays 200 (its status was sent with the
shell), still shows its baked content first and then reports a hydration
mismatch before the default error boundary replaces it, as it does with a
route `errorBoundary()`. `onError` reports the failure with
`handledByBoundary: true`. Client navigations, actions and
loaders without `ssr: false` are unchanged, and so is a declared
`errorBoundary()` or `defaultErrorBoundary`.

## 0.26.1 (2026-10-15)

### Fixed: a ppr route whose loader pins exceed `maxSnapshotBytes` no longer serves a document shell that React re-renders on the client ([#1187](https://github.com/rangojs/rango/pull/1187))

**Before.** When the `ssr: false` loader data of a `ppr` route went over
`ppr.maxSnapshotBytes` (8 MiB by default), the capture dropped the loader pins
and still stored the document shell. Every document HIT then served HTML
rendered from the capture's loader data, and hydrated it with the data its own
run returned. React reported a hydration mismatch ("Hydration failed" in dev,
error #418 in production) and rendered the whole page again on the client, on
every HIT for the shell's lifetime. The docs called this drift "repaired
client-side".

```ts
path("/catalog", CatalogPage, { name: "catalog", ppr: true }, () => [
  // Returns more than 8 MiB of settled data: its pins do not fit.
  loader(Catalog, { ssr: false }),
]);
// Before: x-rango-shell: HIT, and the document is rendered again on hydration.
// Now: x-rango-shell: MISS (full SSR, clean hydration); navigations replay it.
```

**Now.** A document HIT is served only from an entry that holds a pin for
every `ssr: false` loader its HTML baked. Over the cap the capture stores the
navigation half only: documents render in full as a MISS, with no hydration
error and no remount, and client navigations still replay the route's handler
layer and run those loaders fresh. On a `Prerender` + `ppr` route the capture
also stops a build-time shell from serving documents. The route backs off
between captures like a refused capture. The capture warning, once per key,
now reads:

```
[rango] Shell capture for "<key>" recorded <n> bytes of ssr: false loader
pins, over the <cap>-byte cap: the document shell was not stored; raise
maxSnapshotBytes or shrink the ssr: false data. Documents of this route are
a MISS until then; client navigations still replay its handler layer.
```

The `debugShellCapture` event for such an attempt is `refused` with `refusal:
"size"` and `snapshotSkipped: true`, and `router.prerender()` reports the shell
as `refused`. The same rule covers two fault paths: a pin the Flight codec
cannot encode fails the capture, and a pin that fails to decode on a HIT costs
that one response a mismatch, after which the entry is replaced and the route
backs off before it is captured again.
One case is unchanged: a hole-carrying pin (an `ssr: false` loader that returns
a promise) whose run on the HIT throws still sends the error where the HTML has
the baked value.

### Fixed: the first dev request after the RSC dependency reload renders ([#1186](https://github.com/rangojs/rango/issues/1186))

**Before.** On a cold `node_modules/.vite`, `vite dev` logged
`(rsc) optimized dependencies changed. reloading` during the first request, and
that request answered 500. Route discovery failed with
`clientUrls() revalidate() … has no server registration` for a `clientUrls()`
group with a hoisted `revalidate()`. Every later request worked.

The reload clears the RSC runner's modules while the request is still loading
them. The modules the request imported after the clear were a second copy of
the router: the groups registered their predicates in that copy, while the
request read the old one. A fix to that registry alone would have surfaced the
next split store (`getRequestContext() called outside of a request context`,
the loader registry, the route trie).

**Now.** In dev, a router created before a runner full reload passes each
request to the router the reload re-created, so the request runs on one copy of
the modules. If that router is still loading, the request waits up to 10 s for
it to register. After that, the old router serves the request as before. This
covers Vite's dep re-optimization and rango's worker reload after
re-discovery. Production builds contain none of this code.

## 0.26.0 (2026-10-15)

### Breaking: an `ssr: false` loader's `push(promise)` and `.defer()` bake into the PPR shell ([#1182](https://github.com/rangojs/rango/issues/1182))

Migration: a value that must stay per request on a `ppr` route comes from a
loader without `ssr: false`. Nothing has to read it, so it needs no
`loading()`:

```ts
// Before: per request on a HIT (after hydration).
const Product = createLoader(async (ctx) => {
  const product = await db.product(ctx.params.id);
  ctx.use(Notes)(db.stockNote(product.id));
  return { product };
});

// Now that push bakes with the shell. Keep it live from the live lane:
const StockNote = createLoader(async (ctx) => {
  ctx.use(Notes)(db.stockNote(ctx.params.id));
  return null;
});
path("/product/:id", ProductPage, { name: "product", ppr: true }, () => [
  loader(Product, { ssr: false }), // bakes: data and its title
  loader(StockNote), // live lane: runs every request; on a HIT, after hydration
]);
```

**Before.** A promise an `ssr: false` loader pushed to a handle on a `ppr`
route was never in the shell. A document MISS had the value, but every shell
HIT's HTML did not: a title pushed to `Meta` as a promise was missing for
crawlers and link previews, and the HIT's own run of the loader set it after
hydration, next to the data the shell had pinned from another run.

```ts
const Grid = createLoader(async (ctx) => {
  const payload = await loadGrid();
  ctx.use(Meta)(payload.seo.then((seo) => ({ title: seo.title })));
  return payload.data;
});
// HIT HTML: <title>My Store</title> (the layout's), then the loader's after hydration.
```

**Now.** On a document request the values an `ssr: false` loader pushes, and
those of the loaders it awaits, settled or promise, are resolved before the
first flush, and a shell stores and serves exactly the values its capture's
document rendered. A pushed promise is judged by the value it settles to, as
`push(await promise)` would be: one that settles to a value holding a promise
stays live. What an affected app sees:

1. The value is in every HIT's HTML and hydration data: the `<title>` and
   meta of the example above are in the shell.
2. It is the capture's value for the shell's lifetime (TTL, then SWR), and
   leaves with the shell (TTL, tags, `updateTag()`). An app that pushed a
   promise to keep a value per request on a HIT, as the `/ppr` skill taught,
   now sees it frozen; see the migration above.
3. A pushed promise that rejects, or settles after `ppr.captureTimeout`,
   refuses the capture and keeps the route on MISS, with a warning that names
   the loader and the handle (`the promise the loader "…" pushed to the
handle "…" rejected during capture`, or `… did not settle within
ppr.captureTimeout`). Before, the shell was stored without the value. A
   rejected push also no longer leaves an unhandled rejection at capture,
   which ended a Node process that had no `unhandledRejection` handler.
4. Fewer loader runs: a pinned loader's body no longer runs on every HIT and
   on every navigation that replays the shell because of a promise push.
5. Shells stored before the upgrade are not served after it. The upgrade
   changes every router's build versions, which key its stored shells
   ([#1034](https://github.com/rangojs/rango/issues/1034)), so each page is
   captured again under the new rule. This release also removes the
   `version` override, the one way to keep old shells across an upgrade
   ([#1183](https://github.com/rangojs/rango/pull/1183)).

| A ppr route's loader pushes                         | Shell HIT before                    | Shell HIT now                     |
| --------------------------------------------------- | ----------------------------------- | --------------------------------- |
| `ssr: false`, `push(promise)` or `.defer()`         | after hydration, from the HIT's run | in the HTML, the capture's value  |
| `ssr: false`, a settled value                       | in the HTML                         | in the HTML (unchanged)           |
| `ssr: false`, a value holding a promise             | after hydration                     | after hydration (unchanged)       |
| `ssr: false`, a promise that rejects or is too slow | shell stored without it             | no shell: the route stays on MISS |
| no `ssr: false` (the live lane), anything           | after hydration                     | after hydration (unchanged)       |
| a handler, anything                                 | in the HTML                         | in the HTML (unchanged)           |

Document MISSes, client navigations without a shell, routes without `ppr`
and actions are unchanged: an action that re-runs the loader still replaces
the baked value.

### Breaking: the `version` override is removed from `createRouter`, `createRSCHandler`, `CFCacheStore` and `VercelCacheStore` ([#1183](https://github.com/rangojs/rango/pull/1183))

Before: `version` pinned a router's or a store's cache keys, and a changed value cleared them.

Now: the build versions are the only versions. Each router's cache is keyed by its own built code, so a deploy that does not change a router keeps its cache, and an upgrade, this one included, starts it fresh. `router.version` and the `version` field on `CreateRSCHandlerOptions` are gone with it. To clear a cache on demand, call `updateTag()` / `revalidateTag()`, or on Vercel keep a deployment-scoped `getCache({ namespace })`. `getCacheVersions()` (for custom stores) and `setBuildVersions` in `@rangojs/router/testing` are unchanged.

Migration: delete the option.

```ts
// Before
const router = createRouter({ id: "shop", version: "release-7" });
const store = new CFCacheStore({ ctx, kv, version: "release-7" });

// Now
const router = createRouter({ id: "shop" });
const store = new CFCacheStore({ ctx, kv });
```

A patched dependency (pnpm `patchedDependencies`) or a git dependency whose files change while its version stays the same is still not seen by the build versions; invalidate the affected tags when you deploy one.

### Fixed: a page mounted through `include()` gets the `ssr: false` behavior of the layouts above it ([#1179](https://github.com/rangojs/rango/issues/1179))

**Before.** `loader(Def, { ssr: false })` and `loading(fallback, { ssr: false })`
on a layout lost their document-request behavior for a page that `include()`
mounted under that layout. The same page declared directly under the layout
was fine. With `ppr` on the included page, its shell was never stored when the
layout's `ssr: false` loader was read outside `<Suspense>` (a store chrome
calling `useLoader()`): every capture logged `produced no usable shell` and
the page stayed on `x-rango-shell: MISS`. Without `ppr`, the document streamed
the layout's `ssr: false` loader instead of awaiting it before the first flush,
and rendered the layout's `ssr: false` fallback.

```tsx
urls(({ layout, loader, path, include }) => [
  layout(StoreLayout, () => [
    loader(ChromeLoader, { ssr: false }),
    path("/direct", Page, { name: "direct", ppr: true }), // MISS, then HIT
    include("/section", sectionUrls, { name: "section" }), // its ppr page: MISS on every request
  ]),
]);
```

**Now.** A page under `include()` gets what the same page declared directly
under the layout gets: the layout's `ssr: false` loaders are awaited before the
first flush and bake into a `ppr` shell, and its `ssr: false` fallback is left
out of the document. A `clientUrls()` group, which only mounts through
`include()`, gets the same. Client navigations are unchanged. Nothing to change
in your code.

## 0.25.0 (2026-10-14)

### Breaking: a global-middleware rewrite of a server action or form post moves it to the target; `rewrite(...).disallowMutations()` keeps the old refusal

Migration: a lock that throws `rewrite()` for every method must refuse
mutations itself. Add `.disallowMutations()`, or return a `Response` for
requests other than GET and HEAD:

```ts
router.use(async (ctx, next) => {
  if (!locked || ctx.pathname === "/maintenance") return next();
  throw rewrite("maintenance").disallowMutations();
});
```

**Before.** A page that global middleware reached through `throw rewrite()`
could not call a server action or post a no-JS form. Its POST went to the
visitor's URL, the same middleware rewrote it, and the router refused that
rewrite before the action ran: the request failed with `rewrite("…") is not
supported here: middleware threw it while handling a non-GET request`. A
routing rewrite (a multi-tenant host, an A/B split, a URL with no route of
its own) had to move into route middleware, or skip mutations and leave the
action on the visitor's route. A plain `fetch` POST to an API route a global
rewrite renamed failed the same way.

```ts
router.use((ctx) => {
  throw rewrite(`/tenants/${tenantOf(ctx)}${ctx.pathname}`);
});
// The tenant page renders; its <form action={save}> fails with the error.
```

**Now.** A global-middleware rewrite of a mutation moves the request to the
target before the action runs. The target's global middleware runs with the
POST and its body, then the action runs once, then the target's route
middleware and render, as for a direct post to the target. This works in JS
and no-JS, and the page keeps its layout and state. The same rewrite of a
non-action POST, PUT, PATCH or DELETE reaches the target's response route
with its body. A JS server action moved to a response route or to a path
that redirects is an error before it runs, naming the rule (`A rewrite of a
server action or form post must target a page route`), as one after the
action already was; served, it dropped the action with no report.

`rewrite(...).disallowMutations()` returns a copy that keeps the refusal: a
non-GET request is an error before the action runs, reported through
`onError` with phase `"routing"`. Its message reads `rewrite("…") refused a
mutation: .disallowMutations() was set`, so an alert or test that matched
the old `is not supported here` text must match the new one. GET and HEAD
rewrite as usual. It chains with `.shell()` in either order. Thrown from
route middleware it cannot refuse anything, because route middleware runs
after the action: the render moves to the target, dev logs a warning on
each throw, and production logs one `console.error`.

| Global middleware throws, for a mutation | Before                       | Now                                                 |
| ---------------------------------------- | ---------------------------- | --------------------------------------------------- |
| `rewrite(target)`                        | error before the action runs | moves to `target`; the action runs there            |
| `rewrite(target).disallowMutations()`    | (did not exist)              | error before the action runs                        |
| a `Response` for non-GET requests        | the `Response`               | the `Response` (unchanged)                          |
| `rewrite(target)` only for GET requests  | the action runs at the URL   | the action runs at the URL (unchanged; rewrite all) |

Loader fetches still refuse every rewrite, and route-middleware rewrites
behave as before.

Global middleware that reads a mutation's body itself (`await
ctx.request.text()`) and then throws `rewrite()` gets an error before the
action runs, since the moved action would get no arguments: read
`ctx.request.clone()` instead. Global middleware runs once per pass, so on
the target's pass it sees the moved POST again, with `ctx.rewrittenFrom`
set: a body check must not skip that pass. `runMiddleware` reports the
choice as `result.rewrite.mutationsDisallowed: true`; a plain rewrite's
`result.rewrite` has no such field, so a `toEqual({ pathname, search })` on
it still passes.

### Breaking: a loader that throws while it re-runs after a server action throws at its read, and the action resolves

Migration: code that caught the rejection of `await action()` to learn that
the page could not refresh reads `useAction(action).revalidationError`, or
catches the error where the data is read, with an error boundary.

Before: the action ran and returned, but where the loader's error landed
depended on the route. On a `clientUrls()` route, or a `urls()` route without
`loading()`, `await action()` rejected with the loader's error, and a
`<form action>`, `useActionState` or `useTransition` call handed that
rejection to the nearest React error boundary above the form (the router's
root one if the app had none), which replaced the page. On a `urls()` route
with `loading()` the call resolved and the router's root boundary replaced
the page, skipping any boundary inside the route. Under an `errorBoundary()`
its fallback replaced the route, skipping a boundary of yours nearer the
read.

```tsx
const result = await saveStock(sku); // rejected: "stock service unavailable"
```

Now it behaves as a navigation does, on every route and from every call
site. The call resolves with the action's return value. The loader throws at
its `useLoader` read, and the nearest boundary to the read catches it: your
React error boundary around the read, else the `errorBoundary()` that covers
the route, else the router's root one. Everything outside that boundary keeps
its React state, and loaders that re-ran without error commit in the same
commit. The error is reported to `onError` on the server, as before, and in
the browser as the new `revalidationError` field of `useAction()`, with
`error` left `null`:

```tsx
<StockBoundary>
  <StockList /> {/* useLoader(StockLoader) throws here */}
</StockBoundary>;
const result = await saveStock(sku); // { saved: true }
const { error, revalidationError } = useAction(saveStock);
// error: null, revalidationError: Error("stock service unavailable")
```

Every refetch the router runs for an action (after several actions at once,
after a navigation during it, after an HMR update) follows the same rule and
reports to the `revalidationError` of the action that ran it; with several
actions at once, that is the one whose refetch covers them all. A loader that
throws `notFound()` or `redirect()` keeps its path: a `redirect()` (a deleted
record's page) replaces the route's content and navigates, and the layouts
above keep their instance. A no-JS form post is unchanged. Not covered yet:
an `intercept()`'s loaders and a parallel slot's loaders under its own
`loading()`, which are decoded above the slot's content.

### Breaking: `intercept()` no longer takes `middleware()`; the target route's middleware runs for the modal

Migration: move the intercept's middleware into the target route's
`middleware()`, which runs for the modal too, or into its loaders. A value the
intercept's loaders read with `ctx.get()` is set by the route's middleware.

Before: an intercept's own middleware ran only when the modal rendered live.
A runtime `cache()` hit or a `Prerender()` target served the modal without
it, so a guard in it was skipped there and a loader reading its `ctx.set()`
got nothing.

```tsx
path("/photos/:id", PhotoPage, { name: "photo" }),
intercept("@modal", ".photo", PhotoModal, () => [
  middleware(requireViewer), // skipped on a cache() hit
  loader(PhotoLoader),
]),
```

Now `intercept()` throws when the routes are defined, for `middleware()` in
its use() or in its handler's `.use`:

```text
middleware() is not valid inside intercept("@modal", ".photo") use() (including the handler's .use): move it to the route's middleware() (it runs for the modal too) or into the loaders.
```

The target route's middleware runs on every request that renders the modal,
cache hits and prerendered targets included:

```tsx
path("/photos/:id", PhotoPage, { name: "photo" }, () => [
  middleware(requireViewer), // runs for the page and the modal
]),
intercept("@modal", ".photo", PhotoModal, () => [loader(PhotoLoader)]),
```

Work that belongs to the modal alone goes in the intercept's loader.
`clientUrls()` intercepts never accepted `middleware()` and are unchanged.

### Changed: prefetch responses no longer carry `Cache-Control`; `prefetchCacheTTL` sets only the in-memory TTL

**Before.** A successful prefetch answered with
`Cache-Control: private, max-age=<prefetchCacheTTL>` (300 seconds by
default), so the browser's HTTP cache kept a second copy next to the router's
in-memory prefetch cache. A click whose in-memory prefetch was gone, and a
prefetch of the same URL from a new document, could be answered from it
without a request.

**Now.** No prefetch response carries `Cache-Control`. `prefetchCacheTTL`
bounds only the in-memory prefetch cache, which serves clicks as before. A
prefetch from a new document, and a click after the in-memory entry expired or
was evicted, ask the server. The browser could keep a prefetch whose render
failed after its 200 had gone out, and answer later requests with it (see the
next entry). Nothing to change in your code.

### Fixed: a prefetch whose render failed is never kept

**Before.** A `<Link>` prefetch whose page failed was kept and served:

- A handler that threw before the response started answered 500, and a
  not-found 404, both with the prefetch `Cache-Control`. The router dropped
  them, but the click's fetch of the same URL was answered from the browser's
  HTTP cache with the error for up to 300 seconds, even after the route
  recovered.
- An error after the response started (a loader that threw, a handler under
  `loading()` recovered into its `errorBoundary()`, an async server component
  that threw under `<Suspense>`) arrived inside a 200. The router kept that
  prefetch as finished and served the error to every click on the link for
  `prefetchCacheTTL` without a request, and the HTTP cache answered a later
  document's prefetch of the URL with the same bytes (#1170).

**Now.** A prefetch whose render reported an error is not kept anywhere. The
server ends it cleanly with one more Flight row that React skips, and the
router drops it: never served, never reused. The click sends its own request
and shows the page as it is now: the recovered content, or the error at its
boundary if it fails again. A click that took the prefetch over while it was
still streaming renders it as it arrives, with the error at its boundary, as a
plain click would. A loader's `redirect()` or `notFound()` is not an error.
Nothing to change in your code.

### Fixed: the document cache no longer stores a page whose loader threw

**Before.** `createDocumentCacheMiddleware()` refused a response whose render
reported an error, but a loader that threw was not one: its error renders in
place as a value, inside a 200. A navigation (`?_rsc_partial`) whose loader
failed was stored with the error and served to every later navigation on that
key until the entry expired, and a failing stale refresh replaced a healthy
entry with it. A document did the same when the failing loader was
`ssr: false` with an `errorBoundary()`, and `router.prerender()` reported that
document as warmed.

**Now.** A loader error counts as a render error. The document cache stores
nothing, the next request renders again, and a stale entry keeps serving
until a refresh succeeds. `router.prerender()` answers `render-failed` for it.
`notFound()` and `redirect()` thrown from a loader are not errors and change
nothing.

### Fixed: a click on a link whose prefetch is still streaming 30 seconds later keeps its pending parts

**Before.** The router aborts a prefetch that is still streaming 30 seconds
after it started, so that a stalled server cannot hold the link's prefetch
forever. It did so even when a click had already taken that prefetch over.
A page reached by such a click (for example one with a slow loader under
`loading()`) lost its pending parts to the abort: they showed an error
instead of arriving.

**Now.** Once a click takes over a prefetch, the click's stream runs to its
end, however long it takes. A prefetch nobody clicked is still aborted after
30 seconds and can be prefetched again. A prefetch whose response has not
started 30 seconds in is also still aborted, and the click then sends its own
request. Nothing to change in your code.

### Fixed: a build of an app with `"sideEffects": false` keeps its clientUrls() revalidate() predicates

**Before.** When the app's own `package.json` said `"sideEffects": false`,
`vite build` dropped the module that registers the `revalidate()` predicates
of a `clientUrls()` group, since the group reaches it only through a bare
import. Every route of the group then answered 404, with "has no server
registration" reported to `onError`. Dev was unaffected, so this showed only
once the build was deployed (#1149).

**Now.** The registrations are in the server build whatever the app's
`sideEffects` field says, and the group's routes answer as in dev. An app that
added a plugin returning `moduleSideEffects: "no-treeshake"` for
`?rango-revalidate` ids to work around it can remove that plugin. The routes
manifest and the loader manifest also stay in a build whose
`treeshake.moduleSideEffects` is `false`, which dropped them before and made
the server fail at startup.

### Fixed: a server action from a page whose route middleware rewrites only GETs re-renders that page

**Before.** Route middleware wraps only the render after a server action or a
no-JS form post, but its `ctx.request` was still the POST. A routing rewrite
written for page requests only:

```tsx
middleware((ctx, next) => {
  if (ctx.request.method !== "GET") return next();
  throw rewrite(`/items/${ctx.params.slug}`);
});
```

let the render after the action through as the rewriting route. The action
ran once, then the client replaced the page on screen with the rewriting
route's markup (JS), or the server answered the form post with that page
(no-JS).

**Now.** Around the render after an action, route middleware sees the page's
GET: `ctx.request.method` is `"GET"`, with no body and no `content-type`. The
rewrite above fires, and the render moves to the target, as it already did
for a rewrite of every method: the target's global and route middleware run,
the action is not run again, and the page keeps its layout and state.
Global middleware still sees the POST, since it wraps the action.

**Side effects.** A route middleware that branches on `ctx.request.method` or
reads the form body takes its GET branch around the render after an action,
and reads no body. That code ran after the action had committed, so it never
guarded the action: guard mutations in global middleware (a returned
`Response`, or `rewrite(...).disallowMutations()`) or inside the action.
A response header that branch sets (a public `Cache-Control`, for example)
now lands on the action's response too. If a header must stay off mutation
responses, set it from global middleware, which still sees the POST.
`getRequestContext().request` is still the POST.

### Fixed: `useNavigation()` reaches `idle` in the commit that brings the new URL ([#1164](https://github.com/rangojs/rango/issues/1164))

**Before.** On a navigation React holds on screen while the destination
loads (a search-param change on the same route, a `transition()` route, with
or without a view transition), `useNavigation()` reported `state: "idle"` as
soon as the response arrived, while `useSearchParams()`, `usePathname()` and
`useParams()` kept the page being left until React committed the
destination. A component reading both saw "navigation finished, URL
unchanged" for the rest of the wait, and filter chips that drop their
pending copy on `idle` showed a removed chip again for a moment:

```tsx
const [committed] = useSearchParams();
const idle = useNavigation((nav) => nav.state === "idle");
// after removing "a", before the page commits:
// idle: true, committed: "tag=a&tag=b"
```

Without a selector, `useNavigation()` also turned `idle` (and `isStreaming`
`false`) ahead of the page when the response stream ended before React
committed it.

**Now.** For a navigation on its own, `idle` commits together with the
destination's URL and params, read through a selector or through the full
state, and `useNavigation().location` moves in that commit too (a component
that first mounts during the wait still reads the destination's URL, #1046).
`state` stays `"loading"` while React keeps the page being left on screen, so
a spinner bound to it ends when the new page shows. An abort or a failure
returns it to `"idle"` at once; a newer navigation keeps it `"loading"`.
A value that moves while neither the state nor the URL does (`pendingUrl` as
the response starts streaming, `isStreaming` as it ends) commits with the page
when the reader also has a change React holds, and at once otherwise; it starts
no view transition of its own. Nothing to change in your code.

Not covered yet, as before: a server action, or a second navigation that is
started and aborted, while React still holds a navigation's page brings
`idle` to the screen with the URL being left.

### Changed: `renderRoute`'s `navigate()` reports the navigation through `useNavigation()`

**Before.** `router.navigate()`, and a `<Link>`, `useRouter().push` or
`useSearchParams()` setter inside the rendered tree, never started the
navigation lifecycle: `useNavigation().state` and `useLinkStatus().pending`
stayed `"idle"`, and the first call warned about it.

**Now.** It drives the lifecycle as a click does in the browser:
`useNavigation()` reads `"loading"` from the call, rendered before the
commit, and `"idle"` with the commit, which React holds for a `transition()`
route whose loader seed is still pending. `useLinkStatus().pending` is true
for a link to the destination until the commit is handed to React. The
warning is gone. A test that asserted `"idle"` after `await
router.navigate()` still passes; one that asserted `"idle"` while a held
navigation was pending now reads `"loading"`, as the browser does.

### Fixed: a no-JS form post whose action throws renders its error boundary inside route middleware

**Before.** When a server action posted by a form without JavaScript threw,
the router rendered the route's `errorBoundary()` before the route's
middleware ran. A value the middleware set with `ctx.set()` was missing in
the boundary, a header it set was missing on the response, and a guard in it
did not run for the error page. With JavaScript, the same error rendered
inside the middleware. On a page that route middleware reached with
`throw rewrite()`, the rewrite never fired, so the no-JS error showed the
rewriting route's boundary instead of the page's.

```tsx
path("/items/:id", ItemPage, { name: "item" }, () => [
  middleware(async (ctx, next) => {
    ctx.set(Shop, await loadShop(ctx));
    await next();
  }),
  errorBoundary(() => <ItemError />), // reads Shop: undefined without JavaScript
]);
```

**Now.** The boundary renders inside route middleware with JavaScript or
without: it reads what the middleware set, the response carries the
middleware's headers and cookies, and a guard that returns a `Response`
answers in place of the error page. On a rewritten page the error shows the
target's boundary, rendered inside the target's middleware. The action still
runs once, before route middleware. A form body that does not parse renders
its boundary the same way, and `onError` reports it once (it reported it
twice when a boundary rendered). Nothing to change in your code.

### Changed: `LateHandlePushError` names `.defer()` as the way to push from an async component

A server component that pushes a handle after an `await` (a title, a crumb)
still throws `LateHandlePushError`; that is the design. The message now says
what to do instead: push from the route or layout handler, or reserve the
slot there with `ctx.use(Handle).defer()` and resolve it from the component
(`/breadcrumbs`, "Deferred content"). Production keeps the generic Server
Components error. Nothing to change in your code.

### Fixed: a loader that throws on a fully prefetched click or on Back/Forward throws at its read, as on a plain click

A plain click already threw a failing loader's error at its `useLoader` read,
where your error boundary caught it. A click whose prefetch had finished, and
Back/Forward onto a page restored from the history cache, took another path:

- A fully prefetched click replaced the whole page, layouts included, with
  the router's root error page.
- Back/Forward onto a page whose loader had failed fetched the page again.
  Without `loading()` on the route, the page you left stayed on screen under
  the restored URL; with `loading()`, the root error page replaced it.

```tsx
<StockBoundary>
  <StockList /> {/* useLoader(StockLoader) throws */}
</StockBoundary>
// prefetched click: root error page, layout remounted
```

Now these navigations behave as a plain click: the error throws at the read,
the nearest boundary there catches it (your error boundary, else the route's
`errorBoundary()`, else the router's root one), and the layouts keep their
instance and state. Back/Forward restores the page from the history cache as
it was shown, error included, without a request. A loader `redirect()` on
these navigations replaces only the route's content and navigates. The same
holds when a click renders cached segments and when you leave an intercept.
The background refresh after Back/Forward onto a stale page is the
exception: a loader that fails there now leaves the page you are looking at
on screen on every route, and the browser console logs
`[Browser] Background revalidation failed`. Before, only a route without
`loading()` or `errorBoundary()` kept it; with `loading()` the root error
page replaced it, and with `errorBoundary()` its fallback did. Not
covered yet, as for actions: an `intercept()`'s loaders and a parallel
slot's loaders under its own `loading()`.

### Fixed: the background refresh after Back/Forward keeps the page when the server answers it with a full page

The refresh after Back/Forward onto a stale page keeps the page on screen
when a loader it re-ran fails (above). The server answers that refresh with
a full page instead of a partial one when the request arrives without the
URL of the page it was sent from (a proxy that drops the
`X-RSC-Router-Client-Path` and `Referer` headers). On that answer the
loader's error still showed at its read, and the failed page was stored for
the next Back. Now that answer keeps the page as well: nothing on screen
changes, the browser console logs `[Browser] Background revalidation failed`,
and the entry stays stale, so the next Back refreshes it again.

### Fixed: an `errorBoundary()` fallback clears when a later action or navigation re-runs its loader without error

A loader's failure that showed its `errorBoundary()` fallback, on a
navigation or (now) after an action, kept the fallback on screen until the
route or its params changed, even after a later action or same-route
navigation re-ran the loader successfully. Now the fallback clears in the
commit that brings the loader's new data, whether the loader is the route's
own or a layout's that the route reads. A commit that did not re-run the
loader keeps it, and nothing else on the page remounts.

### Added: each transition commit carries its kind as a transition type: `push`, `replace`, `pop`, `action`, `revalidate` ([#1165](https://github.com/rangojs/rango/issues/1165))

A `<ViewTransition>` class map can now tell a link navigation from a server
action's revalidation. Every commit the router runs in a transition adds its
`transition({ when })` kind as a React transition type, before the types it
carried already (`navigation`, `navigation-back`, `action`):

```tsx
<ViewTransition update={{ push: "page", replace: "page", default: "none" }}>
  <ProductGrid />
</ViewTransition>
```

or on the route:

```ts
path("/*", Pages, () => [
  transition({
    viewTransition: "auto",
    update: { push: "page", replace: "page", default: "none" },
  }),
]);
```

Navigations animate, and action revalidations (`action`) and background
refreshes (`revalidate`) stay still.

Before: a filter or sort change, a link between two pages of one catch-all
route, and a fully prefetched click committed with no type. A server action's
revalidation also committed with none, with or without `transition()`; only
the refetch it runs after several actions at once carried `action`. A map
keyed by type could not tell a filter change from an add-to-cart.

| Kind         | Commits                                                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `push`       | A link, `router.push()`, `navigate()`: the same-route content hold, a fully prefetched click, an intercept, the commit after a `clientUrls()` optimistic swap |
| `replace`    | `router.replace()`, `<Link replace>`                                                                                                                          |
| `pop`        | A back/forward: one that refetches, and under `transition()` one restored from the history cache (next entries)                                               |
| `action`     | A server action's revalidation and its error-boundary commit                                                                                                  |
| `revalidate` | `router.refresh()`, a stale entry's background revalidation                                                                                                   |

- Tagging alone animates nothing. React starts a view transition only where a
  `<ViewTransition>` resolves a class other than `none` for the commit's
  types, so a page with no map keyed by these names animates as before.
- A commit outside a transition carries no type: a cold click that mounts new
  segments, a `when` that returned `false`, and a back/forward restored from
  the history cache on a route without `transition()`, which commits inside
  the popstate event.
- Under `transition()`, a stale entry's revalidation also carries `action`, as
  before. Key `revalidate: "none"` to keep an `action` map off it.
- The types reach the commit that brings the page. React keeps one queue of
  transition types per root, and the first transition commit after a
  navigation takes the whole queue. No router hook update takes them first:
  `useHandle()` and `useSegments()` commit with the page, and a
  `useNavigation()` value that moves while neither the state nor the URL does
  (`pendingUrl` when the response starts streaming, `isStreaming` when it
  ends) commits with the page while the reader has a value React holds, and
  urgently otherwise, so it starts no view transition of its own. This also
  fixes the existing `navigation` type, which a page often lost the same way
  (see [#1164](https://github.com/rangojs/rango/issues/1164) and the next
  entry). A transition your own code starts while React holds a navigation's
  page can still take them.

### Fixed: Back/Forward restored from the history cache runs a view transition under `transition()`

**Before.** A back/forward the router restored from its history cache never
animated, even on a `transition()` route with a shared `<ViewTransition>`
(a list tile and its detail hero, say): the page swapped at once. React
commits a transition started inside the `popstate` event synchronously, and
starts no view transition there. The `navigation-back` type the router added
stayed queued and went to the next transition commit, usually the next link
click, which then carried `navigation-back` too.

**Now.** Under `transition()` the restore commits on the next task, in a view
transition whose types are `pop` and `navigation-back`, so a map such as
`{ "navigation-back": "slide-right" }` or `{ pop: "page" }` animates Back and
Forward. The saved scroll position is restored in that commit, before the
view transition takes its new snapshot, so the page animates in where you
left it. The page being left stays on screen for that one extra task, and the
location hooks change with the restored page.

- A traversal the browser animated itself, such as the iOS Safari or Chrome
  Android back swipe (`PopStateEvent.hasUAVisualTransition`), commits at once
  and is not animated a second time. It adds no type.
- Without `transition()` the restore still commits inside the event, with no
  view transition and no type.
- So does an entry whose scroll the browser restores itself: a document
  without `<Html.ScrollRestoration>` (Rango's default document renders it),
  or an entry created before it mounted. The browser restores that scroll
  right after the event, so the restored page has to be on screen by then.
- A second Back or Forward before the first one's restore commits wins: the
  first restore is dropped. Each entry also keeps its own scroll position
  now; a rapid double Back used to save the page on screen under the entry it
  skipped, so Forward restored that entry at the wrong position.

### Fixed: a navigation's title, breadcrumbs and `useSegments()` commit with its page

**Before.** On a navigation React holds on screen while the destination
loads (a `transition()` route, a same-route search change, a handler that
awaits its data), the destination's `Meta` title, its `Breadcrumbs` crumbs and
every other `useHandle()` value committed as soon as the response brought
them, over the page being left. On a page whose handler awaits its data after
its pushes that lasted the whole wait (about 800 ms in the e2e fixture). A
`useSegments()` reader of the full state showed the destination's location
early in the same way. That early commit also took the page's transition
types, so a `<ViewTransition>` keyed by them did not animate the page.

**Now.** Handle values and `useSegments()` commit with the page they belong
to, so nothing shows the destination over the page being left. On a page
that commits urgently (a click that mounts new segments, as most first visits
do), a value that arrives before React renders the page commits with it, and
the page's effects read it: an analytics `page_view` fired from an effect
keyed on `usePathname()` carries the new page's handle metadata and
`document.title`. On a page React holds in a transition (a `transition()`
route, a same-route search change, a fully prefetched click), a value that
arrives during the wait is applied right after the page commits, in the same
task, before the browser paints; an effect that runs on the URL change
alone can read the previous page's value. That is by design: handle values are
async, and `push(promise)` resolves whenever it resolves, possibly well after
the page, with the previous value on screen until then. To tie a value to a page
(an analytics `page_view`), put the path in the value
(`ctx.use(PageView)({ path: ctx.pathname + ctx.url.search })` from a root
`parallel()` slot with `revalidate(true)`, collected to the last item) and key
the effect on the value, deduped by path; it then fires once per page for sync
and async values alike and not for an action's revalidation. See the hooks
skill, `useHandle`, "When handle values change (by design)". A crumb whose `content` is a promise read with `use()` inside
`<Suspense>` never holds the page: the page changes when its response arrives
and only the crumb's content waits, whether the crumb keeps its `<Suspense>`
across pages or mounts a new one.

### Added: `readAction()` on `serveShellRequest()`'s result

For an `action` request, `result.readAction()` reads the call's answer as
the browser does: `{ ok, result, revalidationError }`, where
`revalidationError` is the error of the first loader that threw while it
re-ran in the action's revalidation, the value
`useAction(action).revalidationError` reports (`null` when none did).

```tsx
const answer = await (
  await serveShellRequest(router, "/stock", {
    action: { ref: saveStock, id: "src/actions/stock.ts#saveStock", segments },
  })
).readAction();
// { ok: true, result: { saved: true }, revalidationError: Error(...) }
```

### Fixed: loader `ctx.reverse` and `getRequestContext().reverse` accept the params the runtime fills

In a typed app, `ctx.reverse("account.settings")` in a loader, or
`getRequestContext().reverse("account.settings")` in a server action, failed
with TS2769 when the route has params, although at run time both fill them from
the matched route (as handlers do). You had to thread `ctx.params.accountId`
by hand.

Before:

```ts
const SettingsLoader = createLoader(async (ctx) =>
  ctx.reverse("account.settings", { accountId: ctx.params.accountId }),
);
```

After:

```ts
const SettingsLoader = createLoader(async (ctx) =>
  ctx.reverse("account.settings"),
);
```

Explicit params still win and unknown param names still error. Before the
route match (global middleware ahead of `next()`) nothing is filled, so a
required param still throws `Missing param`; middleware `ctx.reverse` is
unchanged (global names, no fill).

### Changed: a rewritten request to a `ppr` route renders live unless the rewrite picks a shell with `.shell()` ([#1146](https://github.com/rangojs/rango/issues/1146))

A middleware that rewrites to a `ppr` route (`throw rewrite("item", { id })`)
used to read and capture the target's shared shell. A warm visit then showed
the target's path in `usePathname()` while the address bar showed the
visitor's, so the page mismatched on hydration and React rendered it again,
while a cold visit did not. A value the middleware set before the throw was
baked into the shell that every direct visitor of the target got.

Now a URL's shared shell is read and written only by requests on that URL. A
rewritten request renders live at the visitor's URL on every visit, and the
target's shell is captured by direct visits (or a `router.prerender()` warm)
only. To keep a shell for rewritten requests, choose one on the thrown value:

Before:

```ts
router.use((ctx, next) => {
  const id = publicIds.get(ctx.pathname);
  if (!id) return next();
  ctx.set(PublicPath, ctx.pathname);
  throw rewrite("item", { id }); // served the target's shell
});
```

Now:

```ts
router.use((ctx, next) => {
  const id = publicIds.get(ctx.pathname);
  if (!id) return next();
  ctx.set(PublicPath, ctx.pathname);
  // A shell per public URL, rendered at that URL with ctx.rewrittenFrom set.
  throw rewrite("item", { id }).shell("visitor");
});
```

- `.shell("visitor")`: a shell keyed by the visitor's URL and the target,
  captured with the visitor's location and `ctx.rewrittenFrom`. One shell per
  public URL; the target's own shell stays its own.
- `.shell("target")`: the target's shared shell, as before. Keep it for a
  lock or promo page that renders neither the path nor anything the rewriting
  middleware set.
- No call: no shell for the rewritten request. A navigation to it reports
  `x-rango-ppr-replay: BYPASS; reason=rewritten`.

If you do nothing, rewritten requests to a `ppr` route lose prelude-first
streaming and render like a cache miss. Direct visits keep their shells.
Tests can build the visitor key with `visitorShellCacheKey(router, url,
target)` from `@rangojs/router/testing`. The document cache still serves a
stored target document to a rewritten request.

### Added: `clientUrls()` components carry their own items (`Component.use`), predicates included

A component mounted in a `clientUrls()` group may now declare its own loaders,
skeleton and revalidation rules, as a server handler does with `.use`. Before,
`Dashboard.use` was ignored: the page failed at run time with `useLoader`
"not found in context", and every `path()` that mounted the component had to
repeat its items.

Before:

```tsx
// app.urls.tsx
"use client";
export default clientUrls(({ path, loader, loading, revalidate }) => [
  path("/dash", Dashboard, () => [
    loader(StatsLoader, () => [
      revalidate(({ isAction }) => isAction(StatsActions)),
    ]),
    loading(<DashboardSkeleton />),
  ]),
]);
```

Now:

```tsx
// Dashboard.tsx: no clientUrls() here
import { loader, loading, revalidate, useLoader } from "@rangojs/router/client";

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
// app.urls.tsx
"use client";
export default clientUrls(({ path }) => [path("/dash", Dashboard)]);
```

- `@rangojs/router/client` exports `loader`, `loading`, `revalidate` and
  `transition`, the same functions the builder hands out. Imported from
  `@rangojs/router` in a client module they still throw, now pointing to
  `@rangojs/router/client`.
- A page component's `.use` may return `loader()`, `loading()` and
  `transition()`; a layout's or an intercept's `loader()` and `loading()`.
  The component's items come before the mount site's: an explicit
  `loading()` or `transition()` wins, loaders accumulate. `path()`,
  `layout()` and `intercept()` inside `.use` throw, naming the component:
  routes and their generated types come from the builder's own items.
- A `revalidate()` predicate in `.use` runs on the server. The build hoists
  it from the component's module, with or without `"use client"`, and
  registers it when a group whose routes use the component loads on the
  server, wherever the module sits: behind barrels or in a sibling workspace
  package. Route discovery finds the module from the
  group's own projection, so the registration loads with the group and
  nothing else of the module does, and a lazy `include()` stays lazy. A
  predicate in `node_modules` is not hoisted, and route discovery fails
  naming its loader.
- In dev, editing a component's `.use` refreshes its groups, on the server
  and in the browser, without a restart. A save that leaves every `.use`
  unchanged (a markup edit) stays a Fast Refresh and re-runs no route
  discovery.
- `@rangojs/router/testing`: `rangoUseClientTransform` loads a group's
  `"use client"` project imports as source, so `serveShellRequest` and
  `dispatch` see a component's `.use`, predicates included.
- Not yet: a `createLoader()` definition's own `.use` is still ignored inside
  a group.

### Added: `window.__rango` identifies a Rango page and its router version

Before, nothing in the browser said a page was a Rango app or which release
served it. Now the bundled client entry sets, once before hydration:

```js
window.__rango; // { version: "0.24.2" }, frozen
```

`version` is the exact npm semver of `@rangojs/router` and the object's only
key: no build hash, router id, routes or config. It is informational for
devtools, detection tools and support. The router never reads it, nothing
depends on it, and there is no option to turn it off. It is set from the
bundle, not an inline script, so a CSP or nonce is unaffected.

### Added: `prefetch: false` and `revalidate()` on an `intercept()`'s loaders, in `urls()` and `clientUrls()`

`loader(Def, { prefetch: false })` inside `intercept()` was accepted and
ignored: a prefetch of the intercept's target from its source page ran every
loader of the modal. Now a prefetch from the source skips the flagged loader,
as it does on a route:

```tsx
intercept("@modal", ".photo", PhotoModal, () => [
  loader(PhotoLoader),
  loader(CommentsLoader, { prefetch: false }), // skipped in a prefetch
  loading(<ModalSkeleton />),
]);
```

The click that adopts the prefetch opens the modal at once over the page, with
its `loading()` while one fill request, sent from the source page, runs the
flagged loader. The page under the modal is not re-rendered or remounted. A
modal with no `loading()` shows its slot empty until the fill answers, as a
plain click shows nothing until its response. A hard load of the target, a
click with nothing prefetched, back/forward and an action behave as before.
`loading(fallback, { prefetch: false })` inside `intercept()` is still ignored.

Each loader of an intercept now runs its own `revalidate()`: an action called
from a modal re-runs only the loaders whose predicate says so, and the modal
keeps the data of the others. In `clientUrls()`, an intercept loader's
`revalidate()` was checked by the build and never applied; it now runs on the
server with the same arguments as a route loader's, `actionResult` included,
and `loader(Def, { prefetch: false })` there is honoured too.

An intercept loader that throws on a navigation now reaches the router's
`onError` with `isPartial: true`, as a route loader's error on a navigation
does. It was unset before.

`serveShellRequest({ partial: { interceptSource } })` sends the intercept
source header the browser sends from an open modal and with an intercept's
fill, so a test can serve both.

### Added: `revalidate(true)` and `revalidate(false)` shorthand in `urls()` and `clientUrls()`

`revalidate()` now takes a boolean as well as a predicate, wherever it is
accepted: on a route, layout, parallel or loader in `urls()`, and on a loader
in a `clientUrls()` group, an intercept's loader included in both.
`revalidate(true)` means `revalidate(() => true)`: re-run on every navigation
and action. `revalidate(false)` means `revalidate(() => false)`: keep the
client's copy once it holds one.

Before:

```ts
loader(SessionLoader, () => [revalidate(() => false)]),
loader(TickerLoader, () => [revalidate(() => true)]),
```

Now:

```ts
loader(SessionLoader, () => [revalidate(false)]),
loader(TickerLoader, () => [revalidate(true)]),
```

The decisions are the same as the function form. To defer to the default,
still write a predicate that returns `undefined`: `revalidate(undefined)` and
any other non-function, non-boolean argument now throw when `urls()` is
built. Before, the router called it like a predicate on each request, logged
the `TypeError` and deferred. In a `clientUrls()` module the build leaves a
boolean literal in place, and moves any other argument to the server as
before; an imported boolean (`revalidate(FLAG)`) works there too.
`runRevalidate` from `@rangojs/router/testing` takes the booleans as well.

### Fixed: `useHref`, relative `useRouter().push` and `ctx.reverse` no longer return a URL with a literal `:param`

Five APIs returned a URL that still held a route pattern's `:param` instead
of a value or an error, and the browser then navigated to it.

**Before.** Under `include("/:accountId/:projectId", ...)` at
`/acme/web/board`:

```tsx
const href = useHref();
href("/issues"); // "/:accountId/:projectId/issues"
useRouter().push("issues"); // navigates to "/:accountId/:projectId/issues"
```

In middleware or a response route, `ctx.reverse("account.project.issues")`
with no params object returned `"/:accountId/:projectId/issues"` (with `{}` it
threw). `router.reverse(name)` did the same.

**Now.**

```tsx
const href = useHref();
href("/issues"); // "/acme/web/issues"
useRouter().push("issues"); // navigates to "/acme/web/issues"
```

- `useHref()` fills the mount's params from `useParams()`, as `useReverse`
  does. Relative `useRouter().push`, `replace` and `prefetch` fill them the
  same way, from the committed route params. A static mount works as before.
  A mount param missing from the current match throws `Missing param` when
  the `href` function is called; `push` and `replace` return a rejected
  promise, and `prefetch` skips the target.
- Middleware and response-route `ctx.reverse(name)`, and `router.reverse(name)`,
  throw `Missing param "accountId" for route "account.project.issues"` when
  called with no params object for a route with a required param, as every
  other reverse does. They still do not fill params from the request: pass
  them. An absent optional param is dropped (`/:locale?/blog` gives `/blog`,
  before `/:locale?/blog`), and a bare `*` with no value collapses
  (`/files/*` gives `/files`), as with an explicit params object. A route with
  no `:param` or `*` is unchanged.
- A `Prerender` `getParams()` `ctx.reverse(name)` in a production build
  substitutes the same way as in dev: a missing required param throws
  `Missing param`. Before, the build returned the pattern with no params
  object and left the missing `:param` in the URL with `{}`, while dev threw
  for `{}`.

If you worked around the first two with `useReverse(routes)` or a hand-built
prefix, it keeps working. Code that relied on `ctx.reverse(name)` or
`router.reverse(name)` returning the pattern now throws; write the pattern
string by hand if you need it. The bare `href(path, mount)` function still
appends the mount it is given as-is: pass it a static mount, or use
`useHref()`.

### Fixed: a navigation, prefetch or action from a page middleware rewrote diffs against the route that rendered it ([#1144](https://github.com/rangojs/rango/issues/1144))

**Before.** On a page reached through `throw rewrite()`, the router took the
page you were leaving to be the route the visitor's URL matches, the one that
rewrote. Its params are not the target's, so every navigation from the page,
including a sort change or a link to the page already shown, re-ran the
target's route and every loader under it, and a `revalidate()` that compares
a param never held:

```tsx
path("/*", Fallback, { name: "fallback" }, () => [
  middleware((ctx, next) => {
    if (ctx.pathname.startsWith("/public-")) {
      throw rewrite(`/item/${ctx.pathname.slice(8)}${ctx.url.search}`);
    }
    return next();
  }),
]);
loader(ItemLoader, () => [
  // At /public-1: currentParams { "*": "public-1" }, nextParams { id: "1" }
  revalidate(
    ({ currentParams, nextParams }) => currentParams.id !== nextParams.id,
  ),
]);
```

**Now.** The payload of a rewritten request carries the target
(`metadata.rewriteTarget`, its path and search). The browser keeps it with
the history entry and sends it back (the `_rsc_rt` param) on navigations,
prefetches and server actions from that page, and the server diffs against
the target: at `/public-1`, `currentParams` is `{ id: "1" }`,
`currentUrl` and `nextUrl` are both the target's, and `fromRouteName` is
`"item"`. A navigation from the page holds what the same navigation from
`/item/1` holds. Nothing to change in your code; the workaround of comparing
`context.rewrittenFrom` in a predicate can go.

When the visitor's URL moves to another one that rewrites to the same
target (`/promo/a` and `/promo/b` both to `/landing`), the route and its
loaders re-run, as on a search change, since the page may render
`ctx.rewrittenFrom`; layouts stay held.

A query the address bar and the request write differently (`?q=a,b` against
`?q=a%2Cb`, a space as `%20` against `+`) no longer counts as a search
change, on any page: a navigation to the page already shown re-ran its route
and loaders before.

The param only names the page being left. What renders still comes from the
request's URL and your middleware, so a forged value runs and skips no
middleware. In tests, pass the page's `metadata.rewriteTarget` to
`serveShellRequest` as `partial.rewriteTarget` or `action.rewriteTarget`.

### Fixed: a server action or a no-JS form post from a page route middleware rewrote re-renders that page ([#1145](https://github.com/rangojs/rango/issues/1145))

**Before.** A page reached through `throw rewrite()` in a route's middleware
posts its server actions and no-JS forms to the visitor's URL, so the same
middleware sees them. Route middleware runs after the action, so its rewrite
came too late: the action ran, its change was saved, and then the request
failed with "rewrite() is not supported here: middleware threw it while
handling a non-GET request". The page showed an error for a write that had
happened, and a retry ran it twice.

```tsx
path(
  "/p/:slug",
  () => null,
  {},
  () => [
    middleware(async (ctx) => {
      const page = await getPage(ctx.params.slug);
      throw rewrite("article", { id: page.articleId }); // GET: fine. POST: the action ran, then a 500
    }),
  ],
);
```

**Now.** The same middleware works for every method. The action runs once,
then the response re-renders the rewrite target: its global and route
middleware run (a guard on the target applies), and the page on screen is
revalidated in place, keeping its layout and state, with JavaScript or
without. Nothing to change in your code.

A rewrite in global middleware still refuses a mutation, before the action
runs, so a maintenance lock that rewrites every method never runs a write
under maintenance; return a `Response` for mutations there. Two cases stay
as they are: a route middleware that skips mutations (`if
(ctx.request.method !== "GET") return next()`) still re-renders the rewriting
route after the action, and a page a global rewrite reached still cannot call
an action.

### Fixed: a layout's `ctx.reverse(".name")` links within its own module on every page below it

**Before.** One handler ctx serves the whole request, built from the matched
route's name. A `layout()`, a `parallel()` slot or one of their loaders in a
parent module resolved a local name from the matched route's module first.
With an account module holding a project module, both naming a route
`settings`:

```tsx
const accountPatterns = urls(({ path, layout, include }) => [
  layout(
    (ctx) => <AccountNav settings={ctx.reverse(".settings")} />,
    () => [
      path("/settings", AccountSettings, { name: "settings" }),
      include("/:projectId", projectPatterns, { name: "project" }),
    ],
  ),
]);
// include("/:accountId", accountPatterns, { name: "account" })
```

the account layout linked to `/acme/settings` on `/acme/settings`, and to the
project's `/acme/web/settings` on `/acme/web/issues`. A root layout's
`ctx.reverse(".home")` threw `Unknown route` on every page inside a named
`include()`.

**Now.** A layout, a parallel slot and the loaders declared on them resolve
`.name` in the module where they are declared, on every route below them:
the account layout links to `/acme/settings` on both pages. That holds for
the ctx the layout hands to a component (`<AccountNav ctx={ctx} />`) too. A
route handler and its loaders resolve from the route, as before, also when a
layout's handler starts the route's loader first with `ctx.use()`. Global
names, mount-param autofill and explicit params are unchanged, and so is
`getRequestContext().reverse`, which resolves from the route. To test such a
loader alone, pass
`runLoader(Loader, { routeMap, routeName, declaredIn: "account" })` from
`@rangojs/router/testing`.

A layout's and a slot's `ctx` is now its own object that reads every field
through the route's, so `{ ...ctx }` there no longer copies those fields:
read the ones you need instead. A `"use cache"` function called with a layout's,
slot's or their loader's `ctx` also keys by that module. No extra cold
cache: a router upgrade already starts a new cache version (a dependency
version is part of it). With a store that pins `version`, those entries are
written once more.

### Fixed: a modal keeps the data of a loader that skips `revalidate()` when a link in it opens another modal

**Before.** A link in an open modal to another intercepted route whose modal
reads the same loader (or back/forward between two such modals) re-ran the
loaders whose `revalidate()` allowed it and left out the others, and the
browser dropped the data it held for those: the new modal's `useLoader()`
threw "data not found in context". A server action from the modal was not
affected.

**Now.** The modal keeps the data of every loader the server skipped, on a
navigation as on an action.

### Fixed: a server action from a modal keeps the handle pushes of a loader it did not re-run

**Before.** An action called from a modal re-runs the intercept's handler. A
loader of the intercept whose `revalidate()` answered `false` kept its data,
but its handle pushes (a breadcrumb, a title) were counted as the handler's and
dropped from the page with them.

**Now.** They stay, as a skipped route loader's do.

### Fixed: generated route files list routes in the same order in every locale

**Before.** The order of names in `*.gen.ts` followed the machine's locale
(Czech sorts `ch` after `h`, for one), so two machines could write different
files from the same routes.

**Now.** The order is the same everywhere. Nothing to change in your code.

### Fixed: an unnamed `include()` inside another unnamed `include()` serves its routes ([#1104](https://github.com/rangojs/rango/issues/1104))

Before, with the trie live (every request in `vite dev` and production), the
routes of an unnamed `include()` that sat inside another unnamed `include()`
answered 404, with no warning from the build, `rango generate` or the dev
server:

```ts
// urls.tsx
include("/", publicPatterns), // unnamed

// urls-public.tsx
export const publicPatterns = urls(({ include }) => [
  include("/", signInPatterns), // unnamed, nested: /login answered 404
]);
```

The same cause hit an unnamed `include()` beside a `{ name: "" }` include
that held another unnamed `include()`: when both included modules named a
route alike (`index`), one URL rendered the other module's handler, or 404'd
in production.

Now both shapes serve their own routes in dev and production. Nothing changes
in your code; the `include("/", signInPatterns, { name: "" })` workaround
keeps working. Routes behind unnamed includes still carry internal names
that never reach generated files, `ctx.routeName` or `transition({ when })`.
Those internal names can change with this upgrade, and on-demand prerender
entries are stored under the route name: if you pin `createRouter({ version })`
and use on-demand prerendering under unnamed includes, bump `version` on this
upgrade so a stored page is not served for another route.

If the route trie ever matches a route that no include registered at runtime,
`vite dev` now fails that request with an error naming the route, instead of
a silent 404:

```
[@rangojs/router] The route trie matched "/login" to route "..." under static prefix "", but no include there registered that name at runtime (checked: ...). Build discovery and the runtime named this route differently, so it cannot render. If this follows a route edit, reload the page; if it persists, please report it with your route configuration.
```

### Changed: `dispatch` matches through the route trie, as `vite dev` and production do ([#1107](https://github.com/rangojs/rango/issues/1107))

`dispatch` from `@rangojs/router/testing` matched a router with no trie by
URL pattern alone, while `serveShellRequest` and the router's own handler
build the trie first. So a router answered differently depending on what ran
before: a trailing-slash URL for a route with no `trailingSlash` option
redirected with a 308 on a fresh router, and served the route after a
`serveShellRequest` call on the same router. And a route that only the trie
gets wrong, like the nested unnamed include above, passed in `dispatch` and
404'd in the app.

Now every match goes through a trie: the build manifest's trie when one is
loaded for the router's id, otherwise one built from the router's routes the
way the dev server builds it. `dispatch` builds it when the id has no trie yet,
or when the id's trie came from another router object (routers created with
the same `id` don't share a trie); a trie `serveShellRequest` built for the
same router is reused. What your tests see:

- A route with no `trailingSlash` serves both `/products` and `/products/`
  with no redirect, as production does. Routes with `trailingSlash: "never"`
  or `"always"` still redirect the other form with a 308.

  ```ts
  // path.json("/api/items", handler) with no trailingSlash option
  const res = await dispatch(router, { request: "/api/items/" });
  // before: 308, Location: /api/items (on a router serveShellRequest had not served)
  // now:    200 from the route, before and after serveShellRequest
  ```

- Building the trie runs route discovery: every `include()`d `urls()`
  handler runs once more, and every async include provider
  (`() => import(...)`) is called. A test counting provider calls or handler
  runs counts from after the first `dispatch` on that router. A provider that
  rejects fails the `dispatch`, as it fails `vite dev` and the build.

## 0.24.4 (2026-10-13)

### Fixed: a `clientUrls()` group under a parameterized `include()` renders at the click, and its intercepts open

```tsx
include("/:locale?", shopUrls, { name: "shop" }); // shopUrls: a clientUrls() group
```

**Before.** Under `include("/:locale", ...)`, `include("/:locale?", ...)` or
`include("/:accountId/:projectId", ...)`, every click between the group's
routes (`/en/items/1` to `/en/items/2`) was taken for a click out of the
group: the destination did not render at the click and waited for the server
like a plain link, and an `intercept()` declared in the group never opened its
modal. Under `include("/shop", ...)` the same group did both.

**Now.** These mounts behave like a literal one: the destination renders at
the click, and `useParams()` in it has the mount's params (`locale`) as after
the commit, so `useReverse(routes)` links in it keep the locale. A click that
changes a mount param, such as a locale switch
(`reverse(".item", { itemId, locale: "de" })`), is another instance of the
include: it renders when the server answers, as a plain link does, and a
group's intercept opens only from one of the group's routes with the same
mount params. A URL that a server route outside the group serves, such as a
root `/login` that a group `/:slug` under `/:locale?` also matches, never
renders as the group's route, and opens none of its intercepts. Nothing to
change in your code.

## 0.24.3 (2026-10-13)

### Fixed: a `clientUrls()` `layout()` loader is held across its layout's routes and follows its `revalidate()`, as on a server layout

**Before.** In a `clientUrls()` group, a loader declared on a `layout()` ran
again on every navigation to another route under that layout, whatever its
`revalidate()` said, even `() => false`. A shop layout's cart loader with
`revalidate(({ isAction }) => isAction(CartActions))` ran on every click
between the product list and a product page, and the server's answer waited
for it. With no `revalidate()`, it also ran on every param or search change of
one route, as a route's own loader does.

```tsx
export default clientUrls(({ layout, path, loader, revalidate }) => [
  layout(ShopLayout, () => [
    // Ran on / -> /product/a and on /product/a -> /: now only on cart actions.
    loader(CartLoader, () => [
      revalidate(({ isAction }) => isAction(CartActions)),
    ]),
    path("/", ShopIndex),
    path("/product/:slug", ProductPage),
  ]),
]);
```

**Now.** A group `layout()` loader takes a server layout's revalidation
default. A navigation keeps it, whichever route of the layout it goes to and
whatever params or search change, and an action re-runs it. Its
`revalidate()` decides on every navigation and action, with that default as
`defaultShouldRevalidate`. A loader it holds keeps its data and its handle
pushes, the layout stays mounted with no fallback shown, and the page commits
without waiting for it. A navigation into the layout, from outside the group or
from a group route outside the layout, runs its loaders, as before.

**Upgrading.** A group `layout()` loader with no `revalidate()` that reads the
route's params or search no longer re-runs when they change. Give it a rule,
as on a server layout:

```tsx
loader(ShopNavLoader, () => [
  revalidate(({ currentParams, nextParams, defaultShouldRevalidate }) =>
    currentParams.slug !== nextParams.slug ? true : defaultShouldRevalidate,
  ),
]),
```

**`prefetch: false`.** The flag skips a loader in a prefetch only when the
loader is new to the page. A loader already on screen is never deferred: if
its revalidation (its `revalidate()` or the default) re-runs it, it runs in the
prefetch with the rest of the destination; otherwise it is held. A same-route
navigation (`/product/a` to `/product/b`) already worked this way. A group
`layout()` loader now counts as on screen on every route of its layout, so a
prefetch between those routes runs it only when its `revalidate()` asks.

### Fixed: on a document with an `ssr: false` loader, a `useActionState` form under `<Suspense>` is in the HTML in place ([#1138](https://github.com/rangojs/rango/issues/1138))

**Before.** A no-script document could ship such a `<Suspense>` boundary as
its fallback, even though every loader it read was `ssr: false` and settled.
The form's action is a bound server reference, and React suspends the form
once while it encodes that action, then retries it on its next turn. The
router returned the HTML stream when the shell was ready, before that turn, so
the fallback was sent and the form went to the end of the stream in
`<div hidden>`, swapped in by a script a browser without JavaScript never
runs. On the test fixture it happened on every load, in dev and production.

**Now.** A document whose matched routes have an `ssr: false` loader gives
React up to three more turns to finish such retries before the first flush.
That covers the form, a `formAction` button inside it, and the same form
behind `lazy()`. A document already complete when the shell is ready is sent
at once. A boundary waiting on data still streams its fallback, sent at most
three turns later. Documents without an `ssr: false` loader, navigations and
`streamMode: "allReady"` are unchanged.

## 0.24.2 (2026-10-13)

### Fixed: a `clientUrls()` group layout that reads its own loader keeps the instant page change on navigations between its routes

In a `clientUrls()` group, a `layout()` that reads its own `layout()` loader,
like a shop layout that shows a cart count with `useLoader(CartLoader)`, lost
the group's instant navigation. A click to another route in the group
changed nothing on screen until the server answered, about one round trip
later, instead of showing the destination (or its `loading()`) at the click.
In dev the console also reported `[rango][suspense] I1 swap at read:...` for
the layout's loader. Wrapping the read in an inline `<Suspense>` did not help.

Since 0.24.1 the layout stays mounted across those routes, and on the first
frame its read was handed the destination's pending data, so it suspended and
React held the whole page. Now a loader of a `layout()` that the navigation
keeps reads the data it already has until the server's answer replaces it.
Only the destination's own loaders, and those of layouts it mounts anew, wait
for the server. Nothing changes in your code: the destination shows at the
click again, and the layout keeps its instance and shows no fallback.

### Fixed: a `clientUrls()` click made before the previous click's answer no longer shows the page you left

In a `clientUrls()` group, a second click made before the server answered the
first could bring back the page the first click left, with its old data. On
`/shop/product/a`, a click to `/shop` and then, within one round trip, a click
to `/shop/product/b` showed product A again until the server answered for B:
the group compared B with the page it had committed (product A, the same
route) and treated the click as a same-route navigation, which keeps the
current content. A layout that reads its own loader hid this until the fix
above, because the first click's destination did not show at the click.

Now that click shows B at once, with B's own loaders waiting in its
`loading()` or inline `<Suspense>`, as any other route change in the group
does; a layout's loaders keep their data. A same-route navigation from the
page on screen, like a filter or a tab, still keeps the current content until
the answer arrives.

## 0.24.1 (2026-10-12)

### Fixed: a `clientUrls()` `layout()` keeps its instance across navigations between its routes ([#1124](https://github.com/rangojs/rango/issues/1124))

A `layout()` that wraps several `path()`s in a `clientUrls()` group was
unmounted and mounted again on every move between those paths. Its loaders
were held as their `revalidate()` rules said, but its React state and DOM were
recreated: `useState` reset, an input lost its value, a `<details>` closed, a
scroll container jumped to the top, and an inline `<Suspense>` inside it could
show its fallback again.

Now a layout keeps its instance for as long as a navigation stays under it,
as a server `layout()` around the group's `include()` already did. Only the
route component, and any layout below the point where the two routes' chains
differ, mount anew. Nothing changes in your code. If you moved shared chrome
into a server layout to work around this, you can move it back into the group.

## 0.24.0 (2026-10-12)

### Added: `throw rewrite()` renders another route at the same URL from middleware

A middleware can now answer a request with another route while the address
bar keeps the visitor's URL: a maintenance or lock page, a deploy migration, a
URL override, an A/B or geo split.

Before, the choices were a redirect (the URL changes, and the visitor lands on
`/maintenance`) or a hand-built `Response` (no layouts, no loaders, no
client navigation):

```ts
router.use(async (ctx, next) => {
  if (!locked) return next();
  return redirect("/maintenance"); // the address bar shows /maintenance
});
```

Now:

```ts
import { rewrite } from "@rangojs/router";

router.use(async (ctx, next) => {
  if (!locked) return next();
  throw rewrite("maintenance"); // the address bar keeps /shop
});
```

The maintenance recipe, with the status set by the target and mutations
answered with a `Response`:

```ts
router.use(async (ctx, next) => {
  if (!locked || ctx.pathname === "/maintenance") return next();
  if (ctx.request.method !== "GET") {
    return new Response("Maintenance", {
      status: 503,
      headers: { "Retry-After": "600" },
    });
  }
  ctx.set(Lock, { until });
  throw rewrite("maintenance");
});

path("/maintenance", MaintenancePage, { name: "maintenance" }, () => [
  middleware(async (ctx, next) => {
    getRequestContext().setStatus(503);
    ctx.header("Retry-After", "600");
    await next();
  }),
]);
```

What a rewrite does:

- The request runs again as the target, from the top: global middleware
  matched on the target's path (so a guard scoped to it runs), the target's
  route middleware, its render. Code after `await next()` of the pass that
  rewrote never runs. Guards run on every pass; skip only side effects (a
  counter, a log line) with `if (!ctx.rewrittenFrom)`.
- Throw it before `await next()`: once `next()` ran the route, a rewrite is an
  error ("throw rewrite() before await next()").
- The request context is the same object: a value you `ctx.set()` before the
  throw is readable in the target's middleware, handlers and loaders, and
  cookies and headers you set are on the response.
- `ctx.url`, `ctx.pathname` and `ctx.searchParams` are the target's;
  `ctx.rewrittenFrom` is the visitor's URL (`undefined` when nothing
  rewrote). It is request identity, like `cookies()`: reading it inside a
  `cache()` boundary or a `"use cache"` function throws.
- `usePathname()` shows the visitor's URL on the server and after hydration,
  except when the target's render is one other visitors are served (a page
  the document cache stores, a PPR shell): that render shows the target's
  URL, as a direct visit does, and reads `ctx.rewrittenFrom` as `undefined`.
  The response carries `x-rango-rewrite: <target pathname>`.
- `rewrite("/path?search")` takes a path in your app (basename-prefixed like
  `redirect()`, and kept under the basename), `rewrite("name", params,
search)` a global route name.
- More than 5 rewrites, or a rewrite to the URL the request is on, answers 508
  and reports a `RewriteLoopError` through `onError` (phase `"routing"`).
- Middleware only, by design: a route handler or a loader (`ssr: false`
  included) cannot rewrite, and its throw is an error that points to route
  middleware. A rewrite that depends on data goes in the route's middleware,
  reading the data through a cached function the loader shares:

  ```ts
  path("/product/:slug", ProductPage, { name: "product" }, () => [
    middleware(async (ctx, next) => {
      const product = await getProduct(ctx.params.slug); // cached, shared with the loader
      if (product.discontinued) {
        throw rewrite("discontinued", { slug: ctx.params.slug });
      }
      await next();
    }),
    loader(productLoader),
  ]);
  ```

- Throw it, don't return it: a returned rewrite is an error. Throwing it from a
  server action (use `redirect()`), intercept middleware, or from middleware
  handling a non-GET request (a mutation: return a `Response`) is an error
  that names the rule. A loader fetch
  (`load()`, `useFetchLoader`) under a rewriting middleware rejects with the
  rule as its message.
- A middleware that wraps `next()` in `try`/`catch` rethrows a rewrite with
  `ctx.isRewrite(error)`; the document cache middleware does.
- Register the rewriting middleware before `createDocumentCacheMiddleware()`:
  a cache hit for the visitor's URL would skip the lock. The client's prefetch
  and history caches keep the lock page under the visitor's URL; calling
  `invalidateClientCache()` in the first response a client gets after the
  lock lifts drops it (the `/middleware` skill has the recipe).

Testing: `runMiddleware` reports a thrown rewrite as `result.rewrite`
(`{ pathname, search, routeName? }`) instead of failing. `serveShellRequest`
takes a rewritten page through the full pipeline; `dispatch` re-dispatches
between response routes; `renderRoute` takes `rewrite: "/target"` to render a
rewritten page at the visitor's URL. See `/middleware` → "Rewrite".

### Fixed: `<Link>` and `useRouter()` no longer prefix the basename twice before `?` or `#`

With `createRouter({ basename: "/app" })`, `<Link to="/app?tab=1">`,
`router.push("/app?tab=1")` and the same with `#top` navigated to
`/app/app?tab=1`. They now go to `/app?tab=1`, as `redirect()` already did:
a path that carries the basename followed by `/`, `?`, `#` or nothing is left
as is. Other paths are prefixed as before.

### Fixed: an action whose revalidation render failed no longer makes the next action re-run loaders `revalidate()` would hold

When a loader threw while it re-ran after a server action, on a route without
`loading()` the action call rejected with that error and the router left the
action's tracking entry unfinished for its 100 ms settle window. An action
started in that window counted it as running alongside, and finished with an
extra refetch that left out the segments the failed action had re-rendered,
so their loaders ran as new ones, whatever their `revalidate()` answered for
the second action. `useAction` also reported no error for the rejected call.

Now the failed action is finished as soon as its call rejects: the next action
runs no extra refetch, and `useAction` reports the rejection as the action's
`error`, as it does for an action that throws.

### Fixed: in dev, a document renders a client component a loader's answer draws inside an inline `<Suspense>` in place, as a build does ([#1106](https://github.com/rangojs/rango/issues/1106))

Before: on the dev server, most visibly with `preset: "cloudflare"`, a
document whose inline `<Suspense>` drew a client component from a loader's
answer (a loader returning `{ badge: <PriceBadge /> }`, where `PriceBadge` is a
`"use client"` component) usually flushed the boundary's fallback first and
swapped the content in with a script, so a browser without JavaScript showed
only the fallback. A production build rendered the content in place. The dev server loaded that client component again for every
request and finished after the first flush.

Now: when a document's shell is ready, the dev server waits for the client
components its payload has named and that are still loading, so the boundary
renders in place in dev as in a build. It waits for nothing else: a
`loading()` skeleton or a fallback whose data has not arrived still streams. A loader that settles after the first flush still streams
its fallback, in dev and in a build; `loader(Def, { ssr: false })` guarantees
the loader's data in the document. Production builds are unchanged.

### Fixed: names like `constructor`, `toString` or `__proto__` in a request or in loader data are ordinary keys ([#1109](https://github.com/rangojs/rango/issues/1109))

Cookie names, URL segments and fetchable-loader params come from the request,
and the router looked some of them up on plain objects, where a name like
`constructor` or `toString` found a member every JavaScript object inherits.
What you can notice:

- `cookies().has("toString")` was `true`, and `cookies().get("constructor")`
  returned a cookie whose value was a function, for a request that sent
  neither. Now `has()`, `get()` and `getAll(name)` see only the cookies the
  request sent, and a cookie named `__proto__` reads like any other (before, it
  was dropped). `getRequestContext().cookies()` still returns a plain object.
- A route with a path segment named `constructor` or `toString`
  (`path("/constructor", ...)`) was left out of the production route trie, so
  it 404'd or reached your catch-all route. A `__proto__` segment was worse:
  building the trie wrote that route onto `Object.prototype`, so `vite build`
  failed, and in development requests for other routes, such as `/blog/1` for
  a `/blog/:id` route, failed with a 500. Now each such segment matches its
  own route, and a request for one with no route of its own matches your
  param routes or 404s as any other segment does.
- A fetchable loader ran with whatever params the request sent in
  `ctx.params`: numbers, objects, or the keys `__proto__`, `constructor` and
  `prototype` from a hand-built `_rsc_loader_params` or untyped code. Now
  neither the loader nor its middleware runs for such a request. The response
  is a 400 carrying a loader error, so `load()` fails as it does when a loader
  throws, with the message `Invalid loader params: expected an object of
string values without the reserved keys __proto__, constructor, prototype`
  in the rejection or the hook's `error`. `load({ params })` with string
  values is unchanged.
- Loader data with an own `__proto__` key (from `JSON.parse`) could fail to
  render in a PPR shell or a `cache()`d loader with "Only plain objects, and a
  few built-ins, can be passed to Client Components", because copying it set
  the copy's prototype. Now the key stays ordinary data.

### Fixed: the Cloudflare dev server recovers from a failed startup route discovery once you fix the cause

Before: with `preset: "cloudflare"`, when route discovery failed as `vite dev` started,
saving your fix did not run it again, and only a restart recovered:

- If discovery failed before it read your `clientUrls()` modules, every request returned a
  500, even though the worker had started:

  ```
  [vite] Internal server error: [@rangojs/router] Failed to resolve include at prefix "/your-prefix" during route discovery: include() could not resolve the server projection for clientUrls() module "/src/client-urls.tsx#default" ...
  ```

- If it failed on an error in your routes, such as an `include()`d `urls()` handler that
  threw, pages worked again after the fix, but from the next save on
  `router.named-routes.gen.ts` lost the routes only discovery sees, such as the ones a
  factory function creates.

In 0.23.0, recovery on save covered the Node dev server only.

Now: on Cloudflare too, the next save of a source file after a failed startup discovery
runs it again, reloads the worker, and the server serves your routes. Nothing changes in
your code or in production builds.

### Fixed: a link back to a page you visited keeps that page's breadcrumbs and title

A link to a URL you visited earlier in the tab is answered from the page the
browser kept for it: the server re-renders only what revalidates, and the rest
comes from the kept page. When no prefetch had answered the link (in dev, where
links do not prefetch by default; with `prefetch="none"`; on a click before
its prefetch landed; with `router.push()`) and the server re-rendered anything
(a loader with `revalidate(() => true)`, a layout whose `revalidate()` answered
`true`), the handles of everything it did not re-render were taken from the
page you were leaving instead of the kept page. So on page A, a link to B, a
link back to A and a link to B again showed B without the breadcrumb its layout
pushed, the breadcrumb its route pushed and the title it set, and with nothing
in their place. Now the page you land on starts from the handles it was kept
with, and the response's pushes replace only those of what re-ran, as on any
other navigation. A layout the two pages share keeps the pushes it has on the
page you left, as they are when the new page appears.

### Fixed: a Suspense boundary still suspended on the client hydrates as the server rendered it when location state is read outside it

**Before.** On a document load with location state in the history entry (after
a reload, or Back to a page that loads its document), a `<Suspense>` boundary
that could not hydrate yet could be client-rendered over its server HTML. A
boundary is in that state when something on the client suspends it after the
document has finished streaming: its client code still loading (a
`React.lazy` chunk, a slow client component chunk), or a deferred-hydration
gate such as a hydrate-when-visible island. It happened when a
`useLocationState` reader outside the boundary, rendered next to it, had
state: the reader received the entry's state while the boundary was still
waiting, and when the boundary hydrated it rendered against that state
instead of what the server rendered. React reported `Hydration failed because
the server rendered text didn't match the client` (minified error #418 in a
production build) and replaced the boundary's DOM. A `useHandle` reader in the
boundary could mismatch the same way, since late handle pushes were applied at
that moment too.

**Now.** Location state and late handle data wait until every boundary of the
document has hydrated, any boundary still suspended on the client included,
and only then reach their readers. The boundary hydrates as the server
rendered it. A reader outside it keeps the server's value (`undefined`) until
then, which is what `useLocationState` already promised for the rest of the
page. That wait has no upper bound when a deferred-hydration gate holds a
boundary: a hydrate-when-visible island that stays off screen keeps location
state `undefined` until it hydrates. Late handle data already waited for such
a boundary whenever no location-state reader sat outside it.

### Fixed: a shallow navigation that sets location state before the document has hydrated no longer client-renders a boundary still waiting to hydrate

**Before.** While a `<Suspense>` boundary of the document was still suspended
on the client (a `React.lazy` chunk loading, a deferred-hydration gate), a
commit that renders no new page and sets location state reached a
`useLocationState` reader outside the boundary at once. Such a commit is a
shallow navigation (`router.push(url, { revalidate: false, state })`, or a
`<Link revalidate={false} state>`), a Back/Forward or revalidation where every
segment is kept, or an action that sets location state. When the boundary then
hydrated it rendered against the new state instead of what the server
rendered: React reported `Hydration failed because the server rendered text
didn't match the client` (minified error #418 in a production build) and
replaced the boundary's DOM.

**Now.** That state waits like the entry's own state on a document load:
readers keep `undefined` until every boundary has hydrated, then show the
latest state. The boundary hydrates as the server rendered it. The URL, and
hooks that do not read location state (`useSearchParams`, `usePathname`), update
at once as before. A deferred-hydration gate that stays shut (a
hydrate-when-visible island off screen) holds such state with no upper bound,
while the URL and search params already show the new entry.

### Fixed: a handle pushed from an `intercept()`'s handler or loader reaches the page

**Before.** A push made inside an intercept, `ctx.use(Breadcrumbs)(...)` in its
handler or in one of its loaders, was filed under whichever segment the router
had resolved last. On the usual navigation that opens a modal, where the
browser already holds every segment of the page, nothing had been resolved: the
handler's push threw "Handle ... used outside of handler context", so the modal
rendered its error boundary (status 500), and a loader's push was dropped. When
the navigation re-ran a layout, the push was filed under that layout instead.

**Now.** Both are filed under the intercept's slot, as a `parallel()` slot's
pushes are, and reach the page's `useHandle()` readers when a navigation opens
the modal. One case is unchanged: a server action called from the modal that
skips one of its loaders (the loader's `revalidate()` answers `false`) still
drops that loader's push from the page.

### Fixed: a modal opened by `intercept()` whose loaders all skip `revalidate()` keeps its data after a server action

**Before.** A server action called from an open modal re-runs the intercept's
handler, and a loader whose `revalidate()` answers `false` does not run. When
that was every loader of the intercept, the response carried no loader data for
the modal and the browser dropped the data it held: the modal's `useLoader()`
threw "data not found in context". When only some of its loaders skipped, the
modal showed the re-run loaders' new data but kept the render it had before the
action, so props and markup the handler produced did not update.

**Now.** A loader that skips keeps the data the modal already shows, whether it
is one of the loaders or all of them, and the handler's new render applies, as
it does when every loader re-runs.

### Fixed: a modal over a `Prerender()` route shows its loaders' new data after a server action called from it

**Before.** A server action called from a modal that `intercept()` opened over
a `Prerender()` route re-ran the modal's loaders, but the response was built
from the stored intercept copy (the build's in production, the dev store's in
development), with the modal marked as one the browser already held, so it left
the modal out. The modal kept showing its loaders' old data.

**Now.** The stored modal is sent with its loaders' data, as the segment cache
already sends a cached one; a loader whose `revalidate()` answers `false` keeps
its data.

## 0.23.0 (2026-10-11)

### Breaking: a `clientUrls()` loader's `revalidate()` runs on the server, with the same arguments as in `urls()`

**Before.** A `revalidate()` predicate in a `clientUrls()` group ran in the
browser, before the request went out, and sent its verdict to the server in an
`X-Rango-Client-Reval` header. It saw only the URLs, the params, `isAction()`
and `actionId`. It could not read an action's result or form data, or anything
the server had set on the request. A prefetched in-group navigation ignored it,
because a prefetch carried no verdicts.

**Now.** The build moves the predicate out of the `"use client"` module, and it
runs on the server in the same code as a `urls()` loader's (`evaluateRevalidation`),
with the same argument object and type (`ShouldRevalidateFn` from
`@rangojs/router`): `currentParams`, `currentUrl`, `nextParams`, `nextUrl`,
`defaultShouldRevalidate`, `context` (so `context.get(var)` works),
`segmentType`, `actionId`, `isAction(...refs)`, `actionUrl`, `actionResult`,
`formData`, `method`, the route names and `stale`. Nothing runs in the browser
before the request, and the request carries no client-computed decision.

```tsx
// Before: in the browser, URLs / params / isAction / actionId only
revalidate(({ isAction }) => isAction(checkout));

// After: on the server, the full urls() argument
revalidate((ctx) =>
  ctx.isAction(checkout) ? ctx.actionResult?.ok === true : undefined,
);
```

What to change:

- **Write the predicate inline, or import it, and reference imports and globals
  only.** An inline arrow, an imported predicate (`revalidate(isCartAction)`), a
  namespace member (`P.cart`) and a call of an imported factory
  (`makePredicate("cart")`) all work, as do globals such as `URL` and
  `import.meta.env`.
- **Move a predicate declared in the `"use client"` module** (a `const` next to
  the group) into its own module without `"use client"` and import it. The build
  names the file, line and column (`[rango] clientUrls() revalidate() at
<file>:<line>:<col>: revalidate() runs on the server; ...`). The same error
  covers a predicate that captures a binding of an enclosing function (read it
  from the predicate's argument), uses `this`, `arguments`, `import()` or
  `import.meta` other than `import.meta.env`, is `async` or a generator, takes a
  spread, a second argument or no argument, is not a function, or imports
  `client-only` or a module whose directive is `"use client"` (on the server its
  exports are client references). A `"use server"` import is fine: on the
  server it is the real action, which `isAction(ref)` matches.
- **Read values from the argument, not from browser state.** `window`,
  `document`, `navigator`, `localStorage`, `sessionStorage`, `location` and
  `history` are build errors in a predicate. Put the input on the request (a
  cookie or a search param) and read it from the argument, or refresh the
  loader with `useRefreshLoaders`.
- **Replace the removed types.** `ClientRevalidateArgs` and `ClientRevalidateFn`
  are gone from `@rangojs/router/client`; use `RevalidateParams` or
  `ShouldRevalidateFn` from `@rangojs/router` (a type-only import is fine in a
  `"use client"` file).
- **In tests, replace `runClientRevalidate` with `await runRevalidate(...)`**
  from `@rangojs/router/testing` (`RunClientRevalidateOptions` is gone;
  `RunRevalidateOptions` replaces it, see below). It runs the predicate through
  the production `evaluateRevalidation` and serves `urls()` and `clientUrls()`
  predicates alike. Vitest does not run the build plugin, so in a unit test the
  predicate stays a plain function. In the Flight project,
  `rangoUseClientTransform()` registers the plain predicates of a mounted
  group on the server, so a `serveShellRequest` navigation or action runs them
  there, as in your app.

Notes:

- `currentParams` and `nextParams` are the server's route params, which include
  the `include()` mount's params. They used to be the definition-local params.
- `actionId` is the server's `src/...#export` form, no longer the browser's
  hashed id. Match actions with `isAction(ref)`, which is unchanged.
- Document requests and no-JS form posts hold no segments, so every loader still
  renders whatever a predicate says. On the action-triggered refetch GET,
  `isAction()` is false, as for `urls()`.
- A browser from before the deploy may still send `X-Rango-Client-Reval`; the
  server ignores it.
- A `server-only` or `node:` import in a predicate module works on the server, but
  the import also stays in the `"use client"` module, which is not pruned for the
  browser, so it must still load there as before.
- `intercept()` loaders inside `clientUrls()` still do not apply their
  `revalidate()`, but the build checks their predicates like any other: an
  intercept predicate that captures a binding of the `"use client"` module
  (or breaks another rule above) is a build error now, although nothing runs
  it. Move it into an imported module, or drop it.
- The `vite-rsc-demo` `productData` predicate moved from its `"use client"`
  module to `tests/vite-rsc-demo/src/urls/client-shop.predicates.ts`, as the
  example.

What you gain:

- **The action's `actionResult` and `formData`, `context.get()`, `method` and the
  route names.** A group can re-run a loader only when the action succeeded.
- **A prefetched in-group navigation honours the predicate.** The server runs it
  for the prefetch like any other request; a stale back/forward revalidation
  sees `stale: true`.
- **The browser no longer runs predicates before every in-group request**, and
  its copy of the group keeps a key in place of each predicate, so the evaluator
  and the predicate bodies are out of the client bundle.

`runRevalidate(fn | fn[], opts?)` takes `currentUrl`, `nextUrl`, `currentParams`,
`nextParams`, `action` (an imported action, an action id string, or `{ ref,
result, formData, url }`), `method`, `segmentType`, `belongsToRoute`, `stale`,
`routeName`, `fromRouteName`, `env`, `vars` (what a middleware would have set,
for `context.get()`) and `context`. Outside a built app an imported action has
no `$id`: pass the id string, or stamp `$id` on the function in the test.

```ts
import { runRevalidate } from "@rangojs/router/testing";

expect(
  await runRevalidate(onCheckoutOk, {
    action: { ref: "src/actions/cart.ts#checkout", result: { ok: true } },
  }),
).toBe(true);
```

### Added: `serveShellRequest({ action })` sends the request a JS server action call makes

`serveShellRequest(router, url, { action: { ref, id, args, segments } })` from
`@rangojs/router/testing/flight` POSTs what the browser posts when the page at
`url` calls a server action: `args` encoded as the browser encodes them, with
`?_rsc_action`, the `rsc-action` header, `X-RSC-Router-Client-Path` and
`_rsc_segments` (the segment ids the page holds). `ref` is registered under `id`
(`<module id>#<export name>`). It is how a test reaches the revalidation that
follows an action, `actionResult` and `formData` included, through the real
handler. It cannot be combined with `partial` or `form`.

### Added: `prefetch: false` on `loader()` and `loading()` keeps expensive work out of prefetches

A prefetch renders everything a click would: every handler and every loader.
With the default `"viewport"` strategy a page with forty product links renders
forty pages the visitor will mostly never open. Two options now keep the
expensive part out:

```tsx
loader(ReviewsLoader, { prefetch: false }); // this loader is skipped in a prefetch
loading(<OrdersSkeleton />, { prefetch: false }); // everything behind this fallback is skipped
```

A prefetch of the route skips the flagged work and marks it deferred. When the
visitor clicks, the page commits at once with the prefetched content, the
fallback shows where the deferred part goes, and one second request (the fill)
runs only that part. The page is built once: the navigation waits for the
fill and resolves what the page is waiting for, and nothing is mounted twice.
Leaving the page (another click, back/forward) cancels the fill. A hard load, a
navigation with nothing prefetched, an action and back/forward behave as
before. Without the options nothing changes.

What to know before you use it:

- **Only what is new to the page is deferred.** A segment the browser already
  holds is prefetched as usual: the layout of the section you are in, or the
  route itself on a same-route navigation (`/product/a` to `/product/b`). So
  content on screen is never swapped for a fallback. To defer navigation
  inside a section, flag the `loading()` of its routes.
- **A click before its prefetch has answered waits for it.** The click
  reuses the prefetch that is still in flight, as it does without the flag,
  and sends the fill when it answers. The page shows no later than with no
  prefetch; the deferred part can complete later, by up to what was left of
  the prefetch. That is the price of keeping expensive or slow work out of
  every prefetch, which is what the flag is for.
- **A deferred loader never blocks the click.** It behaves like a loader that
  is still streaming: its own `<Suspense>` shows at once, the route's
  `loading()` shows when that is the nearest boundary, and with no boundary
  React holds the page being left until the fill returns
  (`useNavigation()` reads `loading` meanwhile).
- **`clientUrls()` routes take it on `loader()`.** `loader(Def, { prefetch:
false })` in a `clientUrls()` definition keeps that loader out of the
  route's prefetches; on a `layout()` of the group it applies to every route
  below it. A click inside the group shows the destination at once, as it
  always did; with the prefetch adopted, the URL and the other loaders' data
  move with the click too, `useOutlet().pending` ends with that commit, and
  the fill runs only the flagged loaders. A flagged `loader()` on a server
  layout above the group is deferred while that layout is new to the page.
  `loading()` in `clientUrls()` takes no options, and a flagged `loading()`
  on a server layout above a group defers nothing for the group's routes.
- **Under `transition()` a deferred `loading()` commits with its fill.**
  Nothing changes at the click: the address bar, the URL hooks and the page
  move together when the fill starts answering, as they do when a plain
  click's response starts, and `useNavigation()` reads `loading` until then.
  That is also the case when the `transition()` is on something the fallback
  covers (a route under a flagged layout). Committed with the click, the
  content could only arrive in a second commit, which under a
  `<ViewTransition>` is a view transition of its own that the reveal then
  waits for. A flagged `loader()` under `transition()` commits with the
  click.
- **A deferred loader read with no boundary moves the address bar early.**
  React holds the page being left until the value arrives, as it does for a
  click with no prefetch, and `useNavigation()` and the URL hooks move with
  the page in both. The address bar moves with the click, where a click with
  no prefetch moves it when its response starts: earlier by one round trip
  to the server. Known, not fixed.
- **A flagged `loading()` on a layout shows its skeleton over the whole
  layout.** Entered from a page without the layout, the prefetch skips the
  layout's handler too, so the click shows the skeleton at once, in place of
  the whole layout, and the layout appears when the fill answers, at least
  React's 300 ms after the skeleton. A click with no prefetch, in a
  production build, shows the layout with its first chunk and the fallback
  inside it. This is the one place where the two clicks show different
  pages, by design. A loader below the layout streams as with no prefetch, and what
  is still pending shows its fallback inside the layout: a route's own
  `loading()`, a `<Suspense>` in its content, or, for a read with no boundary
  of its own, the layout's own fallback a second time. React keeps that
  fallback up at least 300 ms and holds the page's other reveals as long, so
  content can show up to 300 ms later than with no prefetch.
- **A nested deferred read can come later than with no prefetch.** The
  adopted click shows its fallback with the click, so React may reveal the
  deferred part a round trip sooner than a plain click; a nested read that
  lands in between shows a fallback of its own and its content waits another
  300 ms (with the server 100 ms away: about 605 ms against 410).
- **A prefetch that deferred something is used only on the page that made
  it.** A page that already shows the segment makes its own prefetch, which
  defers nothing for it.
- **`ctx.rendered()` is refused** in a loader a prefetch can defer, on every
  request, and so is the handle data it unlocks.
- **A deferred loader cannot see `ctx.set()` values** from handlers the client
  already holds, and its `redirect()`, `notFound()` and handle pushes arrive
  after the page is on screen.
- **Stored routes defer loaders only.** Under `cache()`, `ppr` and `Prerender`
  the stored handler output is served as before. A loader with its own
  `cache()` is skipped in a prefetch even on a hit; the fill reads through
  `cache()` and `"use cache"` as any request does.
- A loader a handler awaits with `ctx.use()`, loaders inside `intercept()`
  (in `urls()` and in `clientUrls()`), and a flagged `loading()` above a
  `clientUrls()` route ignore the flag.
- **Double runs.** A flagged loader that a handler under `loading()`, or
  another loader, reads with `ctx.use()` after an `await` runs in the
  prefetch for its reader and again in the fill.
- **A response that defers is never reused** by the document cache or by a
  shared cache in front of the app (`cache-control: private, no-cache`,
  whatever the route set), and it never answers a navigation: its `Vary`
  names `X-Rango-Prefetch`. The browser may keep a copy, which it reuses only
  while it reloads a page for back/forward, for the same prefetch from the
  same page; the client completes any payload that carries deferred work.
  The document cache keeps one slot for a prefetch and a navigation, as
  before, and every body in it is complete.

`@rangojs/router/testing` gets `serveShellRequest(..., { partial: { prefetch,
fill } })` and `result.readDeferred()` to test it. See `/loader`, `/route` and
the design note `docs/design/prefetch-false.md`.

### Added: Flight-project tests serve `clientUrls()` routes

A test in the Flight (`react-server`) Vitest project whose router mounted a
`clientUrls()` group threw `include() could not resolve the server projection`:
the group is the default export of a `"use client"` module, a client reference
there, and only the Vite plugin's route discovery installed its projection.
`rangoUseClientTransform()` (`@rangojs/router/testing/vitest`) now installs it
the way discovery does, so `serveShellRequest` and `dispatch` serve the group's
routes with no setup. Mount the module itself:

```tsx
import shopUrls from "../src/shop/urls"; // "use client"; export default clientUrls(...)

const router = createRouter().routes(
  urls(({ include }) => [include("/shop", shopUrls, { name: "shop" })]),
);

// /shop/product/:id declares loader(ReviewsLoader, { prefetch: false })
const prefetch = await serveShellRequest(router, "/shop/product/1", {
  partial: { from: "/shop", prefetch: true },
});
expect(await prefetch.readDeferred()).toHaveLength(1);
```

The Flight project already lists the transform in its `plugins` (see the
testing skill's `setup.md`); there is nothing to change. The node project
imports the module as the definition itself and needed nothing before either.

### Fixed: a navigation you leave before it renders no longer reaches the page you went to

A navigation that is superseded (another click, Back/Forward) ignores its
response, which streams to its end: aborting a response mid-stream would error
the content still reading it. Four things of such a response still reached the
page. `useNavigation().isStreaming` stayed `true`, and idle-time prefetching
waited, until the ignored response had finished streaming. A Back/Forward that
was left restored its saved scroll position over the page in between. A
response from another router (a multi-app host) reloaded the URL you had left.
And a click to a page the browser still had cached, answered with nothing new,
or one that closed an intercept, could commit after the newer navigation had
started. None of them happens now.

### Fixed: a server action that lands while a navigation commits no longer costs the navigation its scroll

A navigation scrolls to the top (or restores a position) when React commits
its page, and React can take a moment to do that, or hold the commit while a
transition waits. A server action that finished in that window cancelled the
scroll: its update reached the page first and was read as "do not scroll", so
the visitor stayed at the old scroll position on the new page. An action
update, an action's refetch of the route and an error update now say nothing
about scroll and leave a pending navigation's decision alone. A navigation
that asks not to scroll (`<Link scroll={false}>`, an intercept) is honoured
as before.

### Fixed: a loader whose rerun an action skips keeps its handle pushes

A loader can push handles: `ctx.use(Meta)({ title })`, or a custom handle such
as a breadcrumb. When a server action skipped that loader's
rerun (its `revalidate()` answered `false`, for example
`({ isAction }) => (isAction() ? isAction(CartActions) : undefined)`), the page
kept the loader's data but dropped its pushes: the title it set disappeared from
the document, and a breadcrumb reading the handle fell back to its default.
This happened in `clientUrls()` groups and on ordinary `urls()` routes alike,
whenever the route's handler or another of its loaders re-ran. Now a loader's
pushes follow its data: a skipped loader keeps the handles it pushed, and a
loader that reruns replaces its own pushes, as before. In the same way, a route
handler that does not rerun keeps its pushes when one of its loaders reruns.

### Fixed: a loader's late handle push no longer shows on the page you navigated to

On a document load, a loader that calls `ctx.use(handle)(value)` after an await
sends that push after the HTML. If you clicked a link before it arrived, the push
replaced the handle data of the page you landed on: its `useHandle` readers
(breadcrumbs, meta, a notes list) showed the first page's values in place of
their own, until the next navigation. Now the push stays with the page that
made it: the new page keeps its own values, and Back to the first page shows the
push. A fresh link navigation back to the first page's URL before the push
arrives still receives it, as before.

### Fixed: Back to a search-param change made while the page loads keeps late handle pushes

A shallow navigation, `<Link revalidate={false}>` or
`router.push(url, { revalidate: false })` to the same path with other search params,
made while the document was still streaming, created a history entry that never
received the loader pushes that arrived later. After you navigated on, Back to
that entry restored the page without them. Now the shallow entries made while
the page streams receive the push too, whether it arrives while that entry is on
screen or after you left it. An entry re-rendered since (an action on it, an
HMR update) no longer shares the page's segments and does not receive later
pushes.

### Fixed: late handle pushes and location state reach a tab you switch away from while the page is still streaming, without waiting for you to come back

Before: if you switched away from a tab after it had painted but before the
page finished streaming, `useHandle` data pushed late by a loader and the
entry's `useLocationState` value waited until you returned, because the router
polled for the document's boundaries to be revealed on an animation frame,
which hidden tabs do not run. After: the poll uses a timer, so both land while
the tab is hidden. A tab opened in the background still settles when it is
first shown: React reveals streamed content only after the tab paints.

### Fixed: the dev server no longer stays broken after route discovery races a module reload

Before: when `vite dev` reloaded its server modules while route discovery was
running at startup (for example because a watched file changed during boot),
discovery could fail with:

```
[rango] Router discovery failed: Error: [@rangojs/router] Failed to resolve include at prefix "/your-prefix" during route discovery: include() could not resolve the server projection for clientUrls() module "/src/urls/client-urls.tsx#default" ...
```

Every request then returned a 500 until you restarted the dev server, even
though nothing in your app was wrong. Apps that mount a `clientUrls()` module
with `include()` hit this.

Now: discovery notices the reload and runs again, so the dev server starts
normally. If discovery fails at startup for another reason, such as a syntax
error you then fix, the next save of a source file runs it again, as it already
did after a failed hot update, instead of leaving the server broken until a
restart. Nothing changes in your code or in production builds.

### Fixed: a file written outside your app no longer reloads the dev server

Before: when a file named like a route file (`router.tsx`, `urls.tsx`) was
added, changed or deleted in a directory route discovery never scans (a
dot-directory such as `.cache/`, `node_modules/`, `dist/` or `coverage/`), the
dev server ran discovery again and reloaded its server modules. A tool that
wrote such files while the server was up caused reloads nothing in your app
asked for. On Cloudflare, a reload during a cold server's first request could
return a 500 with `getRequestContext() called outside of a request context` or
`include() could not resolve the server projection`, and the page then failed
to hydrate.

Now: the dev server skips route-looking files in those directories, unless
your app has already loaded the file. Edits in your source directories, `build/`,
`__tests__/` and `__mocks__/` trigger discovery as before. Nothing changes in
your code or in production builds.

### Added: `kvFallThrough` lets a Cloudflare location serve the entry another location rebuilt after `updateTag()`

On `CFCacheStore` with `kv`, every edge location keeps its own copy of an
entry it has served. After `updateTag(tag)` or `revalidateTag(tag)`, each
location that held a copy renders the page again on its next request, even
when another location already rebuilt the entry and wrote it to KV, by a
visitor's render there or by a `router.prerender()` warm. Only a location with
no copy of its own, or a store using `tagPurge`, reads the rebuilt entry. That
is still the default.

`kvFallThrough: true` makes a location whose copy the invalidation rejected
read the entry from KV, the way a location with no copy does. An entry written
after the invalidation is served and kept, and nothing renders. It covers
`cache()` records, `"use cache"` results, cached responses and `ppr` shells.

```ts
const store = new CFCacheStore({ ctx, kv: env.KV, kvFallThrough: true });

await updateTag(`product:${id}`); // once the marker reaches a location, it refuses its old copy
await router.prerender({ env, ctx })(`/products/${id}`); // one render, written to KV

// Default (off): every location that had served the page renders it once more.
// kvFallThrough: they read the warmed entry from KV.
```

What it costs, and when to turn it on. The cost is per cached read, not per
request: one KV get for each rejected copy, in each location, after each
invalidation. A `ppr` document reads its shell, then its record, then each
`"use cache"` result; with every copy rejected and the newer entry in KV, each
read pays one get before it can serve. Measured in #1069 (local, 50 ms per KV
read; not on a deployed worker) on a document with a shell, a record and one
`"use cache"` result, every copy rejected and the newer entry in KV: 150 ms of
added wait, and 510 ms when each read runs to the 170 ms budget
(`kvReadTimeoutMs`); with the option off the wait is 0, because the location
renders at once. A partial
navigation reads two shell keys in series, and a rejected memoized shell adds a
Cache API lookup and a frame read first. Two cases pay more or always: an entry
that nothing rewrites (the route now errors or answers 404, so nothing is
stored) pays one KV read per cached read on every request until the old copy's
max-age ends, and an entry with ttl + swr under 60 s has no KV twin, so its
read always misses. Turn it on for apps
served from many locations where a render costs more than a KV read; leave it
off for one or few locations or cheap renders.

What stays the same with it on:

- **No location serves an entry from before the invalidation, once the marker
  has reached it.** The marker is a KV entry too, so a location the marker has
  not reached yet (Cloudflare documents up to 60 seconds for a KV write to
  spread) can still serve its old copy. The KV entry passes the same tag check
  as the location's own copy; a location that KV still hands the old entry
  refuses it and renders.
- **A valid copy costs what it did.** The KV read happens only where the
  location's copy was invalidated.
- **The request that called `updateTag()`** renders its own entries without
  that read.
- **A store without `kv`** ignores the option: it has no second tier to read.

With `debug` on, a `tag-invalidated` event for the location's own copy is
followed by the KV read's own event: `kv-fresh` or `kv-stale` when it served
the rebuilt entry, a second `tag-invalidated` when KV held the old one,
`kv-miss`, `kv-timeout` or `error` otherwise.

### Fixed: `href()`, `reverse()` and `Rango.Path` accepted any name or path when a layout's children included `transition(...)`

Before: `layout(L, () => [transition({}), path("/a", A, { name: "a" })])` (also
`transition()` and `transition({ when })`, in any position, plus the globally
imported `transition`, `cache` and `layout` and factories typed as a use item)
typed the app's route map as `Record<string, any> & { a: "/a" }`. That turned
route checking off: `router.reverse("not-a-route")` and `href("/typo")`
compiled. After: these items contribute no routes, the siblings keep their
names, and unknown names and paths are type errors again. A loosely typed
`include()` (routes typed `Record<string, string>`) no longer turns off
checking for its named siblings either. The response map had
the same problem and is fixed the same way.

## 0.22.1 (2026-10-10)

### Fixed: a fresh install builds again with `@vitejs/plugin-rsc` 0.5.36

Before: a new app, or any install that resolved `@vitejs/plugin-rsc` 0.5.36
(published 2026-10-07; the router allows `^0.5.35`), failed `vite build` with:

```
[UNRESOLVED_IMPORT] Could not resolve '/*' in node_modules/@rangojs/router/src/server/loader-registry.ts
```

plugin-rsc 0.5.36 parses imports with es-module-lexer 3, which reports an
`import()` of a template literal such as `` `/${path}` `` as the specifier
`"/*"`. Its client-reference scan build rewrites every import to
`import "<specifier>"`, so the build tried to resolve `"/*"`. The router had one
such import, in the dev fallback that loads a loader by file path.

Now: that import takes a variable, so the build passes on 0.5.36. The router
requires `@vitejs/plugin-rsc` `^0.5.36`. If you pinned plugin-rsc 0.5.35 as a
workaround, you can remove the pin.

Your own code can hit the same failure on plugin-rsc 0.5.36, but only where
Vite leaves a template-literal `import()` as written: one marked
`/* @vite-ignore */`, or one whose path does not start with `./` or `../`. For
those, build the path in a variable first; the result is the same import:

```ts
// fails on plugin-rsc 0.5.36: Could not resolve '/plugins/*.js'
await import(/* @vite-ignore */ `/plugins/${name}.js`);
// builds
const modulePath = `/plugins/${name}.js`;
await import(/* @vite-ignore */ modulePath);
```

A relative template without `/* @vite-ignore */`, such as
``import(`./pages/${name}.js`)``, keeps building: Vite turns it into an
`import.meta.glob` and bundles the matching files. Do not rewrite it into a
variable import, or those files are no longer bundled.

plugin-rsc 0.5.36 also renders its stylesheet `<link>` and `preinit` with
`crossOrigin="anonymous"`. Stylesheets served from another origin (a CDN
`base`) need CORS headers.

## 0.22.0 (2026-10-09)

### Added: on-demand prerender: refresh a prerendered page without a deploy ([#640](https://github.com/rangojs/rango/pull/640))

Prerendering was build-time only: a CMS edit or a price change could not
update one prerendered page without rebuilding and redeploying the app. A
`Prerender` route can now opt in to being re-rendered at runtime, from a
webhook, a queue, a cron or a server action, and every visitor gets the new
page.

Opt a route in, and give the router a store to write to:

```tsx
export const ProductPage = Prerender(
  async () => [{ id: "featured" }],
  async (ctx) => <Product data={await ctx.env.PRODUCTS.get(ctx.params.id)} />,
  { onDemand: { ttl: 3600, tags: ({ params }) => [`product:${params.id}`] } },
);
```

```ts
import { createKVPrerenderStore } from "@rangojs/router/prerender/cloudflare";

export const router = createRouter<Env>({
  prerender: (env) => ({
    store: createKVPrerenderStore(env.PRERENDER_KV),
    ttl: 3600,
    // optional: its presence turns on stale-while-revalidate
    onRevalidate: (target, liveEnv) => liveEnv.PRERENDER_QUEUE.send({ target }),
  }),
});
```

Refresh from anywhere:

```ts
const prerender = router.prerender({ env, ctx }); // binds once, no work yet
await prerender("/products/42");
await prerender({ route: "products.detail", params: { id: "42" } });
await prerender.many(targets, { concurrency: 4, onlyIfStale: true });
await prerender.markStale(["product:42"]);
```

What to know before you use it:

- **It needs a writable store.** The build-time output is part of the bundle
  and cannot be written at runtime; a refresh goes to `prerender.store`, which
  a request reads before the build-time entry. `createKVPrerenderStore`
  (`@rangojs/router/prerender/cloudflare`) is durable and shared;
  `createMemoryPrerenderStore` (`@rangojs/router/prerender`) is one process
  (a single Node server, tests). A custom store is a plain `get` / `set` (the
  router builds and checks the stored entry). Without a store a refresh
  returns `{ ok: false, status: "no-store" }` and the build-time entry keeps
  serving; the dev server uses an in-memory store when none is configured.
- **A request never renders the page.** It serves the refreshed entry, else
  the build-time entry. A plain `Prerender(..., { onDemand })` route answers
  **404** in production for a param that was neither baked at build
  (`getParams()`) nor refreshed yet; `Passthrough` runs the live handler
  instead. The dev server renders any param, so that 404 does not show in dev.
- **`ttl` is soft.** Entries never expire: a stale entry still serves. Staleness
  only decides whether `onRevalidate` is scheduled, and whether
  `{ onlyIfStale: true }` re-renders.
- **`onRevalidate(target, env, ctx)`** runs once per stale key per isolate
  while one is in flight. Point it at a queue, or on a single process call the
  runner directly: `(target, env, ctx) => router.prerender({ env, ctx })(target)`.
- **A refresh has no request.** No cookies, no headers: a page that reads them
  is not stored (`skipped-personalized`), as at build time. `ctx.env` is the
  live env.
- **Prerender tags are their own namespace.** `markStale()` marks entries
  stale and keeps serving them; it never reaches the runtime cache, and
  `updateTag()` / `revalidateTag()` never reach the prerender store.
- **Server actions** on an on-demand page re-render from the refreshed entry,
  so an action that calls `router.prerender()` for its page shows the new one.
- **`.many()` renders one target at a time by default** (`concurrency: 1`),
  returns one result per target in input order, and stops at the first failure
  only with `throwOnError`. A large list belongs in a queue, one message per
  batch: one invocation runs under the platform's time and CPU limits.
- **Not combinable with `ppr`:** a route with both `onDemand` and the `ppr`
  path option throws when it is defined. Intercept variants are not refreshed.
- **Deploys keep refreshed pages** whose router code did not change: entries
  are keyed by the router's data version (per-app cache versions, 0.21.0).

Testing: `serveShellRequest` (`@rangojs/router/testing`) serves a refreshed
entry through the production handler, and `createMemoryPrerenderStore` is
re-exported from `@rangojs/router/testing`. See the `prerender` skill,
"On-demand refresh (ISR)". Follow-ups are tracked in
[#1060](https://github.com/rangojs/rango/issues/1060).

### Changed: `cache({ tags })` drops duplicate tags

A tag listed twice in `cache({ tags })` is stored once. Invalidation is
unchanged: `updateTag()` of that tag drops the entry as before.

### Fixed: a component that hydrates late renders what the server rendered

On a document load, a component in a `<Suspense>` or `loading()` boundary that
streams in after the rest of the page hydrates with the document's state from
every router hook: pathname, params, search params and segments, an idle
`useNavigation()` and `useAction()`, a `useLinkStatus()` that is not pending, the
handle data the HTML was rendered from, and `undefined` location state. Before,
`usePathname`, `useParams`, `useSearchParams`, `useSegments`, `useNavigation`,
`useLinkStatus` and `useAction` read the live state in that render, so a
navigation or an action started while the page was still streaming made React
report a hydration mismatch and render the boundary on the client.

- Navigation state, params and action state show their live value right after
  the component hydrates.
- Late loader pushes and the entry's location state now reach readers once the
  whole document has streamed and every boundary has hydrated, in one transition;
  a reader re-renders only when its selection changes. Before, each reader took
  them right after its own hydration.
- A navigation that commits while the page is still streaming mounts its page
  with the destination's values from its first render.
- `useHandle` and `useLocationState` no longer use `useSyncExternalStore`.

### Changed: router hooks read only the router store

The router store (the per-router `NavigationStore` and `EventController`, reached
through `NavigationStoreContext`) is now the only source these hooks read, and none
of them reads it during render. What you can notice:

- `useSegments(selector)` applies the selector when the router store changes (a
  navigation or new handle data), as `useNavigation` and `useAction` already do. A
  new selector function on a re-render takes effect at the next change. Before, the
  hook re-read the store during render whenever the selector function changed, and
  an inline selector changes on every render: a component inside a page React was
  still holding could show the next page's path. To derive from a prop, call
  `useSegments()` and derive in render.
- `useLoader`, `useFetchLoader` and `useRefreshLoaders` keep client loader data in
  each router's store instead of one module-level store per browser tab. A reader
  whose `key` changes renders without the new key's shared data until its effect
  delivers it, on the next render. Outside a router, `load()` keeps its result in
  the calling hook and `useRefreshLoaders()` does nothing.
- `<Link>` resolves `prefetch="adaptive"` when it arms or is hovered, and still
  re-arms when the input capability changes. It reads the document origin from the
  router store. A `<Link>` rendered outside a router no longer sets `data-external`
  on an absolute URL to another origin; its click still navigates natively.

### Fixed: a `useActionState` result from a form submitted before hydration survives hydration

Before: a form using `useActionState` that was submitted before the page hydrated
(a slow connection, a cold start) posted natively, and the server rendered the
page with the action's result. Then the client hydrated, `useActionState` started
again from its initial state, and the result disappeared. For a value shown once
(a fresh API token, an invite link) the person never saw it and could not get it
back.

Now: the result is still on screen after hydration. The progressive-enhancement
re-render carries the decoded form state in the document payload
(`RscPayload.formState`, a promise, only for a `useActionState` submit, so a
GET adds no bytes), and the generated browser entry hands it to React:
`hydrateRoot(document, app, formState ? { formState } : undefined)`.

Nothing changes for an app on the generated entry. An app with a custom browser
entry (one that calls `initBrowserApp` and `hydrateRoot` itself) passes the same
option:

```tsx
const { initialPayload } = await initBrowserApp({ rscStream, deps });
// Rejects when the action's state is not Flight-serializable.
const formState = await Promise.resolve(initialPayload.formState).catch(
  () => undefined,
);
hydrateRoot(document, app, formState ? { formState } : undefined);
```

As on the JS path, the state an action returns must be Flight-serializable to
survive hydration. A state that is not (a class instance, a function) still
renders in the HTML with status 200, and the page hydrates and resets the hook
to its initial state, as before this change. One thing is new for that case: the
payload's form state slot rejects, so your `onError` now receives a `rendering`
phase error ("Only plain objects... can be passed to Client Components") for the
POST. Before, the state only reached the server-side HTML render, so nothing
reported it.

What does not change: a normal GET, a POST whose action redirects, and a POST
whose action throws into an `errorBoundary()` render and hydrate as before. A
throw with no boundary re-renders with status 500 and the hook hydrates as
`undefined`, what the server rendered, instead of mismatching and resetting to
its initial state.

### Added: test a form submitted before hydration with `createActionForm` and `serveShellRequest({ form })`

`@rangojs/router/testing/flight` builds the POST a form sends before hydration
and serves it through the production no-JS path, so a unit test can pin what a
person sees after it:

```tsx
const form = createActionForm(makeToken, { id: "actions/token#makeToken" });
const result = await serveShellRequest(router, "/token", { form });
expect(result.formState).toEqual([
  { token: "tok-1" },
  "k0",
  "actions/token#makeToken",
  0,
]);
expect(await result.readPayloadFormState()).toEqual(result.formState);
```

`useActionState: false` builds a plain `<form action={fn}>` POST instead.

### Fixed: `useLoader` no longer makes React log a conditional `use()` in development

A `useLoader` read that mounted while its loader was still streaming, and that a
later navigation rendered with the value already settled (seen on a click to the
page already shown), could make React log in development: "This library called
use() to suspend in a previous render but did not call use() when it finished".
The read called `use()` only on a pending stream. It now calls `use()` on every
read, on a settled value too, which returns at once. Nothing on screen changes,
and production never logged it. Tests that render a `useLoader` reader inside
route context and drive state with `act()` should await `act()`, which
`renderRoute` already does. A read outside route context is unchanged.

### Fixed: a streamed handler that fails renders your errorBoundary() instead of the root error page

Before: a route handler on a route with `loading()` that rejected, or called
`notFound()`, after the response started replaced the whole page with the
router's root error page, even with an `errorBoundary()` or `notFoundBoundary()`
declared for it.

```tsx
path("/product/:slug", ProductPage, { name: "product" }, () => [
  loading(<ProductSkeleton />),
  errorBoundary(() => <ProductError />), // before: ignored when the handler rejects late
  notFoundBoundary(() => <ProductNotFound />),
]);
```

Now: the nearest `errorBoundary()` renders in place of the failing segment, and
`notFound()` renders the nearest `notFoundBoundary()`. Layouts and navigation
stay, on the document load and on a client navigation. It applies to route
handlers and parallel slots (a slot finds its layout's boundary) under
`loading()`, and to intercept slots.

What does not change:

- The HTTP status stays what the stream already carried (200).
- `onError` is called once per failure. An intercept slot under `loading()` now
  also emits the `handler.error` telemetry event, as route handlers and
  parallel slots do.
- A failed render is never cached, so the next request runs the handler again.
  `cache()` skips the write only for the cache scope that holds the failed
  segment; a `ppr` shell and the document cache refuse the whole document. A
  Prerender route still fails the build.
- A `notFound()` from a streamed handler keeps status 200: the status was sent
  with the first flush. The same call before the flush still sets 404.
- With no declared `errorBoundary()` the root error page still replaces the
  whole page, and a `redirect()` thrown from a streamed handler is still not an
  HTTP redirect (issue redirects from middleware, a loader, or a synchronous
  handler return).

### Fixed: a `loading()` boundary on screen is no longer replaced by its fallback when nothing in it is pending

A `loading()` boundary showed its fallback for about 300 ms although nothing
in it was pending. Three cases, all in the browser:

- A layout or parallel slot with `loading()` that was already on screen was
  replaced by its fallback when the visitor clicked a link that was not
  prefetched, after entering the page through a prefetched link (or back and
  forward). It showed for a layout with no loaders, for a layout with
  `loading()` and a loader read by `useLoader`, and for a slot with its own
  loader and `loading()`. After a plain click or a document load it never did.
  It no longer shows.
- A layout with `loading()` and no loaders that is new to the page, reached by
  a plain click, showed its fallback for about 300 ms in production. It no
  longer does. In dev it still shows: a client component the layout renders is
  still importing its module in that first render.
- A form action whose commit `transition({ when })` gated off re-rendered the
  route behind its `loading()` skeleton although the action response carried
  the data. The commit is still urgent and unanimated, and in production the
  skeleton no longer shows. In dev it still shows, for the same reason as
  above.

What does not change: a boundary with pending work (a loader still streaming,
a gated-off navigation or `router.refresh()` whose data is still arriving)
shows its fallback as before, and the server render is unchanged.

### Fixed: a prerender refresh that started before `markStale()` is stored stale ([#1072](https://github.com/rangojs/rango/issues/1072))

`router.prerender()` stamped an entry with the time of the store write. A
render that began before `markStale(tags)` and finished after it was kept as
fresh, holding pre-invalidation content. A page, the marker of a refresh that
hit `notFound()` and a `ctx.passthrough()` decline marker are now stamped
(`meta.storedAt`) with the render's start, so both stores mark them stale and
they keep serving until the next refresh. `createMemoryPrerenderStore` now also
remembers when each tag was last marked per router and marks a write rendered
before that mark. `staleAt` still counts the ttl from the write.

Behaviour note: two refreshes of one page can race. A `remove()` still wins over
a render in flight. A `notFound()` marker from a render that started earlier no
longer wins over a render that started later: that render read newer data, and
its page is kept.

A custom `WritablePrerenderStore` that compares a tag marker with
`meta.storedAt` needs no change; one that marks only the entries it holds at
`markStale()` time should also mark a later write stamped before the mark.

### Added: prerender tags are per router

`router.prerender({ env, ctx }).markStale(["product:1"])` marks only that
router's entries. Routers behind a host router can share one prerender store
(one KV namespace), and a mark on one router does not mark another router's
entries for the same tag, in both shipped stores. `createKVPrerenderStore`
writes markers at `__rango_pr_tag__/{encoded routerId}/{tag}`; they have no
expiry.

A custom `WritablePrerenderStore` implements `markStale(routerId, tags)` and
marks only entries whose `key.routerId` equals `routerId`.

### Fixed: a render that started before `updateTag()` is no longer served as fresh after it ([#1068](https://github.com/rangojs/rango/issues/1068))

`CFCacheStore` and `VercelCacheStore` stamped a cached entry with the time it
was written. A render that began before an invalidation and finished after it
was therefore stored as newer than the invalidation, holding old content. The
stores now stamp `set`, `setItem` and `putResponse` entries with the start of
the render that produced them (a stale-while-revalidate refresh stamps its
own). `CFCacheStore` with KV markers then rejects such an entry on any later
read, and `MemorySegmentCacheStore` refuses the write. `VercelCacheStore` and
`CFCacheStore` L1 hits in purge mode or without KV compare no marker on a data
read: there the stamp protects only the request that invalidated (its mask now
also covers a late write from another instance), and a later request still
gets the entry unless the write gate skipped the write
([#1071](https://github.com/rangojs/rango/issues/1071)). Nothing to change in
your app; a custom store keeps working and may read the optional
`CacheItemOptions.startedAt` and `CachedEntryData.taggedAt` to do the same.

### Added: `router.prerender()` warms any route before traffic ([#1062](https://github.com/rangojs/rango/issues/1062))

After a deploy that changes server code, and after an `updateTag()`, every
cache key starts cold: the first visitor to each URL pays the render. On-demand
prerender (in this release too) covers `Prerender(..., { onDemand })` routes.
Every other route's caches filled only from a visitor's request: a `ppr`
shell, `cache()` records, `"use cache"` results, a loader's own `cache()`,
the document cache.

`router.prerender()` now handles those routes too. For a route that is not
on-demand it sends the URL through the router's own handler as an anonymous
visitor would, in a mode where every cache read misses and every write
replaces the entry under the visitor's key. The old entries keep serving until
the new ones are written.

```ts
const prerender = router.prerender({
  env,
  ctx,
  origin: "https://shop.example",
});

await prerender("/products/1"); // any route: its next document request is a shell HIT
await prerender.many(urls, { concurrency: 4, onlyIfStale: true });
```

What to know before you call it:

- **The cache store must be shared.** A warm fills the cache where the call
  runs, so the router asks the store where its entries can be read
  (`SegmentCacheStore.scope`). `CFCacheStore` with `kv` is `"global"` and
  `VercelCacheStore` is `"regional"` (a warm fills the region it runs in, which
  is all traffic on a single-region project): both are warmed. `CFCacheStore`
  without `kv` and `MemorySegmentCacheStore` are `"local"`: the call returns
  `skipped-store-not-shared` and renders nothing. The memory store is allowed
  under the dev server, so you can try it locally. A custom store declares
  `scope: "global"` or `"regional"` to be warmed; without the field it is
  refused.
- **Cache keys carry the host.** A full-URL target uses its own origin. A path
  or `{ route, params }` target uses `origin` from the binding, or the origin
  of the request the call is made from (a server action, a route handler,
  `onRevalidate`). A cron or queue handler has no request: pass `origin`, or
  the result is `skipped-no-origin`.
- **The request is anonymous:** a `GET` with `accept: text/html` and no
  cookies. Middleware sees it; an auth redirect makes the result
  `render-failed`. A route that reads `cookies()` or `headers()` inside
  `cache()`, `"use cache"` or a `ppr` shell is `skipped-personalized`, as it
  is refused for a visitor.
- **The result says what happened.** Each one has `path: "on-demand" | "warm"`
  and, for a warm, `caches`: the writes that landed by store family, the
  shell's outcome and why a capture refused, and the document cache's
  outcome. New statuses: `warmed`, `skipped-store-not-shared`,
  `skipped-no-origin`, `shell-not-stored`, `skipped-uncached`.
- **An on-demand route gets both.** After the requestless render is stored,
  one warm request rebuilds the route's loaders' own `cache()` and the
  document cache on the new entry, when the app store is shared and an origin
  resolves.
- **To refresh changed content, invalidate and then warm:**
  `await updateTag(tag)` and then `await prerender(url)`. A warm does not
  reach a copy another edge location already holds; the invalidation makes
  those copies unservable.
- **What a warm does not write:** the records a client navigation reads
  (they fill on the first navigation), and anything behind an app entry that
  builds its own `createRSCHandler({ cache, version })` (a warm runs
  `router.fetch`).

`skipped-not-on-demand` is not a status of a refresh: a route that is not
on-demand is warmed. Only `prerender.remove()` returns it (below). See the
`prerender` skill, "Warm any route before traffic".

### Added: remove a page from on-demand prerender ([#1060](https://github.com/rangojs/rango/issues/1060))

Part of on-demand prerender, which is in this release too. When the item
behind a refreshed page is deleted, the page has to stop serving, and for a
param the build baked, the build-time page must not come back in its place.
There are two ways to remove a page:

```ts
const prerender = router.prerender({ env, ctx });

// From a "product deleted" webhook. Nothing is rendered, so it does not wait
// for the data source to catch up.
await prerender.remove("/products/42");
await prerender.remove.many(paths, { concurrency: 4 });

// Or let the route say so: a refresh whose render hits notFound() removes
// the page.
await prerender("/products/42"); // { ok: true, status: "removed", ... }
```

Both store a "removed" marker in the prerender store in place of the page.
From the next request on the route answers 404 for that param, in dev and in
production; a `Passthrough` route runs its live handler. A page the build
baked is covered too: its build-time entry is not served.

What to know before you call it:

- **A `notFound()` anywhere in the render removes the page**: the route
  handler, a layout handler, a parallel slot handler, any server component,
  sync or async. The result is `{ ok: true, path: "on-demand", status:
"removed" }`, so count `removed` in what a sweep reports. It removes the
  page only when nothing else went wrong: when the data source may be
  failing, throw anything else, which is `render-failed` and keeps the page.
  A render that hits a `notFound()` and another error is `render-failed`,
  whichever came first.
- **A `notFound()` removal is rechecked; `remove()` is permanent.** The
  marker of a refresh has the route's `ttl` and `tags`, like the page it
  replaces. Once it is stale (the `ttl` passed, or `markStale()` marked one of
  its tags) it still answers 404, a request schedules `onRevalidate`, and
  `{ onlyIfStale: true }` renders the page again: an item the data source
  lost for a moment comes back on the next recheck. A `remove()` marker has
  no `ttl` and no tags: nothing reaches it until a `prerender(url)` without
  `onlyIfStale` renders the page.
- **`ctx.passthrough()` in a refresh hands the page to the live handler.** A
  `Passthrough` route whose build handler declines a param gets
  `skipped-passthrough`, and the marker is stored so that the live handler
  answers, not a page stored or baked earlier.
- **`remove()` is for on-demand routes.** On any other route it returns
  `skipped-not-on-demand` and renders or warms nothing. `throwOnError` works
  as on a refresh, and the error names the call
  (`prerender.remove("/products/42") failed: ...`); `remove.many()` also
  takes `concurrency` (default 1).
- **Last write wins.** `remove()` and a refresh of the same page are two
  writes to one key. Pass `{ onlyIfStale: true }` where a refresh runs later
  than it was scheduled, in `onRevalidate` and in a queue consumer: a job
  queued before a removal then finds the marker and renders nothing, where a
  plain refresh would bring the page back. A marker that lands while a
  refresh is still rendering is not overwritten by that render's page, which
  narrows the race and cannot close it on an eventually consistent store.
- **Remove first, then invalidate, when a cache sits above the router.** No
  warm request follows a removal, and the marker does not reach a document
  cache (`createDocumentCacheMiddleware`): it keeps serving the document it
  stored until `s-maxage` and `stale-while-revalidate` run out. Call
  `await prerender.remove(url)`, then `await updateTag(tag)` for a tag the
  document carries. In the other order a visitor between the two calls is
  served the page the store still holds, and the document cache stores it
  again. `updateTag()` needs a request context: from a queue or cron handler
  the stored document serves until it expires. A `Passthrough` route's live
  handler serves through its own `cache()`, as it does for a page that was
  never refreshed.
- **A custom prerender store needs no change** when it persists the value it
  is given. The marker is `{ v: 1, removed: true, meta }` with no `entry`, and
  `meta` has the fields a page's has, with the same meaning.
  `PrerenderStoredEntry` is a union of the two, so code that reads
  `stored.entry` has to check for it. A store that cannot be read is a miss,
  for a marker as for a page: while it is failing, the build-time entry of a
  removed page can serve.
- **Intercepted navigations do not see the marker**: they do not read the
  prerender store, so the build's intercept variant of a removed page still
  serves.

The `notFound()` half is the Next.js Pages Router's rule: "With
`notFound: true`, the page will return a `404` even if there was a
successfully generated page before. This is meant to support use cases like
user-generated content getting removed by its author. Note, `notFound`
follows the same `revalidate` behavior described here."
([getStaticProps](https://nextjs.org/docs/pages/api-reference/functions/get-static-props))
See the `prerender` skill, "Remove a page".

### Added: `MemorySegmentCacheStore({ scope })` lets a single-process server be warmed

`router.prerender()` warms a route only into a store that is shared beyond the
process that runs the call. `MemorySegmentCacheStore` is per process, and the
router cannot tell one long-running server from several replicas or serverless
instances, so it stays `"local"` and a production warm of it returns
`skipped-store-not-shared`: counting it as shared by default would report
`warmed` while most visitors reached a cold instance.

If you do run exactly one process (a single Node server), say so:

```ts
import { MemorySegmentCacheStore } from "@rangojs/router/cache";

const store = new MemorySegmentCacheStore({
  scope: "global",
  defaults: { ttl: 60, swr: 300 },
});
```

A warm of that store is `warmed` in production. Without the option nothing
changes: the store is `"local"`, refused in production and counted as shared
under the dev server. You no longer need a subclass declaring
`readonly scope = "global"`. Two instances with the same `name` share their
maps but each keeps its own `scope`, like `defaults` and `keyGenerator`: keep
them identical.

### Fixed: two routers on one cache store no longer share entries for the same host and path ([#1065](https://github.com/rangojs/rango/issues/1065))

A cached entry was keyed by the request's host and path. That names one page
while each host goes to one router, the usual `createHostRouter()` setup. It
does not when two routers answer under the same host and path:

- `createHostRouter({ hostOverride })` picks the app from a cookie and
  forwards the request unchanged, so on a preview origin every app serves the
  same URL host;
- a `fallback()` mapped to an app serves that app under whatever host the
  request named;
- `router.prerender()` warms the origin it resolved, which can be another
  app's host.

With one cache store behind both routers, what went wrong depended on their
versions:

| Versions of the two routers                                                              | `ppr` shell                                                                                                                  | Every other entry listed below                  |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| The same (development, or one `version` on both routers or on the store)                 | The second app's request was a HIT with the first app's page                                                                 | The second app was served the first app's entry |
| Their own (a production build), on `MemorySegmentCacheStore` or a store without versions | Each app's capture replaced the other's shell: a request after the other app's was a MISS again, so neither app kept a shell | The second app was served the first app's entry |
| Their own, on `CFCacheStore` or `VercelCacheStore`                                       | Stored apart already: the version is in the storage key                                                                      | Stored apart already                            |

The other entries are the ones that hold one router's output: a route's
`cache()` record, a document-cache response, a response route's entry, a
loader's own `cache()` entry, and a `"use cache"` entry of a function called
with a handler or loader `ctx`. A `ctx` belongs to one router (its context
variables, its `env`, its `reverse()` map), so a loader both apps mount, or a
`"use cache"` function both call with `ctx`, returned the first app's value
to the second.

A build-time shell had the same gap: `vite build` staged it under the
pathname, so another router with a `ppr` route on that pathname and the same
`version` served it.

Those keys now start with the id of the router that serves the request
(`{routerId}@{host}{path}...`), and a build-time shell is staged under the id
of the router it was captured for. Each app reads and writes its own shells,
records, responses, loader entries and `ctx`-keyed `"use cache"` entries.

```ts
// preview.dev serves every app; the cookie names the one to show
const host = createHostRouter({
  hostOverride: { cookieName: "app", allowedHosts: ["preview.dev"] },
});
host.host("shop.internal").lazy(() => import("./apps/shop/handler.js"));
host.host("admin.internal").lazy(() => import("./apps/admin/handler.js"));
// GET https://preview.dev/pricing with app=shop.internal, then with
// app=admin.internal: each app gets its own MISS, then its own HIT.
```

Nothing to configure, and no namespace or version to manage: the id is the
router's own. Each router of a multi-router app needs a stable one, which
routes and cache versions need already: write the `createRouter({ ... })`
options as an object literal, so the Vite plugin gives the router an id, or
pass `id`. The build's existing `N routers use auto-generated IDs` warning
names the case that has neither.

After upgrading, the stored keys are new. What that costs depends on where
the app's cache versions come from:

- **Build-computed versions (the default):** nothing extra. Upgrading the
  router already changes every cache version, so this release refills every
  stored entry with or without the new keys.
- **A pinned `version`** (`createRouter({ version })`, or `version` on the
  store), and **a custom store that ignores versions:** the entries above are
  lost once. `ppr` shells are captured again, and records, responses, loader
  entries and `"use cache"` entries called with `ctx` refill on their next
  request.

A single-router app otherwise behaves as before: the same hits and misses and
the same number of store reads. Unchanged, because they name no router: a
`"use cache"` entry of a function called with plain arguments or a bare
`Request`, tag markers, and keys you build yourself (`cache({ key })` on a
route or a loader, the document cache's `keyGenerator`).

### Breaking: the testing helper `shellCacheKey()` takes the router first ([#1065](https://github.com/rangojs/rango/issues/1065))

A shell's store key now names the router that serves it, so the helper that
builds that key needs the router:

```ts
// Before
const key = shellCacheKey("/products/1");

// After
const key = shellCacheKey(router, "/products/1");
```

`router` is the router under test, or `{ id }` where the router cannot be
imported (a Playwright test). `searchParams` and `partition` follow as
before. TypeScript reports every call that still passes the URL first.
`serveShellRequest()` is unchanged: its `result.key` is the key the serve
path resolved.

### Fixed: a superseded link click no longer follows its server redirect ([#1047](https://github.com/rangojs/rango/issues/1047))

When you clicked a link, then clicked another before the first response
arrived, and the first response turned out to be a redirect (route middleware
sending a signed-out visitor to the login page), the router still followed that
redirect and replaced the page you had moved on to. A superseded navigation now
ends without following its redirect, the same as a superseded Back/Forward.

### Fixed: server redirects that loop no longer re-navigate forever ([#1047](https://github.com/rangojs/rango/issues/1047))

Two pages whose middleware redirect to each other made the client navigate
back and forth without end. The client now stops after following 20 redirects
in one navigation, as browsers do for a document, logs
`[rango] Server redirect loop: stopped after following 20 redirects, at <url>`,
and renders the error boundary. A new link click or `router.push()` starts
counting again from zero. There is no option to change the limit.

### Fixed: a slow deferred push from an `ssr: false` loader no longer stops the shell capture ([#1035](https://github.com/rangojs/rango/issues/1035))

Since 0.21.0 a shell keeps only the pushes of a loader that are settled
values; a promise a loader pushes is live, has no place in the shell and
arrives after hydration. The capture still waited for that promise before it
stored the shell. If it settled after `ppr.captureTimeout`, or never (it
waits on a live loader the capture masks), the capture was refused and the
route had no shell for a value the shell does not hold.

The capture now waits only for what the shell keeps: handler pushes (baked,
still bounded by `ppr.captureTimeout`) and the settled pushes of loaders. The
loader still runs on a HIT and delivers its promise after hydration, as before.

```tsx
path("/product/:id", ProductPage, { name: "product", ppr: true }, () => [
  loader(ProductLoader, { ssr: false }), // pushes a promise that takes 20s
]);
// before: no shell is ever stored (capture refused, once-per-key warning)
// now:    the shell is stored; the HIT's HTML has the settled push, the
//         promise's value shows after hydration
```

A promise a handler pushes is baked into the shell, so the capture waits for
it and is still refused when it misses the deadline.

### Fixed: a `Prerender` + `ppr` shell HIT hydrates with the handle values its `ssr: false` loaders pushed ([#1057](https://github.com/rangojs/rango/issues/1057))

On a route that combines `Prerender` with `ppr`, a settled handle value an
`ssr: false` loader pushed was in the shell's HTML but not in the data the
page hydrated with. Every shell HIT failed hydration (React error #418 in
production, "Hydration failed" in dev), and the element was removed and
never came back. The document MISS, and the same route without `Prerender`,
were clean. The loader's data was correct; only its handle values were lost.

```tsx
const Notes = createHandle<string>();

const Product = createLoader(async (ctx) => {
  ctx.use(Notes)("In stock"); // settled
  return { stock: await db.stock() };
});

path(
  "/product",
  Prerender(async () => <ProductPage />),
  { ppr: true },
  () => [loader(Product, { ssr: false })],
);
// <ProductPage> renders useHandle(Notes)
```

The shell entry now keeps those values itself (the prerender store supplies
the page's handler output and has none of them), and a HIT hydrates with
them, as a `ppr` route without `Prerender` does. Both shells are covered: the
one `vite build` bakes, and one captured at runtime (a URL with a query
string, or the recapture after `ppr.ttl`). A promise pushed from the loader
stays live, as on any shell: not in the HTML, delivered after hydration.

Nothing to change in an app. A shell stored by 0.21.0 or earlier still
serves as it did, hydration error included, until it is replaced: the
upgrade changes the router's document version, so the deploy that ships it
retires those shells unless the app pins its own `version`. In development
on the Cloudflare preset, the build-time shell is now captured from the
prerendered output, as in production, instead of from a render of the
`Prerender` handler.

## 0.21.0 (2026-10-04)

### Fixed: Back/Forward to an entry the server now redirects follows the redirect ([#1047](https://github.com/rangojs/rango/issues/1047))

On Back or Forward to an entry that has to be fetched (it left the client's
20-entry history cache, or the cache was cleared), a server that now answered
with a redirect, for example route middleware that sends a signed-out visitor
to the login page, was not followed. The router logged `Unprocessable popstate
response: ServerRedirect`, showed the root error boundary, and left the
address bar on the protected URL. A link click or `router.push()` to the same
page followed the redirect.

The redirect is now followed, with the same same-origin check and location
state a push uses. The redirect replaces the entry that was traversed to: that
history entry becomes the redirect target, and Back from the target goes to
the entry before it. A push would keep the redirecting entry in history, and
Back would hit the redirect again.

```tsx
// History: [/home, /account, /a, /b, ...]; /account has left the history
// cache and its middleware now redirects to /login.
// Back to /account:
//   before: root error boundary, address bar on /account
//   now:    /login is shown, history is [/home, /login, /a, /b, ...]
//           Back from /login goes to /home
```

### Changed: `@vitejs/plugin-rsc` is a dependency of `@rangojs/router`, no longer also a peer ([#1050](https://github.com/rangojs/rango/issues/1050))

`@rangojs/router` declared `@vitejs/plugin-rsc` (`^0.5.35`) twice: as a
dependency and as a required peer. It is now only a dependency, with the same
range. The README already told you not to install it, and `rango()` already
resolved it through the router; the peer entry said the opposite.

You notice this at install time. pnpm and npm no longer ask for it as a peer
or report it as a missing one. npm still places it in the root `node_modules`,
because its flat layout hoists the router's dependencies; pnpm keeps it under
the router. An app that lists `@vitejs/plugin-rsc` in its own `package.json`
keeps working (one copy is installed) and can drop the entry. Nothing changes
at run time.

### Fixed: on Back/Forward, `usePathname()` and `useSearchParams()` change with the page, not before it ([#1031](https://github.com/rangojs/rango/issues/1031))

On Back or Forward to an entry that has to be fetched (it left the client's
history cache, or the cache was cleared), the page being left stays on screen
until the entry's page arrives. `usePathname()` and `useSearchParams()` did
not wait: they changed at the `popstate` event, so for the whole wait the page
on screen read the destination's URL. An active-link highlight, a breadcrumb
or a filter panel derived from the URL showed the destination next to the old
page's content. A link click and `router.push()` / `router.replace()` never
did this, and `useParams` and `useLocationState` already waited.

The router now moves its location where the entry commits: with the response
for an entry that is fetched, the place a push moves it, and in the restore
for an entry served from the history cache.

```tsx
const pathname = usePathname();
const [searchParams] = useSearchParams();
const nav = useNavigation();

// Back to /products?page=2 from /products?page=23; the entry is fetched.
// While the request is out, page 23 is on screen:
//   before: searchParams.get("page") === "2"
//   now:    searchParams.get("page") === "23"
//           nav.state === "loading", nav.pendingUrl ends in "/products?page=2"
```

| Back/Forward                                                           | The URL hooks changed            | Now                                                              |
| ---------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------- |
| entry in the history cache                                             | at `popstate`, the page after it | with the restored page, in one commit (no visible difference)    |
| entry fetched, while the request is out                                | at `popstate`                    | when the entry's page commits                                    |
| entry fetched, response arrived, React still holds the page being left | at `popstate`                    | when the entry's page commits, for components already mounted    |
| the fetch fails                                                        | at `popstate`                    | with the error boundary; they report the entry the browser is on |

`useSegments().path` and `useNavigation().location` read the same location
and move with it.

What an existing app can notice:

- **During a Back/Forward that fetches, the hooks disagree with the address
  bar.** The browser changes `window.location` and `history.state` before it
  tells the router; the hooks now keep the URL of the page on screen until
  the entry's page commits. Code that reads `window.location` next to the
  hooks sees two URLs for that wait. For anything rendered, read the hooks.
- **UI derived from the URL flips with the page**, not at the button press:
  active links, breadcrumbs, tabs, a filter panel. For feedback during the
  wait read `useNavigation()`: `state === "loading"` and `pendingUrl` while
  the request is out, `isStreaming` for the whole wait.
- **`useNavigation().location` no longer equals `pendingUrl` while a
  Back/Forward request is out.** `location` is the page on screen and
  `pendingUrl` the entry being fetched, as during a push.
- **`setSearchParams((prev) => ...)` during a pending Back/Forward builds on
  the search of the page on screen**; before, on the destination's.
- **Link prefetching re-arms when the location commits**, not at the
  `popstate` event.

Not changed: a push or replace, `router.push(url, { revalidate: false })`,
server actions, `useParams`, `useLocationState`, and scroll restoration and
`transition({ when })`, which read the browser's entry and the router's
store, not this location.

Still open:

- A component that first mounts in the page being left after the response
  arrived, while React still holds the destination, reads the destination's
  URL and params from `usePathname()`, `useSearchParams()`, `useParams()` and
  `useSegments()`, and `useNavigation().location` is ahead of the screen for
  that part of the wait. A push has the same gap
  ([#1046](https://github.com/rangojs/rango/issues/1046)).

### Fixed: `pnpm dev` no longer warns about `@vitejs/plugin-rsc/vendor/react-server-dom/static.edge` ([#1050](https://github.com/rangojs/rango/issues/1050))

An app that installs only `@rangojs/router`, `react`, `react-dom` and `vite`
(as the README says) printed this on every `pnpm dev` under pnpm's strict
`node_modules`:

```
Failed to resolve dependency: @vitejs/plugin-rsc/vendor/react-server-dom/static.edge, present in rsc 'optimizeDeps.include'
```

The app still served; the module was left out of the dependency pre-bundle.
`rango()` now resolves that entry through `@rangojs/router`, as it already
did for the other `@vitejs/plugin-rsc/vendor/*` entries, so the warning is
gone without adding `@vitejs/plugin-rsc` to your `package.json`. An app that
does list `@vitejs/plugin-rsc` needs no change.

### Fixed: `buildEnv: "auto"` reads the wrangler config of the Vite root

With `rango({ preset: "cloudflare", buildEnv: "auto" })`, building from a
directory other than the app's (`vite build apps/web` from a monorepo root)
looked for the wrangler config in the working directory, found none, and gave
`Prerender` and `Static` handlers an `env` without the app's bindings
(`Cannot read properties of undefined (reading 'put')`). The config is now
searched upward from the Vite root, as `wrangler.json`, `wrangler.jsonc`, then
`wrangler.toml`, and build-time state persists in `.wrangler/state/v3` under
the Vite root, where the Cloudflare Vite plugin reads it in dev and preview.
With no config found, wrangler's own lookup applies as before.

### Breaking: a deploy keeps the cache of every app whose code it did not change

Every production build used to get a new version, the build time, and every
persistent cache key and stored PPR shell was tied to it. So every deploy
started with a cold cache, a rebuild of unchanged source cleared it, and under
a host router a deploy of one app cleared the cache of all the others.

`vite build` now computes two versions for each `createRouter()` from that
router's built code, and the stores key with them:

- the **data version**, a hash of the router's server code, keys cached RSC
  data: `cache()` segment entries, `"use cache"` values, loader data;
- the **document version**, the data version plus the SSR output, the client
  asset file names and the router's `Prerender` payloads, keys stored HTML
  (PPR shells, document-cache responses) and is what an open tab's `_rsc_v` is
  compared with.

The same code builds to the same versions, on any machine and in any checkout
directory, so the new deployment finds the entries the previous one wrote.

| Deploy                                   | Cached data         | Stored HTML           | Open tabs               |
| ---------------------------------------- | ------------------- | --------------------- | ----------------------- |
| Before: any deploy, any rebuild          | cleared             | cleared               | reload                  |
| Rebuild or redeploy, no code change      | kept                | kept                  | untouched               |
| Server code of app A changes             | cleared for A only  | cleared for A only    | A's tabs reload         |
| Client code of any app changes           | kept for every app  | cleared for every app | every app's tabs reload |
| Server code shared by A and B changes    | cleared for A and B | cleared for A and B   | A's and B's tabs reload |
| A dependency changes (React, rango, any) | cleared             | cleared               | reload                  |
| A stylesheet server code of app A links  | cleared for A only  | cleared for every app | every app's tabs reload |
| New `Prerender` content, same code       | kept                | cleared for that app  | that app's tabs reload  |
| New `Static()` content, same code        | cleared for the app | cleared for that app  | that app's tabs reload  |

"A dependency" is one your server code imports: bundled into the build, or on
the node preset left external and resolved from `node_modules` (the version
covers what is installed there for it, and for its own dependencies).

Every build prints what it computed, and writes what each version was
computed from to `node_modules/.rangojs-router-build/cache-versions.json`.
Diff that file between two builds to see which chunk, payload or key moved a
version.

```
[rango] Cache versions for 2 router(s), data / document (13.5ms):
[rango]   089295a905c2ac9c / 04f098c068051ed1  src/apps/shop/router.tsx
[rango]   83115bcfbb9b35c1 / fc93d46fcd5ab63e  src/apps/blog/router.tsx
```

What changes for you:

- **Entries now outlive a deploy.** If you relied on a deploy to clear the
  cache (new CMS content rendered by a `"use cache"` function or a `cache()`
  route, a changed upstream response), it no longer does. Invalidate the tags
  (`updateTag()` / `revalidateTag()`), or change `version`.
- **To clear a router's cache on demand**, change `createRouter({ version })`:
  that exact value is used for both versions.
- **To keep the old behavior**, set `version` to a per-deploy value:
  `createRouter({ version: process.env.BUILD_ID })`. On Vercel a
  deployment-scoped handle does the same
  (`getCache({ namespace: process.env.VERCEL_DEPLOYMENT_ID })`).
- **`VercelCacheStore` is versioned by default.** It had no default version:
  its keys were unversioned unless you passed `version`, and the documented
  wiring put the deployment id in the `getCache()` namespace, which cleared the
  cache on every deploy. It now keys with the router's versions like
  `CFCacheStore`. Drop the deployment id from the namespace to keep the cache
  across deploys. Entries written without a version are not read any more.
- **Two environments built from the same code have the same versions.** If a
  preview and production share a store (the same KV namespace), they now share
  entries. Give each environment its own KV namespace or cache namespace, or
  its own `version`.
- **A router whose build output differs on every build gets a new version on
  every build.** That is a `Prerender` or `Static()` handler rendering a
  timestamp or a random id, and an inline server action with bound arguments
  inside one (its arguments are encrypted with a random IV). `cache-versions.json`
  lists them as `prerender ...` and `static ...`. A random encryption key does
  the same for every router that encrypts with it: see `encryptionKey` below.
- **Apps are independent when the host mounts them lazily.** A router's
  version covers everything the modules that statically import it can run. An
  app mounted with `.lazy(() => import("./apps/shop/handler.js"))` is on its
  own; routers that one module imports statically share that module's code,
  and a change to either moves both versions.
- **The host entry is not part of a lazily mounted app's version.** A change
  to the file that creates the host router, or to host middleware, does not
  clear the mounted apps.
- **A stylesheet your server code links is part of the cached data.** That is
  `import "./x.css"` in a server component and `import href from "./x.css?url"`
  in a server module (a document that renders `<link href={href}>`). Its
  hashed URL is in what the server renders, so a change to the compiled CSS
  clears that app's cached data. With a framework that compiles one stylesheet
  from every class in the app, that is any class change, so "a client change
  keeps cached data" holds for changes that leave the compiled CSS alone. A
  stylesheet imported by a client component is not in any cached payload.
- **A `clientUrls()` module is client code that also tells the server what to
  run.** Changing which loaders a route declares, its `loading` or its
  transition changes that app's data version, like a server change. Changing
  the components it renders does not.
- **On the node preset, the version covers what is installed.** For each
  dependency the server build leaves external, the installed `name@version`
  of the package and of its dependencies is part of the version. A file the
  server build imports by path and leaves external is covered by its bytes.
- **What the build cannot read gives a new version on every build, or fails
  the build.** A package it cannot find in `node_modules`, a path that does
  not resolve and an import by URL give the routers importing them a new
  version on every build, and the build names them. A build output file it
  cannot read, a missing plugin-rsc assets manifest and a missing encryption
  key file (when your code encrypts action arguments) fail the build. A
  version never stays the same because an input could not be read.
- **Where and how you build does not change the versions.** The same source
  gives the same versions in any checkout directory, whether you run
  `vite build` in the app or `vite build apps/web` from the repository root,
  and whatever peers pnpm installed a bundled dependency against. One
  exception: with `build.minify: false` on the client build, the client asset
  names depend on the working directory, and the document version with them.
- **Every router's generated id changed.** The id is now a hash of the
  router's file path and its position among the `createRouter()` calls in that
  file. It was a hash of the path and the call's line, taken from the
  transformed code, where a build drops comments and a dev server keeps them:
  build-time route discovery and the bundle disagreed on the id of any router
  with a comment above the call, so the build registered that router's lazy
  route data under an id the running router did not have and the router
  rebuilt its route trie at run time. And a blank line or a comment added
  above the call changed the id, the state cookie name and the router's cache
  versions. The rango state cookie is named after the router id, so clients
  start one new state cookie; a router with an explicit `id` is unaffected.
- **A task scheduled with `ctx.waitUntil()` runs inside the request context.**
  It re-enters the context it was scheduled under, so a task that writes to a
  cache store, or calls `getRequestContext()`, no longer relies on the
  platform carrying the request's async context into deferred work. Node and
  miniflare do; deployed workerd was seen not to (the `"use cache"`
  revalidation fix). A cache store builds its key in such a task from the
  serving router's versions and the request host.
- **A cache key built outside a request is logged, once per process.** A store
  operation with no request context keys with the whole-build version; when
  routers have versions of their own, that entry is not read by them. The
  warning names it.
- **`createRouter({ version })` is honored on the node and vercel presets.**
  The generated entry passed the build version over it.
- **`import { VERSION } from "@rangojs/router:version"`** is the whole-build
  document version in production, not a timestamp. The module also exports
  `ROUTER_VERSIONS`, the per-router table.
- **The node and vercel server builds split differently.** The RSC entry is
  built with `preserveEntrySignatures: "strict"`, as the Cloudflare preset's
  already was, so code shared with lazily loaded chunks is emitted as chunks
  instead of being exported from `dist/rsc/index.js`.

Nothing changes in dev: one version, bumped on every server module edit. And
nothing changes for an app that sets `version` itself.

A custom persistent store can key the same way with `getCacheVersions()` from
`@rangojs/router/cache`. In tests, `setBuildVersions()` from
`@rangojs/router/testing` installs the versions a build would ship; calling it
again is a deploy:

```ts
setBuildVersions({ data: "d1", document: "h1" });
await serveShellRequest(router, "/product/1", { cacheStore }); // MISS, captured
setBuildVersions({ data: "d1", document: "h2" }); // a client-only deploy
const { shellStatus } = await serveShellRequest(router, "/product/1", {
  cacheStore,
});
expect(shellStatus).toBe("MISS"); // stored HTML is keyed by the document version
```

### Added: `rango({ encryptionKey })`, the key inline server actions encrypt their arguments with

An inline server action that closes over a value sends that value to the
browser encrypted. The key was generated per build unless the
`RANGO_ENCRYPTION_KEY` environment variable was set. It is now a plugin
option, to be passed from the environment and never written as a literal:

```ts
// vite.config.ts
export default defineConfig({
  plugins: [rango({ encryptionKey: process.env.RANGO_ENCRYPTION_KEY })],
});
```

Generate one with `openssl rand -base64 32`. The value is checked when
`rango()` runs: a string that is not base64, or that does not decode to an AES
key size, fails the config load instead of the first action in production.
`undefined` (the variable is unset) falls back to `RANGO_ENCRYPTION_KEY`, then
to a key generated for the build, as before.

Why you want one now: a payload cached under one key carries arguments another
key cannot decrypt, so the key is part of the cache version of every router
whose code encrypts with it. Without a stable key those routers get a new
version, and a cleared cache, on every build. The build tells you when that
applies:

```
[rango] No stable encryption key: 1 router(s) encrypt server-action arguments with a key generated for this build, so their cache version changes on every build and each deploy clears their cache. ...
```

A router with no inline action that closes over a value encrypts nothing and
keeps its cache either way; file-level `"use server"` actions do not count.
Rotating the key clears the cache of the routers that encrypt with it.

### Changed: a tag invalidation applies to the entries of every version

`CFCacheStore` stored a tag's invalidation marker under the build version, in
KV (`v/{version}/__tag__/{tag}`), in the edge cache and in its per-isolate
memo, and `VercelCacheStore` did the same when given a `version`. That was
harmless while a version was a build time and never came back. A version is
now a hash of the code, and a hash can be live twice: deploy A, deploy B, roll
back to A. An `updateTag()` made while B was live wrote nothing A's entries
looked at, so after the rollback they were served until their TTL.

Markers are stored without a version now (`__tag__/{tag}` in KV,
`rg:tm:{tag}` on Vercel), so an invalidation reaches the entries of every
version. The freshness check is unchanged: it compares the marker's time with
the time the entry's tags were attached. Markers written before this release
are not read any more; they expire by `tagInvalidationTtl`.

One case needs an action. If you pin the store's version
(`new CFCacheStore({ version })` or `new VercelCacheStore({ version })`), your
entries keep their keys across this upgrade while the markers that
invalidated them are no longer read, so an entry tagged before your last
`updateTag()` is served again until its TTL. Change the pinned value once when
you upgrade. A store without a pinned version is not affected: its entries
were written under a build time and are not read by the new build.

Otherwise nothing changes in app code. `createCloudflareZonePurge` and
Vercel's `expireTag` were already version-free.

### Breaking: location state written by another app version reads as no state ([#1020](https://github.com/rangojs/rango/pull/1020))

A history entry outlives a deploy: a tab left open across a release keeps its
`history.state` through reloads and back/forward. A location state key is the
file path plus the export name, so it is the same in every deploy, and the read
was an unchecked cast. After a release that changed a state's shape, the new
code got the old value typed as the new one (#994).

Location state is now versioned by the app version, the one the router already
uses to reload a client that is behind the server. Every history entry records
the version its location state was written under, and a read returns only
state recorded under the version the page was loaded with. This covers all
location state: `createLocationState` definitions (`useLocationState(Def)`,
`Def.read()`, `flash` included), plain state (`<Link state={{ ... }}>` read
with `useLocationState()`), and state the server sets
(`ctx.setLocationState()`, `redirect(url, { state })`).

There is nothing to configure and no version to manage: no option sets it and
no API returns it.

| An entry's location state, read by                               | Before                          | After                                  |
| ---------------------------------------------------------------- | ------------------------------- | -------------------------------------- |
| the build that wrote it: navigation, back/forward, refresh       | the value                       | the value (unchanged)                  |
| a later build, after a refresh or a restored tab                 | the old value, typed as the new | `undefined`                            |
| a later build, on back/forward to an entry the older build wrote | the old value, typed as the new | `undefined`                            |
| any build, when a release older than this one wrote the entry    | the value                       | `undefined`                            |
| a release older than this one, after a rollback                  | the value                       | the value: it does not read the record |

- **This happens on every deploy that changes the app.** The default app
  version is the router's document version (the cache-version entry above): a
  hash of the app's server code and the client assets. A deploy that changes
  either is another version, and state a user had in an open tab (a filter
  carried on a link, a flash message not shown yet) is gone after it, as if
  the entry never had any. A rebuild or redeploy of unchanged code keeps it.
  Readers already handle `undefined`. State that has to outlive a deploy that
  changes the app belongs in the URL, a cookie or storage.
- An app that pins its own app version instead of the generated one keeps
  location state for as long as that value stays the same.
- On the first release with this change, every entry written before the
  upgrade counts as another version: open tabs lose their location state once.
- Keys and values are stored as before. The record is one extra field on the
  entry (`__rsc_lsv`). A write into an entry another version wrote drops that
  entry's older location state first; the router's own bookkeeping on the
  entry (scroll key, intercept context) is kept.
- In development a server-module edit changes the version (HMR). The running
  page keeps its location state; a document load after the edit drops it, as
  after a deploy.
- Unit tests need no version: `renderRoute` seeds read back as before, and the
  `.locationState` of `runMiddleware`, `runLoaderResult`,
  `runInRequestContext` and `renderHandler` is still
  `{ [Def.__rsc_ls_key]: value }`.

### Added: `createLocationState({ clearOnReload: true })` drops the state when the entry's document is loaded ([#1020](https://github.com/rangojs/rango/pull/1020))

The server renders a document without `history.state`, so `useLocationState`
hydrates as `undefined` and applies the stored value right after. For state
that decides how much content is on the page, that is a layout shift on every
refresh. A "load more" list is the case: `?page=6` loads 50 products through a
loader and the 250 already on screen ride along as location state on the
link. After a client navigation that is what you want. After a refresh the
server renders 50 products and the client then inserts 250 above them.

```ts
export const CarriedProducts = createLocationState<Product[]>({
  clearOnReload: true,
});
```

```tsx
const { data } = useLoader(ProductsLoader); // the page named by ?page
const carried = useLocationState(CarriedProducts) ?? [];
const products = [...carried, ...data.products];

<Link
  to={`/products?page=${data.page + 1}`}
  state={[CarriedProducts(products)]}
  scroll={false}
>
  Load more
</Link>;
```

| What happens to the entry                                                 | Without the option      | With `clearOnReload: true`                            |
| ------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------- |
| The reader mounts during a client navigation                              | state applied           | unchanged                                             |
| back/forward inside the running app, a server action's state              | state applied           | unchanged                                             |
| Refresh, or a back/forward that loads the document from the server        | applied after hydration | not applied; the slot is removed from `history.state` |
| Later on that page: a reader mounts, or a navigation returns to the entry | state applied           | still `undefined` until the next write                |
| The page is restored from the back/forward cache                          | state and DOM kept      | unchanged                                             |

- The slot is stored under `<key>~r` (`<key>` is the key the Vite plugin
  injects), value as-is. When the client starts, before it hydrates, the
  router removes every `~r` key from the entry. It goes by the key alone, so
  it does not depend on a reader being mounted, on where the reader sits (a
  `<Suspense>` boundary that hydrates late included), or on the definition's
  module being loaded. Other slots on the entry are kept.
- Any document load of the entry counts, not only the Reload button:
  restoring a closed tab and duplicating a tab load the document too. Only
  the loaded entry is cleared; going back from it to an earlier entry is a
  client navigation and applies that entry's state.
- State the server sets is not affected. A document response carries no
  location state; `ctx.setLocationState()` and `redirect(url, { state })`
  reach `history.state` through navigations and actions in the running app,
  which start after the slot was removed.
- Adding the option to an existing definition moves it to the `~r` key: what
  was stored before, under the plain key, is no longer read and is not
  removed. Removing the option moves it back; what was stored under `~r` is
  removed at the next document load. A rollback behaves like removing it.
- It cannot be combined with `flash`: `createLocationState` throws in
  development, since flash state is removed at its first read and the option
  could only drop a message nobody has seen.

To test it, plain `renderRoute(routes, { locationState })` is the client
navigation and `renderRoute(routes, { hydrate: true, locationState })` is the
document load: hydrate mode removes the seeded slot with the same function the
client start-up calls. `Def.__rsc_ls_key` returns the key with its suffix:
`withLocationStateKey(CarriedProducts, "CarriedProducts")` still names the
definition, the key is then `__rsc_ls_CarriedProducts~r`, and
`{ [CarriedProducts.__rsc_ls_key]: value }` is the assertion that holds for
any definition. The helper rejects a name that contains `~`.

Definitions that do not set the option keep their key, and the client start-up
writes nothing to `history.state` when no key carries the suffix.

### Fixed: `useLocationState` changes together with the page it belongs to, not before it ([#1029](https://github.com/rangojs/rango/issues/1029))

A `useLocationState` reader received the destination entry's state as soon as
the router pushed the entry, before the destination's content was on screen.
For as long as the navigation was held (a loader still streaming, a
`transition()`), the page showed the new entry's state next to the old
entry's data. A "load more" list was the visible case: `?page=N` loads a page
through a loader and the items already on screen ride along as location state
on the link, so after the click every item of the current page was listed
twice until the next page landed, with React's duplicate-key warning in
development. Back/forward had the same shape: the reader took the restored
entry's state at the `popstate` event, before the restored page. A reader
that mounted during the wait read the destination's state too.

A reader now sees an entry's location state only together with that entry's
page. The router keeps the state of the entry on screen next to the page it
renders and changes both in one React commit, so the rule holds for a reader
that is mounted across the navigation and for one that mounts while it is
pending.

```tsx
const { data } = useLoader(ProductsLoader); // the page named by ?page
const carried = useLocationState(CarriedProducts) ?? [];
const products = [...carried, ...data.products]; // no item twice, at any point
```

State on the navigation means `<Link state>`, `router.push()` / `.replace()`
with `state`, and what the server adds to it (`ctx.setLocationState()`,
`redirect(url, { state })`).

| What changes the entry's state                                                                               | A reader got it                                                                    | Now                                                              |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| a navigation React commits in a transition: any same-route navigation, a `transition()` route, a held loader | when the entry was pushed: before the page, for as long as it was held             | in the commit that shows the destination                         |
| a navigation to another route that commits at once; an intercept (a modal over the page)                     | with the page                                                                      | unchanged                                                        |
| back/forward, entry in the client cache                                                                      | around the restore, in a commit of its own                                         | in the commit that restores the entry                            |
| back/forward, entry refetched                                                                                | at the `popstate` event, for the whole fetch                                       | in the commit that shows the refetched entry                     |
| a navigation the server answers with nothing to re-render                                                    | when the entry was pushed                                                          | with the new location: the page on screen is the entry's         |
| `router.push(url, { revalidate: false })` (no server fetch)                                                  | at once                                                                            | unchanged: at once, with the new location                        |
| a server action's `setLocationState` (no navigation)                                                         | when the response arrived                                                          | unchanged moment; added to what readers show (see below)         |
| `flash` state                                                                                                | shown, and cleared from history, at the moments above                              | shown with the destination, then cleared from history            |
| `Def.write()` / `Def.delete()`                                                                               | a mounted reader: at the next row above; a reader mounted afterwards: at its mount | when the entry is next restored: back/forward to it, or a reload |
| a `clientUrls()` destination presented before the server answers                                             | the entry being left, until the server answered                                    | the state the navigation carries, from its first render          |
| a navigation superseded or cancelled before it commits                                                       | nothing                                                                            | unchanged: nothing                                               |
| a reader that mounts while a navigation is pending                                                           | the destination's state, in the page being left                                    | the state of the page it mounts in                               |

`clientUrls()`: inside the optimistic branch (the destination and the group's
client layouts) a reader gets the `state` the navigation carries on its first
optimistic render, as `useParams` and `usePathname` describe the destination
there. Before, it read the entry being left until the server answered, so a
product page could not show the name its link carried while its loader
streamed. Chrome outside the group, and content the navigation keeps on
screen (a same-route navigation, a destination that suspends with no
boundary), keep the committed entry's state until the canonical commit. State
the server adds is not part of the optimistic entry and arrives with that
commit. In the branch the value is the object the navigation passed; from the
commit on it is the entry's copy, so an object-valued slot is a new, equal
object at that point.

What an existing app can notice:

- **A reader in content that stays on screen no longer previews the next
  entry.** If a layout read `useLocationState` to show something about a
  navigation still in flight (the name of the product being opened, say), it
  now shows it when the destination commits. For the pending window use
  `useNavigation()` or `useLinkStatus()`, or read the state in the
  destination: a component that mounts with the destination, its `loading()`
  skeleton and an intercepted modal's skeleton included, reads its entry's
  state on its first render, as before.
- **A reader that mounts after `Def.write()` / `Def.delete()` no longer sees
  the change.** Readers show the entry's state as it was committed, whenever
  they mount; the written value reaches them when the entry is restored
  (back/forward to it, a reload). Before, a reader mounted after the write
  read it. `Def.read()` returns it at once, as before: a component that
  writes a draft and re-mounts in the same visit should initialise from
  `Def.read()` in an effect, or keep the draft in state above the re-mount.
- **A `flash` value is shown until the next navigation commits, by every
  reader.** Three differences. It is cleared from `history.state` after the
  destination commits, not when the entry is pushed. A reader that stays
  mounted across a later navigation (a banner in a layout) no longer keeps
  the message: an entry that carries no flash shows none; before, it kept it
  until it unmounted or a back/forward. And a reader that mounts or re-mounts
  later in the same visit gets the message too, where before only readers
  that rendered before the first clear did: an effect keyed on the value (a
  toast) runs again on a re-mount. A server action's state does not end a
  flash on screen.
- **Every reader renders once when a navigation changes the entry's location
  state**, in the commit that renders the page, whether or not its own slot
  changed. A navigation that leaves the state as it was (no state before and
  after, the same primitive, the reader's own value passed back) renders
  none. An object-valued slot keeps its identity when the navigation carries
  the reader's value forward or a server action changes another slot, so
  effects and memoized children keyed on it do not run; before, a change to
  any slot handed readers of object-valued slots a new object.
  An equal object that is not the one the reader holds is still a new value.
- **A server action's state is added to what readers show**; it no longer
  re-reads the entry. Before, the action's update also made readers pick up
  an earlier `Def.write()`.
- **A reader outside the router's tree returns `undefined`.** The hook reads
  the entry its router has on screen (the provider every rango app renders
  under). Rendered with no provider, in a separate `createRoot` or bare in a
  unit test, there is no such entry; before, it read `history.state`. Use
  `Def.read()` there, or `renderRoute` in a test.
- **The `__rsc_locationstate` window event is gone.** It was internal and
  undocumented; code that listened for it or dispatched it gets nothing.

`usePathname()` and `useSearchParams()` on back/forward are the entry above
([#1031](https://github.com/rangojs/rango/issues/1031)): they no longer
change at the `popstate` event either.

On hydration nothing changes: a reader with no stored state renders once, and
one with state renders `undefined` and then the value.

In unit tests, `renderRoute` delivers location state the same way, so a
component can be tested across a pending navigation. `router.navigate()` takes
`state` and `replace` next to `loaders`: `state` pushes an entry carrying it,
`replace: true` replaces the current one, and with neither history is left
alone (`navigate(url)` and `navigate(url, { replace: false })` are the same
call).

```tsx
await router.navigate("/products?page=2", {
  state: [CarriedProducts(onScreen)],
  loaders: [[ProductsLoader, pending]], // a Promise the test resolves later
});
expect(getAllByRole("listitem")).toHaveLength(onScreen.length); // still page 1
```

A `popstate` event on `window` is a back/forward onto the entry
`history.state` holds (`history.replaceState(entry, "")` first): readers take
that entry as it is. A test that dispatched `__rsc_locationstate` itself has
to go through one of these instead, and a test that rendered a
`useLocationState` component without `renderRoute` has to render it through
`renderRoute`.

### Fixed: back/forward to an entry of the same route restores that entry's page after the history cache dropped it ([#1030](https://github.com/rangojs/rango/issues/1030))

Going back or forward to a history entry on the same route that differs only
in its search params left the wrong page on screen once the entry was no
longer in the client's history cache (20 entries by default). The URL and the entry's
location state changed; the content stayed the page being left. A "load more"
list (`?page=N`) longer than the cache showed it: Back to page 3 from page 24
kept page 24's items under page 3's URL.

| Back to `?page=3` from `?page=24`, entry no longer cached | URL       | Page on screen     |
| --------------------------------------------------------- | --------- | ------------------ |
| Before                                                    | `?page=3` | page 24            |
| Now                                                       | `?page=3` | page 3 (refetched) |

The refetch told the server the client was already on the target URL (the
address bar has moved by the time a back/forward is handled), so the server
found nothing to re-render. It is now told the page actually on screen. A
cached entry, and an entry on a different route, restored correctly before
and are unchanged. So did an entry whose page the app had prefetched within
`prefetchCacheTTL`: its return is served from the prefetch cache without
asking the server, so with link prefetching on the wrong page showed only
once that had expired. Nothing to adopt.

### Fixed: `useLocationState` no longer causes a hydration mismatch when its reader hydrates inside `<Suspense>` ([#1017](https://github.com/rangojs/rango/pull/1017))

After a reload or a back/forward navigation, `history.state` still holds the
location state. The server cannot see it and renders the reader with
`undefined`. A reader at the top of the tree hydrated with `undefined` too and
picked the stored value up afterwards. A reader inside a `<Suspense>` boundary
that hydrated after the root did not: its hydrating render returned the stored
value, React reported a mismatch (`Minified React error #418` in production)
and re-rendered the boundary on the client (#992).

Every hydrating render of `useLocationState` now returns `undefined`, wherever
the reader sits, and the stored value appears on the next render.

| Reader                                             | Hydrating render before | Hydrating render now |
| -------------------------------------------------- | ----------------------- | -------------------- |
| Hydrates with the root                             | `undefined`             | unchanged            |
| Inside a `<Suspense>` that hydrates after the root | the stored value        | `undefined`          |
| Mounted on the client (a navigation, not a reload) | the stored value        | unchanged            |

Nothing to change in app code. A late-hydrating reader takes one extra render,
as readers that hydrate with the root always did. Flash state behaves the same
way and is still cleared after it is read once.

### Added: `renderRoute({ hydrate: true })` hydrates the tree instead of mounting it ([#1017](https://github.com/rangojs/rango/pull/1017))

`renderRoute` from `@rangojs/router/testing/dom` mounted with `createRoot`, so
a test could not see what a hook renders on the server or while hydrating. With
`hydrate: true` it renders the same element to HTML first, puts that HTML in
the container, and hydrates it. The result gains `serverHtml` and
`recoverableErrors`, the hydration errors React reported:

```tsx
const { serverHtml, recoverableErrors, getByTestId } = await renderRoute(
  [{ path: "/grid", Component: Grid }],
  { hydrate: true, locationState: [[GridState, { count: 3 }]] },
);
expect(serverHtml).toContain(">0<"); // the server never sees history.state
expect(recoverableErrors).toEqual([]); // no hydration mismatch
expect(getByTestId("count").textContent).toBe("3");
```

- The server pass runs with `window` and `document` removed, so a
  `typeof window` branch takes its server side.
- Hydrate mode sets `data-hydrated` on `<html>` in an effect, as the production
  root does, and removes it on unmount. A `<Suspense>` boundary that hydrates
  in a later pass is therefore "late" the way it is in a real document.
- A global that stays defined in the server pass (`history`, `localStorage`,
  `navigator`) reads the same in both passes. A hook that reads one outside a
  server snapshot can pass here and still mismatch in real SSR.
- Content that suspends in the server pass is emitted as its `<Suspense>`
  fallback and client-rendered; React reports that in `recoverableErrors`.
- An attribute-only mismatch is not a recoverable error. React keeps the
  server attribute and only logs it.
- It needs `@testing-library/react` 16.2.0 or later and throws on older
  versions, which do not report hydration errors.

Without `hydrate` nothing changes.

### Fixed: a partial request ignores a `Referer` from another origin as its navigation context ([#1019](https://github.com/rangojs/rango/pull/1019))

A partial (navigation) request tells the server which page it is leaving. The
rango client sends that in `X-RSC-Router-Client-Path`. A request without the
header fell back to `Referer`, and only the pathname was matched:
`Referer: https://other.example/product/42` was read as `/product/42` on this
app, so the segment diff, the intercept and `from` were chosen for a page the
visitor was never on (#1005).

The fallback now accepts a `Referer` only when it is on the request's own
origin (scheme, host and port). Otherwise the request has no navigation
context and gets the full match; PPR replay reports
`BYPASS; reason=no-navigation-context`.

| Partial request                                      | Before                                  | Now                               |
| ---------------------------------------------------- | --------------------------------------- | --------------------------------- |
| `X-RSC-Router-Client-Path` present                   | header used                             | unchanged                         |
| no header, same-origin or relative `Referer`         | `Referer` used                          | unchanged                         |
| no header, `Referer` on another host, port or scheme | pathname matched as a route of this app | no navigation context, full match |
| no header, `Referer` that does not parse             | no navigation context                   | unchanged                         |

Nothing changes for navigations made by the rango client, which always sends
the header. `X-Forwarded-Host` and `X-Forwarded-Proto` are not consulted, as
with `originCheck`: behind a proxy that hands the app an internal URL, a
header-less partial request whose `Referer` is on the public origin now takes
the full match.

### Fixed: on a `ppr` route, a loader's handle pushes come from the same run as its data on every replay of the shell ([#1001](https://github.com/rangojs/rango/issues/1001), [#1003](https://github.com/rangojs/rango/issues/1003))

A loader can push handle values next to the data it returns
(`ctx.use(Meta)({ title })`, a breadcrumb, a note). On a `ppr` route the shell
keeps both for an `ssr: false` loader: its data as a pin, its settled pushes
in the recorded handler layer. A replay of the shell decided the two
separately. The data followed the pin. The pushes followed the kind of
request: a document HIT kept the shell's, a client navigation took the ones
the loader made on that navigation. So a soft navigation to a page could show
a title that did not belong to the data under it, and differ from a reload of
the same page.

Both now follow the pin. Where a replay serves a loader's data from the
shell, it shows the shell's pushes for it; where the loader runs, or reads its
own `cache()` entry, it shows that run's or that entry's pushes.

```tsx
const PriceNote = createHandle<string>();

const Price = createLoader(async (ctx) => {
  const price = await db.price(ctx.params.id);
  ctx.use(PriceNote)(price.label);
  return { price, related: db.related(ctx.params.id) }; // a promise: runs on every replay
});

path("/product/:id", ProductPage, { name: "product", ppr: true }, () => [
  loader(Price, { ssr: false }),
]);
```

| Replay of the shell of `/product/42`, after the price changed                                               | Before                                                | Now                                |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------- |
| Document HIT                                                                                                | captured price, captured note                         | unchanged                          |
| Client navigation or prefetch that replays the shell (`x-rango-ppr-replay: HIT`)                            | captured price, **new** note (#1003)                  | captured price, captured note      |
| The same, when the route's own `cache()` missed and the shell supplied the match                            | captured price, **new** note                          | captured price, captured note      |
| Client navigation, `ssr: false` loader with its own `cache()` that pushes a deferred (promise) value        | settled push shown, deferred push **missing** (#1001) | both shown, as on the document HIT |
| Document HIT of a shell stored without loader pins (over `ppr.maxSnapshotBytes`)                            | new price, **captured** note                          | new price, new note                |
| The same, for a note pushed by a loader the `ssr: false` loader awaits with `ctx.use()`                     | new data, **captured** note                           | new data, new note                 |
| Replay of a shell without pins when the loader's run makes no push                                          | new price, **captured** note                          | new price, no note                 |
| Replay of a shell without pins, loader with its own `cache()` whose entry is newer than the shell           | entry's price, **shell's** note                       | entry's price, entry's note        |
| `ppr` route under a route `cache()`, document request that hits the route record and the loader's own entry | entry's price, **record's** note                      | entry's price, entry's note        |
| Any replay, pinned loader that pushed no note at capture and pushes one when it runs on the replay          | captured price, **new** note                          | captured price, no note            |
| Replay of a shell without pins, loader with its own `cache()` whose entry was stored without its pushes     | entry's price, **shell's** note                       | entry's price, no note             |
| Client navigation that replays a shell captured by a navigation alone (no pins), loader pushes on its run   | new price, new note                                   | unchanged                          |
| Loader without `ssr: false` (a hole)                                                                        | its run's or its entry's data and pushes              | unchanged                          |

Nothing to change in app code, and nothing stored changes shape: shell
entries, route `cache()` records and loader `cache()` entries written by
earlier versions are read as they are, and take the new behavior on the next
request.

What an app that never saw these bugs can notice:

- On a `ppr` route with an `ssr: false` loader that returns a promise (so it
  runs on every replay), a client navigation that replays the shell now shows
  the pushes the shell captured, not the ones that navigation's run made. The
  data on that navigation was already the captured data; the pushes now match
  it. They change when the shell is recaptured (TTL/SWR or a tag), or make the
  value live: push it from a loader without `ssr: false`, or push a promise.
- A pinned loader's settled pushes are exactly the ones its capture made. A
  loader that pushes behind a condition shows the capture's answer on every
  replay of that shell, a push or none. Before, a push it made only on the
  replay showed next to the captured data. A deferred (promise) push is still
  delivered on every replay.
- When a shell is stored without loader pins, a run that pushes nothing now
  decides the handle output on a document HIT too.
- Handle pushes keep the order the loader made them in, wherever a run
  replaces recorded copies of them (a shell without pins, a `"use cache"` or
  loader `cache()` replay followed by a live run). A loader that pushes,
  awaits another loader that pushes, and pushes again shows
  `[own, other, own]`, the order an uncached render and its own cache entry
  give. Before, such a run put the loader's own pushes next to each other
  (`[own, own, other]`).
- A loader `cache()` entry that was stored without its pushes shows none on
  a replay of a shell without pins, where the shell's copy used to stay. Such
  an entry is written when another loader started the cached loader first
  (see "Not fixed here", below) or when its handle encode timed out. It refills with its
  pushes on its next miss.
- A corner that got worse: a shell entry that lost one loader pin but not all
  of them (a pin that failed to encode or decode) shows, on a document HIT,
  the live push of a loader that a still-pinned `ssr: false` loader awaits
  with `ctx.use()`, next to that loader's captured data. Before, a document
  HIT kept the captured push there; a client navigation already showed the
  live one. Registering the awaited loader on the route with
  `loader(Dep, { ssr: false })` gives it a pin of its own.

Not fixed here, by design (#1002): a loader that reads a `cache()`-bound
loader with `ctx.use()` before that binding starts (a loader declared ahead
of it, a parent layout) runs it live while the binding serves its cache
entry, so the page can show the entry's data next to the live run's push.
Declare the cached loader first, or read it from the handler, to keep them
together.

### Fixed: a document served from a PPR shell hydrates with the handle data the shell was rendered from ([#1035](https://github.com/rangojs/rango/issues/1035))

On a `ppr` route, a handle value an `ssr: false` loader pushed as a promise
broke hydration on every shell HIT: React error #418 in production,
"Hydration failed because the server rendered HTML didn't match the client"
in dev. The MISS that rendered the page first was clean.

```tsx
const Notes = createHandle<string>();

const Product = createLoader(async (ctx) => {
  const product = await db.product(ctx.params.id);
  ctx.use(Notes)(product.name);
  ctx.use(Notes)(db.stockNote(product.id)); // a promise: a deferred push
  return { product };
});

path("/product/:id", ProductPage, { name: "product", ppr: true }, () => [
  loader(Product, { ssr: false }, () => [cache({ ttl: 300 })]),
]);

// A client component in the page:
function NoteList() {
  return (
    <ul>
      {useHandle(Notes)
        .flat()
        .map((note, i) => (
          <li key={i}>{note}</li>
        ))}
    </ul>
  );
}
```

The shell's HTML had a second, empty `<li>`, and the HIT's data had the
note's text in it, or one row fewer, depending on timing.

The rule now: **a promise pushed from a loader is live and is never in a
shell. To have a value in the shell's HTML, push it settled (await it) from
the `ssr: false` loader, or push it from the handler.**

Three things changed, from the narrowest to the widest:

**(a) What is in a shell's HTML** changes only for promise pushes of
`ssr: false` loaders and of the loaders they await: `push(promise)`, or a
pushed value that holds a promise. The capture rendered an element for such
a push although its record does not keep it: empty when the loader's
`cache()` entry replayed it, holding the capture's value (for every visitor)
when the loader's body ran. It renders none now. Nothing changes for a
loader without `ssr: false`: it never ran at capture, so nothing of it was
ever in a shell.

**(b) On a shell HIT, every loader push made during the request arrives
after hydration**, a live-lane loader's included. It used to race: a push
was in the data the page hydrated with when the loader got to it before the
document's handle data was read, and arrived after hydration otherwise. The
page now hydrates with exactly the handle data the shell's HTML was rendered
from (the handlers' pushes and the settled pushes of the loaders that ran at
capture), and the request's own pushes follow as a normal `useHandle`
update.

**(c) `useHandle`, on every document, `ppr` or not:** a reader that React is
hydrating reads the handle data its HTML was rendered from, wherever its
boundary hydrates, and takes the newer data right after. Before, a reader
inside a boundary that hydrates after the rest of the page (the `loading()`
or `<Suspense>` of a loader) read the newest data, which could already hold
a push its HTML was rendered without: a loader push made after an `await`,
read inside that loader's own boundary, was a hydration error on a normal
document.

| Shell HIT of a `ppr` route                                                                        | Before                                                                         | Now                                                    |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------ |
| A promise push by an `ssr: false` loader with its own `cache()`                                   | an empty element in the HTML, hydration error                                  | not in the HTML; shown right after hydration           |
| A promise push by an `ssr: false` loader without `cache()`                                        | the capture's value baked into the HTML, the current one in the data: mismatch | not in the HTML; the current value, after hydration    |
| A push that holds a promise (`{ title, extra: promise }`) by an `ssr: false` loader               | an element with the capture's fields in the HTML, the current ones in the data | not in the HTML; shown right after hydration           |
| A push by a loader without `ssr: false`, made before its first `await`, read outside its boundary | in the data, not in the HTML: hydration error                                  | shown right after hydration                            |
| The same push, read inside the loader's `loading()` / `<Suspense>`                                | in the boundary's HTML                                                         | shown right after the boundary hydrates                |
| A push by a loader without `ssr: false`, made after an `await`, read inside its boundary          | hydration error (on a document without a shell too)                            | shown right after the boundary hydrates                |
| A shell stored without loader pins (over `ppr.maxSnapshotBytes`)                                  | the capture's push in the HTML, the run's in the data: mismatch                | hydrates with the capture's push, then shows the run's |
| Handler pushes, settled pushes of a pinned `ssr: false` loader                                    | in the HTML and in the data                                                    | unchanged                                              |
| Document MISS, a route without `ppr`, a client navigation: what the HTML and the data hold        | every push before the handler barrier, a deferred one resolved                 | unchanged                                              |

The app change, for a value that has to be in the shell's HTML (a crawler,
the first paint), is one line:

```ts
ctx.use(Notes)(db.stockNote(id)); // a promise: live, after hydration on a HIT
ctx.use(Notes)(await db.stockNote(id)); // settled: baked into the shell
```

Nothing stored changes shape. A router upgrade changes an app's cache
versions (a dependency changed), so no shell captured before the upgrade is
served after it. An app that sets `createRouter({ version })` itself and
keeps the value keeps its shells: one captured before the upgrade still has
the extra element in its HTML and fails hydration until it is recaptured
(its TTL/SWR, or a tag).

What an existing app can notice, in the same order:

- **(a)** A value an `ssr: false` loader pushes as a promise was in a HIT's
  HTML when the loader's body ran at capture (frozen there, for every
  visitor). It is now in the HTML of a document MISS and of a route without
  `ppr` only, and appears right after hydration on a HIT. A crawler that
  reads a HIT's HTML does not see it. Await it before pushing (above) to
  bake it.
- **(b)** A live-lane loader's push made before its first `await` was in a
  HIT's hydration data. It now arrives after hydration, like a push made
  after an `await`: there is one frame of the page without it, where it
  used to be a hydration error (read outside the loader's boundary) or
  already in the boundary's HTML (read inside it).
- **(b)** A shell stored without loader pins shows the capture's handle
  values until hydration, then the run's. Its loader DATA still differs from
  the HTML on hydration, as before (the documented drift of an entry over
  `ppr.maxSnapshotBytes`).
- **(c)** A `useHandle` reader inside a `<Suspense>` or `loading()`
  boundary renders once more after it hydrates when handle data arrived
  between the page's hydration and its own. A reader that hydrates with
  nothing new renders exactly as often as before.
- A capture still waits for a deferred loader push to settle, within
  `ppr.captureTimeout`, and stores no shell when it does not, as before. It
  no longer renders the value.

For tests: `serveShellRequest` (`@rangojs/router/testing/flight`) gains
`result.readHandles()`, the response's handle data as the browser reads it,
`{ hydration, late }`. A HIT's Flight payload now carries the
handle state twice (what it hydrates with, and the state after), so a test
that matched a pushed value in `result.flight` and expected it once reads
`readHandles()` instead. `renderRoute` (`@rangojs/router/testing/dom`) gains
`lateHandles`: handle values applied once the root has hydrated, to test
that a reader hydrates with the document's values.

## 0.20.0 (2026-10-03)

### Breaking: the default `clientChunks` strategy splits `app/routes/<id>` per route instead of one `app-routes` group ([#1023](https://github.com/rangojs/rango/pull/1023))

The built-in strategy keys a client component's group on the segment after
the first route-root marker (`routes`, `pages`, `features`, `app`, …). `app`
is in that list for Next-style `app/<segment>/` layouts, so in a project that
uses `app/` as its source root every route under `app/routes/` landed in one
`app-routes` group (#1022). A group is the loading unit: plugin-rsc imports
the group's module to resolve any one member, so rendering one component
downloads every component in its group. In those projects every route
downloaded every other route's client code.

An `app/` directly followed by another marker that has a directory after it
is now treated as a source root, and the inner marker keys the group. In every
other position `app/` is the route root, as before. Only `app` defers this
way; `routes/view/<sub>/` keeps `view` as the route id.

| Path                                       | Before           | After            |
| ------------------------------------------ | ---------------- | ---------------- |
| `app/routes/product/Gallery.tsx`           | `app-routes`     | `app-product`    |
| `app/routes/product/components/Thumbs.tsx` | `app-routes`     | `app-product`    |
| `app/features/auth/LoginForm.tsx`          | `app-features`   | `app-auth`       |
| `app/pages/cart/Cart.tsx`                  | `app-pages`      | `app-cart`       |
| `src/app/routes/cart/Cart.tsx`             | `app-routes`     | `app-cart`       |
| `src/routes/product/Gallery.tsx`           | `app-product`    | unchanged        |
| `src/pages/product/Gallery.tsx`            | `app-product`    | unchanged        |
| `app/dashboard/widgets/Chart.tsx` (Next)   | `app-dashboard`  | unchanged        |
| `app/features/page.tsx` (Next, file)       | `app-features`   | unchanged        |
| `app/routes/Layout.tsx` (no route dir)     | `app-routes`     | unchanged        |
| `app/routes/products.$id.tsx` (flat files) | `app-routes`     | unchanged        |
| `app/app/routes/x/W.tsx`                   | `app-routes`     | unchanged        |
| `app/components/Header.tsx`                | `app-components` | unchanged        |
| `src/components/Button.tsx`                | default group    | unchanged        |
| `app/routes/cart/X.tsx`                    | `app-routes`     | `app-cart`       |
| `app/features/cart/Z.tsx`                  | `app-features`   | `app-cart`       |
| `src/routes/cart/Y.tsx`                    | `app-cart`       | `app-cart`       |
| `app/routes/components/C.tsx`              | `app-routes`     | `app-components` |

The same route id under different markers is one group, and a group is the
loading unit. The last four rows were three groups before; now
`app/routes/cart/`, `app/features/cart/` and `src/routes/cart/` share
`app-cart`, so rendering any of them downloads all three. A route folder named
`components` (`app/routes/components/`) joins the shared `app/components/`
group. Rename the folder or use a `clientChunks` function if that pooling is
unwanted.

`app/components/` keeps its own `app-components` group, apart from every route
group. Returning the default grouping instead would put it in the router's
`serverChunk` group, which holds every other unmarked client module too.

Files directly in `app/routes/` (the React Router / Remix flat-file layout,
e.g. `app/routes/products.$id.tsx`) have no route directory after the marker,
so they still share one `app-routes` group and load as one unit; a
`clientChunks` function can split them per file. The deferral applies once:
`app/app/routes/<id>/` still keys on the inner `app` and pools as `app-routes`.

What changes for you: chunk file names are hashed, but the group name prefixes
them (`app-routes-<hash>.js` becomes `app-product-<hash>.js`, …). Update a
bundle-size check or CDN rule keyed on `app-routes-*`, and a `clientChunks`
function that compares `directoryClientChunks(meta)` with `"app-routes"`. A
Next-style project with a top-level route folder named after a marker that holds
subdirectories (`app/features/<sub>/`) now groups by `<sub>`; pass a
`clientChunks` function to keep the old grouping. The existing apps in this
repository have no `app/` directory, so their grouping is unchanged; only the
`src/app/` fixtures added for this fix (mini, cloudflare-basic) use one.

`DEBUG=rango:chunks vite build` now also logs one line per emitted client
group at the end of the client build, with its client-reference count and the
size of its chunk:

```
rango:chunks group app-product: 4 client reference(s), 48211 B (14020 B gzip) -> assets/app-product-Bx1.js
```

The `ClientChunks` JSDoc and `docs/client-chunking.md` now state that rendering
any member of a group downloads the whole group's chunk.

### Fixed: an unknown `headScripts` value throws instead of running as `"preinit"` or `"preload"` ([#1024](https://github.com/rangojs/rango/pull/1024), [#1027](https://github.com/rangojs/rango/pull/1027))

`headScripts` takes `"preinit"` (the default) or `"preload"`. Any other value,
such as the typo `"prenit"`, used to be accepted silently. It now throws in
both places the value is read:

| Where you pass it                                                           | Before                        | Now                                    |
| --------------------------------------------------------------------------- | ----------------------------- | -------------------------------------- |
| `rango({ headScripts })`                                                    | ran as `"preinit"`            | throws when the SSR entry is generated |
| a custom SSR entry: `createSSRHandler` / `createShellCaptureHandler` `deps` | ran the inline bootstrap path | throws when the handler is created     |

```
rango({ headScripts }) must be "preinit" or "preload", received "prenit"
[ssr] headScripts must be "preinit" or "preload", received "prenit"
```

Nothing changes for a config that omits the option or passes one of the two
values. A custom SSR entry that leaves `headScripts` undefined keeps the
inline bootstrap, as before.

### Fixed: the client entry's `modulepreload` is fetched at default priority after the head chunk scripts, so hydration doesn't wait behind images ([#1026](https://github.com/rangojs/rango/pull/1026))

With `headScripts: "preinit"` (the default), React writes the browser entry's
preload hint as `<link rel="modulepreload" fetchPriority="low">`, ahead of the
head chunk scripts. React hard-codes that priority for `bootstrapModules`
(react-dom 19.3.0 `react-dom-server.edge.production.js:546`) and claims the
URL (`:565`), so no `preloadModule` or `preinitModule` call can replace it.
Chromium fetches the hint at Low. Once it raises in-viewport images to High
after the first layout, the entry queues behind them, and hydration waits for
a few-hundred-byte file long after the head chunk scripts it imports have
arrived (#1025).

The SSR handler now rewrites that one tag, in the live HTML stream and in the
stored PPR shell prelude: it drops `fetchPriority="low"` and moves the tag
after the head chunk scripts and preloads React writes right behind it, ahead
of your own head content (`<title>`, `<meta>`, inline scripts and styles).
The request nonce, the executing `id="_R_"` script,
React's URL claim, PPR resume, and the single entry fetch stay as they were.
Nothing to change in your config. The production document goes from:

```html
<head>
  <link rel="stylesheet" href="/assets/entry-Bv9651rI.css" />
  <link
    rel="modulepreload"
    fetchpriority="low"
    href="/assets/index-xuT08BmS.js"
  />
  <script src="/assets/entry.rsc--Kjc-IQx.js" type="module" async=""></script>
  <script src="/assets/react-CiYhaMbR.js" type="module" async=""></script>
  <script src="/assets/router-CQUOyATP.js" type="module" async=""></script>
</head>
```

to:

```html
<head>
  <link rel="stylesheet" href="/assets/entry-Bv9651rI.css" />
  <script src="/assets/entry.rsc--Kjc-IQx.js" type="module" async=""></script>
  <script src="/assets/react-CiYhaMbR.js" type="module" async=""></script>
  <script src="/assets/router-CQUOyATP.js" type="module" async=""></script>
  <link rel="modulepreload" href="/assets/index-xuT08BmS.js" />
</head>
```

(Trimmed from the measured fixture: `crossorigin`, `data-precedence`, the
meta tags and the other head chunks are left out. The fixture has no head
content of its own after the chunks, so there the tag closes `<head>`.)

This is a trade-off. Image pages where the Low entry gated hydration
hydrate 0.15 to 3.3 s earlier (4 of the 12 image cells); the other image cells
are unchanged. Text-only pages served over a priority-honouring HTTP/2 link
hydrate or take the first click 12 to 56 ms later (at most 2.5%). Without the attribute, Chromium fetches
the hint at High. As the last High request, it is sent after the head chunks:
the HTTP/2 server sends streams of equal priority first in, first out, so the
346-byte entry arrives with the last head chunk instead of before it. Placing
the hint first instead (High, where React writes it) took one of HTTP/1.1's
six connections ahead of the react chunk: on image pages over HTTP/1.1 that
measured LCP +84 ms (Fast 4G) and hydration +91 ms (Slow 4G), so the tag
moves.

Measured with Chromium 153 through CDP, 20 interleaved runs per variant and
cell, 36 cells: image, text and text+CSS pages; HTTP/1.1 and HTTP/2; six link
profiles. The fixture has a 346-byte entry, ten head chunk scripts of about
304 KB gzip, and, on the image page, a 342 KB hero plus 12 thumbnails above the
fold. `relay-*` profiles run through a link emulator that keeps the server's
priority order; the others use DevTools throttling. Median change, after minus
before, in ms, with 95% CIs:

| Page / protocol / link   | Hydration                   | First click                 | LCP                    |
| ------------------------ | --------------------------- | --------------------------- | ---------------------- |
| images / h1 / Fast 4G    | -912 [-915, -908] (-47%)    | -906 [-913, -904] (-47%)    | -160 [-172, -150]      |
| images / h1 / relay Fast | -884 [-894, -870] (-55%)    | -860 [-883, -845] (-53%)    | -96 [-122, -60]        |
| images / h2 / relay Slow | -3321 [-3498, -3315] (-43%) | -3333 [-3452, -3261] (-43%) | -322 [-1040, 142] n.s. |
| images / h2 / relay Fast | -153 [-157, -137] (-14%)    | -158 [-167, -150] (-14%)    | +22 [-32, 86] n.s.     |
| text / h2 / relay Slow   | +56 [4, 58] (+2.5%)         | +4 [-2, 42] n.s.            | -14 [-16, -12]         |
| text / h2 / relay Fast   | +34 [-1, 53] n.s.           | +12 [3, 35] (+2.0%)         | -4 [-4, 0] n.s.        |

- No FCP or LCP regression is significant in any of the 36 cells. The other
  significant regressions are +9 ms hydration on text / h1 / Slow 4G
  (CI [2, 109], +0.3%) and +2 ms first click on text+CSS / h1 with no
  throttling at 1x CPU (CI [1, 4]).
- CDP confirms the priority change: the entry request is `Low` (initial and
  final) in all 1440 runs before and `High` in all 1440 runs after, with
  exactly one entry request per run in both.
- Limits: one machine (Apple M5 Pro), loopback, emulated links with no TCP slow
  start, loss or jitter, one synthetic fixture. The HTTP/2 server is Node's
  `http2` (nghttp2), which honours Chromium's priorities and sends
  equal-priority streams first in, first out. CDNs schedule differently, and
  the text-page cost depends on that scheduling.
- `headScripts: "preload"` and custom SSR entries without `headScripts` keep
  the inline `import()` bootstrap, which has no entry hint: unchanged.
- The tag is only ever placed between two complete tags React wrote: an
  inline `<script>` or `<style>` in your `<head>` is never scanned, so text
  such as `"<body>"` or `"</head>"` inside it can't attract the tag.

## 0.19.1 (2026-10-01)

### Breaking: `"use cache"` refuses a loader value read with `ctx.use()` or `getRequestContext().use()` when the loader's run read `cookies()`, whichever code started it ([#1014](https://github.com/rangojs/rango/pull/1014))

A `"use cache"` function that reads a loader threw when the loader's body
read `cookies()`, `headers()`, `ctx.request.headers`, the theme or a
`{ cache: false }` variable, but only when the cached function was the first
to read that loader in the request (#1011). When a handler's `ctx.use()` or
`getRequestContext().use()`, the route's `loader()` binding or a parent
layout's binding started it first, the cached function got the request's
memoized value unchecked. The entry, keyed by route, URL and args, stored the
first visitor's value and served it to every later visitor of that URL.

```ts
export const UserLoader = createLoader(
  async () => `user-${cookies().get("u")?.value}`,
);

async function greetingFor(ctx: HandlerContext) {
  "use cache";
  return `greeting:${await ctx.use(UserLoader)}`;
}

path("/b", async (ctx) => [await ctx.use(UserLoader), await greetingFor(ctx)]);
path(
  "/c",
  (ctx) => greetingFor(ctx),
  {},
  () => [loader(UserLoader)],
);

// Before: visitor b on /b or /c is served "greeting:user-a".
// After: greetingFor rejects with `cookies() cannot be called inside a
// "use cache" function. Loader "..." called it, and the cached function
// reads that loader's value. ...`, as it already did when it read first.
// The same holds when both reads use getRequestContext().use(UserLoader)
// (server actions and code without a handler ctx).

// Migration: read the loader outside and pass the value in; it becomes part
// of the key.
async function greetingFor(user: string) {
  "use cache";
  return `greeting:${user}`;
}
const greeting = await greetingFor(await ctx.use(UserLoader));
```

| The cached function reads a loader that read identity             | Before                                                                | After                                                                                             |
| ----------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| The cached function starts it                                     | throws                                                                | throws (unchanged)                                                                                |
| A handler, the route's or a parent layout's `loader()` started it | stores visitor a's value                                              | throws the same error once the value settles                                                      |
| A handler and the function both use `getRequestContext().use()`   | stores visitor a's value                                              | throws the same error once the value settles                                                      |
| It reads a loader that read (`ctx.use` chain)                     | stores visitor a's value                                              | throws, naming both loaders                                                                       |
| A loader `cache()` binding with a `key()` (MISS or HIT)           | stores visitor a's value                                              | throws                                                                                            |
| The read settles after the value (a nested promise in it)         | stores visitor a's value                                              | each visitor gets their own value; nothing is stored; `onError` reports a `cache-write` error     |
| The function calls `ctx.use()` and never awaits it                | stored the function's result (the loader value was not in it)         | nothing is stored (fails closed); `onError` reports a `cache-write` error; no unhandled rejection |
| On a `ppr` route                                                  | the render stored visitor a's value in the entry; the capture refused | the render fails (500, or the error boundary) for every visitor; no shell capture is scheduled    |
| The loader read no identity                                       | stored                                                                | stored (unchanged)                                                                                |
| A handler reads it under a route `cache()`, no `"use cache"`      | reads                                                                 | reads (unchanged)                                                                                 |

Three cases fail closed:

- The read refuses even when the cached function never uses the value
  (`await ctx.use(UserLoader)` and then returns something else). It can't
  tell, and the first-reader path throws there too.
- A refusal inside a nested `"use cache"` function also refuses every
  enclosing `"use cache"` function's write, even when the outer one catches
  the inner rejection: the outer entry would hold what the inner one read.
- A read whose result does not reach the cached value but settles before the
  entry is encoded (a handle push from the same loader whose promise reads
  `cookies()` later) also fails the write: the check cannot tell which value
  a late read feeds.

## 0.19.0 (2026-10-01)

Upgrading from 0.18: what to change. Each entry below has the details.

- **`transition({ when })` runs in the browser.**
  - Write the predicate inline in `urls()`, or export it from a `"use client"` module.
  - Read `from` / `to` (`url`, `params`, `routeName`, `state`) instead of `currentUrl` / `currentParams` / `ctx.get()`.
  - Read location state with `Def.read(to)`.
  - A server function now fails dev startup and the build.
- **`intercept({ when })` reads the same shape.**
  - `from.pathname` is now `from.url.pathname`.
  - `params` is now `to.params`.
- **Identity reads in cached code.**
  - `ctx.request.headers` and `getRequestContext().cookie()` / `.cookies()` now refuse where `cookies()` does: in a `"use cache"` body, in a handler under `cache()`, and in a `ppr` capture.
  - The same applies to a loader body that starts inside `"use cache"`, including a `{ cache: false }` `ctx.get()`.
  - Copy the value in middleware and include it in `key()`, read it in a live loader, or pass it into the `"use cache"` function.
- **Typed location state.**
  - `state` on `push()` / `replace()` / `<Link>` takes called entries (`[Def(value)]`).
  - In unit tests, key a definition with `withLocationStateKey()`.
- **Cache keys.** `cache({ key })` results (route, response route, and a loader's own `cache()`) are stored namespaced, and a nested `cache()` inherits `condition()` and `tags`. Stored key strings change, so entries on stores that don't version per build miss once.
- **PPR.** A hole always reads the cache store, never the shell's copy. Give a hole its own cache, or make it shell material.
- **Custom shell stores.** `ShellCacheEntry` lost fields nothing produced, and every entry field must round-trip.

### Breaking: a loader's own `cache({ key })` result is stored namespaced, so it can't name another loader's entry ([#1012](https://github.com/rangojs/rango/pull/1012))

A loader's own `cache({ key })` result was stored as the entry key verbatim
(#1009). The default loader key is `loader:<loaderId>:<host><path>`, and a
`key()` often returns request input, so a request could send a value equal
to another loader's key: a `key()` returning the `x-variant` header, sent
`loader:<AccountLoader id>:localhost/account`, read `AccountLoader`'s entry
(serving its data from the wrong loader) or, on a miss, overwrote it. Two
loaders whose `key()` returned the same value shared one entry, and a value
equal to a `"use cache"` key (`use-cache:<id>:...`, the same store item
family) named that entry. #991 closed this for route and response-route
keys; loader keys were left raw.

A loader's `key()` result is now stored as `loader:<loaderId>:key:` plus its
URI encoding, so it can't equal a default loader key, another loader's key,
or a `"use cache"` key:

```tsx
loader(ProductLoader, () => [
  cache({ ttl: 300, key: (ctx) => `product:${ctx.params.slug}` }),
]);
// Before: the entry key was "product:shoe".
// After:  it is "loader:<ProductLoader id>:key:product%3Ashoe".
```

A store `keyGenerator` result is stored as returned, as on routes, and the
default key is unchanged. Any `key()` or `keyGenerator` still declares
request identity (#972).

The breaking part: stored key strings change for loaders with a `key()`, so
those entries miss once. `CFCacheStore` versions its keys per build and
`MemorySegmentCacheStore` starts cold on restart; the one-time miss applies
to a `CFCacheStore` with a pinned `version`, to `VercelCacheStore` without
`version` and to custom `SegmentCacheStore`s that don't version their keys.
Tests that assert a loader's raw `key()` result as the store key need the
namespaced form.

Migration: nothing to change in `key()` functions. On `CFCacheStore` the
result is URI-encoded twice in the Cache API URL (here, then by the store),
so a reserved character such as `:` takes 5 bytes there; a 2 KB result of
reserved characters still caches (8 KB measured locally on workerd), but
keep request-derived keys short or hash them.

### Fixed: a prefetched intercept target opens the modal from a page where the intercept applies ([#1008](https://github.com/rangojs/rango/pull/1008))

A prefetch of a route an intercept targets, made from a page where the
intercept does not apply (its `when` returned false), was stored in the
prefetch slot every page shares. A later click on the same link from a page
where the intercept applies reused it and rendered the full page instead of
the modal, for the prefetch cache lifetime (#1007). The server marked a
response source-specific only when the intercept matched.

```tsx
intercept("@modal", "product", <ProductModal />, {
  when: ({ from }) => from.url.pathname === "/",
});

// On /about: <Link to="/product/a" prefetch="hover" /> is hovered (full page).
// Then on /: <Link to="/product/a" /> is clicked.
// Before: the full product page renders (the /about prefetch was reused).
// After: the modal opens over /.
```

Now partial (navigation and prefetch) responses for a route an intercept
targets carry `x-rsc-prefetch-scope: source`, matched or not, so the browser
keeps them per source page, and they get no prefetch `cache-control`. A route
no intercept targets keeps the shared entry. Document responses, and the full
payload a partial request without navigation context falls back to, do not
carry the header: they have no source page.

| Target route                                   | Before           | After                               |
| ---------------------------------------------- | ---------------- | ----------------------------------- |
| An intercept targets it and applies here       | per source       | per source                          |
| An intercept targets it, `when` false here     | shared (the bug) | per source                          |
| An intercept targets it, same-route navigation | shared (the bug) | per source                          |
| No intercept targets it                        | shared           | shared                              |
| Custom `revalidate()` reading `currentUrl`     | shared           | shared: use `prefetchKey=":source"` |

### Breaking: `ctx.request.headers` and `getRequestContext().cookie()` / `.cookies()` refuse where `cookies()` does ([#999](https://github.com/rangojs/rango/pull/999))

The identity guards stopped `cookies()`, `headers()`, the theme reads and a
`{ cache: false }` variable from reaching a shared entry, but three raw reads
went around them (#976): `ctx.request.headers` (the same `Request` in
handlers, middleware, loaders and `getRequestContext().request`) and
`getRequestContext().cookie()` / `.cookies()`. A `"use cache"` function keys
a `ctx` or a `Request` argument by its route and URL only, so a header read
in its body stored the first caller's value and served it to every later
caller. A handler under `cache()` or on a `ppr` route stored it in the
shared record or shell, and a loader's own `cache()` without `key()` stored
it in its entry.

Each of these reads now goes through the same guard as `cookies()`, with
the same scopes, order and error style:

```ts
// Before: the first caller's accept-language was stored in the entry.
// After: throws `ctx.request.headers cannot be read inside a "use cache"
// function`.
async function getGreeting(ctx: HandlerContext) {
  "use cache";
  return greet(ctx.request.headers.get("accept-language"));
}

// Migration: read it outside and pass it in; it becomes part of the key.
async function getGreeting(language: string | null) {
  "use cache";
  return greet(language);
}
const greeting = await getGreeting(ctx.request.headers.get("accept-language"));
```

| Where the read runs                                              | Before                      | After                                                               |
| ---------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------- |
| Middleware; a handler outside `cache()` and `ppr`; a live loader | reads                       | reads (unchanged)                                                   |
| A handler or layout under `cache()`                              | stored in the shared record | throws `... cannot be read inside a cache() boundary`               |
| A `"use cache"` body, and a loader it awaits                     | stored in the entry         | throws `... cannot be read inside a "use cache" function`           |
| A `ppr` capture render                                           | baked into the shell        | refuses the capture (once-per-key warning); the route keeps MISSing |
| A loader's own `cache()` without `key()`                         | stored in the entry         | the fill fails with the identity error and stores nothing           |

`ctx.request.clone()` returns a clone guarded the same way.
`new Request(ctx.request)` and `fetch(ctx.request)` never throw (the platform
copies the headers without calling the getter), but they are not guarded
either: the copy is a plain `Request`, and a fetch forwards the visitor's
`Cookie` and `Authorization`, so its response is per visitor. Don't make
either in a cached body. `console.log(ctx.request)` on Node reads no header
through the guard. `ctx.request` stays a real `Request` (the guard is an own,
non-enumerable `headers` getter on it, not a Proxy), and the router's own
header reads bypass it.

A cache's own `key()`, store `keyGenerator`, `condition()` and `tags()`
function, and `onError`, read request identity freely, in every scope above
and at capture: the value picks or labels the entry, or is only observed; it
is never rendered. A `"use cache"` body, a loader body or a segment render
they start is guarded as usual.

| Callback                                                 | Before                                                                                              | After                      |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------- |
| A route `key()`                                          | reads (a capture reuses the request's result)                                                       | reads (unchanged)          |
| A store `keyGenerator`, `condition()`, `tags()` function | `cookies()` / `headers()` refused a `ppr` capture (a capture resolves them again); raw reads passed | every identity read passes |
| `onError`                                                | `cookies()` / `headers()` refused a capture or threw in a cached scope; raw reads passed            | every identity read passes |

The breaking part: code that reads `ctx.request.headers` or
`getRequestContext().cookie()` / `.cookies()` in the scopes above now
throws or refuses the capture. The most common case is a handler under a
keyed `cache()` that renders the header its `key()` partitions by:

```tsx
// Before: the handler read the header directly.
// After: copy it in middleware; the key() keeps each value in its own record.
const Tier = createVar<string>();

middleware(
  async (ctx, next) => {
    ctx.set(Tier, ctx.request.headers.get("x-tier") ?? "free");
    return next();
  },
  () => [
    cache(
      {
        ttl: 300,
        key: (ctx) => `tier:${ctx.request.headers.get("x-tier") ?? "free"}`,
      },
      () => [path("/pricing", (ctx) => <Pricing tier={ctx.get(Tier)} />)],
    ),
  ],
);
```

Migration:

- `"use cache"`: read the header before the call and pass it in as an
  argument.
- A handler under `cache()` or on a `ppr` route: copy the value in
  middleware (`ctx.set()`) and include it in the `key()` or the store
  `keyGenerator`, or read it in a live loader (no `ssr: false`), which runs on
  every request, HITs included.
- A loader's own `cache()`: add a `key()` that includes the header.
- `getRequestContext().cookie()` / `.cookies()` were never on the public
  type; use `cookies()`, which answers the same way.

`getRequestContext().theme` has been guarded since 0.18.0 (#971).

### Breaking: `transition({ when })` runs in the browser, with `{ kind, from, to, isAction, action }` ([#1006](https://github.com/rangojs/rango/pull/1006))

`when` used to run on the server while the route resolved, so its decision
was frozen into whatever response carried it: a prefetch decided against the
page it fired from, not the page the click left (the prefetch caveat); a
`cache()` or prerender hit replayed a stored decision; a layout the
navigation kept never re-ran its `when` at all (#989). The decision also
changed the rendered tree, so a same-route navigation that flipped
`true -> false -> true` remounted the route and lost its component state
(#995).

`when` is now a browser predicate. It runs once per navigation, at the
first commit that presents the destination, with the committed location
being left (`from`) and the destination (`to`):

```ts
// Before: server-side, revalidate()-shaped args
transition({ when: ({ currentParams }) => currentParams?.n !== "b" });
transition({ when: (ctx) => ctx.get(KeepScroll) === true });

// After: inline in urls() (the build hoists it into a client module)
transition({ when: ({ from }) => from.params.n !== "b" });
// ...or read location state the Link pushed
transition({ when: ({ to }) => KeepScroll.read(to)?.keep === true });
```

- `from` / `to` are `{ url, params, routeName, state }`; `state` is the
  entry's `history.state`, read with `Def.read(location)` (a new overload
  that reads a snapshot and never clears flash state). `to` is `from` for
  `kind: "action"` and `kind: "revalidate"`.
- `kind` is `"push" | "replace" | "pop" | "action" | "revalidate"`;
  `isAction()` is the `revalidate()` matcher, and `action` carries
  `{ id, formData, result, error }` on action commits, the error-boundary
  commit included.
- The navigation holds only when every committed segment's `when` returns
  true, kept or re-sent (#989). `false` commits urgently, for every kind
  (navigations, actions, `refresh()` and stale revalidations): the
  `loading()` skeleton streams, and every `<ViewTransition>` class is set to
  `"none"` instead of removing the element, so nothing remounts (#995). A
  throw counts as `false` and is logged with `console.error`.
- `from.routeName` / `to.routeName` are typed from the generated route map
  (`DefaultRouteName`) and are `undefined` for an unnamed route or a hidden
  include scope; internal names never reach a predicate.
- It never runs on the document load, on progressive-enhancement paths, or
  on the server. A prefetch no longer decides anything.

In `urls()`, `when` must reach the browser: write it inline (the Vite
plugin hoists the literal passed to the router's `transition` into a
`"use client"` module; a free server binding, a server-only import,
`import()`, `import.meta` other than `import.meta.env`, or `this` /
`arguments` of the enclosing function is a build error that names it), or export
it from a `"use client"` module and import it. A server function or a
non-function fails dev startup, the build and HMR re-discovery with the
route name and pattern; a route discovered at runtime throws the same error
at render. `clientUrls()` accepts `when` inline. Handler and middleware
context (`get()`, `env`) does not exist in the browser: set location state
from the handler, middleware or a `Link` and read it from `to.state`.
Middleware-set location state reaches the predicate on a PPR replay HIT
too.

`runTransitionWhen(when, { kind, from, to, action })` from
`@rangojs/router/testing` builds the same context and returns
`{ applied, gatedOff, context }` (was `{ kept, dropped, whenContext, ctx }` over
a request). `renderRoute` decides `navigate()` as `kind: "push"` and the new
`router.refresh()` as `kind: "revalidate"`. In a Vitest project the hoist
and the validation do not run: an inline `when` stays a plain function.

### Breaking: `intercept({ when })` selectors read `from` / `to` locations ([#1006](https://github.com/rangojs/rango/pull/1006))

An intercept selector now sees the same location shape as
`transition({ when })`, without `state` (history state never reaches the
server):

```ts
// Before
intercept("@modal", ".product", ProductModal, {
  when: ({ from, params }) =>
    from.pathname === "/shop" && params.id !== "gift-card",
});

// After
intercept("@modal", ".product", ProductModal, {
  when: ({ from, to }) =>
    from.url.pathname === "/shop" && to.params.id !== "gift-card",
});
```

`from` and `to` are `{ url, params, routeName }` (`ServerRouteLocation`).
`from` is the page the navigation leaves, or, while an intercept is open, the
intercept's source page (the page under the modal), as `from` was before.
`from.params` are the source route's params, which the selector could not
read before; `fromRouteName` / `toRouteName` / the top-level `params` are
gone in favor of `from.routeName`, `to.routeName` and `to.params`.
`request`, `env` and `segments` are unchanged. A selector that throws no
longer fails the request: it does not intercept (the full page renders) and
the error is logged with `console.error` and the route name.

### Added: `transition: false` on a single navigation ([#1006](https://github.com/rangojs/rango/pull/1006))

`router.push(url, { transition: false })`, `router.replace(url, {
transition: false })` and `<Link transition={false}>` present that one
navigation the way a `when` returning `false` does: an urgent commit and no
view transition. No `when` predicate is called. Back/forward, action and
revalidation commits are not started by these calls and are unaffected.

### Breaking: a `"use cache"` entry carries the tags of the `"use cache"` functions it calls, so `updateTag()` of an inner tag evicts it ([#996](https://github.com/rangojs/rango/pull/996))

A `"use cache"` function that called another stored the inner value in its
own entry, but not the inner function's tags (#980). `updateTag()` or
`revalidateTag()` of an inner tag dropped the inner entry and left the outer
one serving the old inner value until it expired. The same-request check
from 0.18.0 did not see the outer call as tagged by it either, so a request
that invalidated the inner tag could still reuse an outer call it started
earlier.

```ts
async function getStock(sku: string) {
  "use cache";
  cacheTag("stock");
  return db.stock(sku);
}

async function getProductCard(sku: string) {
  "use cache";
  return { sku, stock: await getStock(sku) };
}

// Before: updateTag("stock") dropped getStock's entry; getProductCard's
// entry kept serving the old stock until it expired.
// After: getProductCard's entry is tagged "stock" too and goes with it.
```

The outer entry takes the inner call's tags whether the inner call ran, was
read from the store (its stored tags) or joined another call's execution. A
`"use cache"` component whose returned JSX renders a server component that
calls another `"use cache"` function takes that call's tags too: the call
runs while the value is encoded for the store write, after the body
returned. So does every entry above an intermediate call whose value holds
a nested call still running (`{ stock: getStock(sku) }`, unawaited). A
stale inner entry's background refresh adds nothing to the outer entry,
which holds the stale value. A route `cache()` record and a loader's own `cache()` entry
already stored the tags of the `"use cache"` reads inside them; nested
`"use cache"` now does the same.

The breaking part: an outer entry is evicted by every tag of the calls
inside it, so after an invalidation of an inner tag the outer function runs
again where it used to serve its entry. Entries written before this release
carry only their own tags until they expire or are rewritten.

### Breaking: `cache({ key })` results are stored namespaced, so a `key()` result can't name another record ([#991](https://github.com/rangojs/rango/pull/991))

A route or response-route `cache({ key })` result was stored as the record
key verbatim (#975). A record key has no route discriminator, and a `key()`
often returns request input, so a client could send a value equal to another
record's key and write one route's content under the other route's entry:
the header value `doc:<host>/pricing` returned raw by a `key()` on `/other`
named `/pricing`'s default-keyed record, and `gold|doc%3A<host>%2Fpricing`
named gold's nested `/pricing` record (#970). On a response route, the
header `json:<host>/api/b` made `/api/b` serve `/api/a`'s body.

Every `key()` result is now stored as `key:` plus its URI encoding, and a
default key inside a composed key is URI-encoded, so no `key()` result can
equal a default key or a composed key, and no two composed keys are equal:

```tsx
cache({ ttl: 300, key: (ctx) => `tier:${tierOf(ctx)}` }, () => [
  path("/pricing", PricingPage),
]);
// Before: the record key was "tier:gold".
// After:  it is "key:tier%3Agold"; nested, "key:tier%3Agold|key:v%3Aa" or
//         "key:tier%3Agold|doc%3A<host>%2Fpricing"; a response route's
//         entry is "response:key:tier%3Agold".
```

The same scheme keys route records, response-route entries, the `ppr` shell
partition (`<host><path>:shell|key%3Atier%253Agold`) and client navigation
replay. A `cache()` chain with no `key()` keeps its default key or store
`keyGenerator` result unchanged.

The breaking parts:

- Stored key strings change, so keyed entries miss once. `CFCacheStore` and
  shells on every store are versioned per build, and `MemorySegmentCacheStore`
  starts cold on restart, so for them a deploy is already cold. The one-time
  miss for existing keyed entries applies to `VercelCacheStore` without
  `version` and to any custom `SegmentCacheStore` that doesn't version its
  keys.
- Tests that assert raw keys need the namespaced form. `shellCacheKey(url,
searchParams, partition)` namespaces a `key()` result as production does, so
  a string `partition` now means a `key()` result. For a store `keyGenerator`
  partition, pass `{ generated: [result] }` (with `keys` for `key()` results
  alongside; the new `ShellCachePartition` type).

Migration: nothing to change in `key()` functions. The old advice to prefix
or encode request input in `key()` is no longer needed for isolation; a
readable prefix is still good practice, and normalizing to the values you
serve keeps the number of entries (and `ppr` shells) bounded.

### Breaking: a nested `cache()` inherits the enclosing `condition()` and `tags`, and an enclosing store's `keyGenerator` partitions it ([#991](https://github.com/rangojs/rango/pull/991))

A nested `cache()` took `condition` and `tags` from its own config only, and
an enclosing `cache({ store })`'s `keyGenerator` did not reach a nested
`cache()` on another store (#974):

- a request an outer `condition()` refused still read and wrote the nested
  record, and a `ppr` route under it served and captured a shell;
- `updateTag(outerTag)` left the nested records, and the shells built from
  them, in place;
- the nested store's records, and a `ppr` shell under them, were shared
  across the outer store's `keyGenerator` partitions (a locale, say).

Now `condition` combines with AND (an inner boundary caches only when every
enclosing `condition()` allows it; record reads, writes and the `ppr` shell
alike), `tags` combine by union (static and function forms), and each
enclosing no-`key()` scope on another store (the app-level store included)
adds its `keyGenerator` result to the nested record key and shell partition.
A result equal to the default key keeps its position as an empty part, and
when every one equals the default key the key is unchanged. `ttl`, `swr` and `store` still come from the nearest `cache()`,
and `cache(false)` is unchanged. A loader's own `cache()` and `"use cache"`
stay independent layers.

```tsx
cache({ condition: (ctx) => !isPreview(ctx), tags: ["catalog"] }, () => [
  cache({ ttl: 60, tags: ["prices"] }, () => [path("/prices", PricesPage)]),
]);
// Before: a preview request read and wrote the /prices record, which was
// tagged "prices" only, so updateTag("catalog") left it.
// After: a preview request renders /prices live, and the record is tagged
// "catalog" and "prices": updateTag("catalog") evicts it and its shells.
```

Migration: a nested `cache()` that relied on caching despite an outer
`condition()` needs to move out from under it. Records under a nested
`cache({ store })` whose outer store has a partitioning `keyGenerator` move
to new keys and miss once. Records whose key does not change (a nested chain
with no `key()`) and that were written before the upgrade keep only their own
tags until they expire: on a store that doesn't version its keys
(`VercelCacheStore` without `version`, a custom store), `updateTag(outerTag)`
won't evict them, so purge those records or set `version` when you deploy.

### Breaking: a PPR hole reads the cache store, never the shell's copy of a value ([#998](https://github.com/rangojs/rango/pull/998))

A hole is a live-lane loader (no `ssr: false`) read under `loading()` or an
inline `<Suspense>`, or a promise nested in an `ssr: false` loader's return.
It is dynamic or has its own cache; it never reads the shell snapshot.

Before, when an `ssr: false` loader read a `"use cache"` (or loader
`cache()`) entry during the capture, the shell stored that entry and a HIT
served it to every reader of the key, holes included. A live loader reading
the same `"use cache"` key, or a promise in the `ssr: false` loader's own
return calling it, showed the capture's value for the shell's whole
lifetime: past the entry's own ttl/swr, and past a `revalidateTag()` the same
request made.

Now the shell stores its recorded handler output and the `ssr: false`
loaders' baked containers, and nothing else. Every cache read on a HIT goes
to the store:

- a hole reading a key an `ssr: false` loader also read shows the store's
  current value once the entry refreshes, while the baked container keeps
  the captured one;
- an `ssr: false` loader that runs on a HIT reads the store too. One whose
  return holds promises runs on every HIT. So does every promise-free one on
  a page whose capture saw a loader push it could not record (a deferred
  push, or one holding a promise): that flag is per capture, so each such
  loader body runs in the background on each HIT, and its `"use cache"` and
  `cache()` reads are now real store reads there (a Cache API or KV read on
  `CFCacheStore`, which can start a background refresh of a stale entry).
  Its baked container paths still come from the shell, and so do its settled
  handle pushes, those replayed inside its body included: the prelude
  rendered them, so they stand and the settled pushes of the run are
  dropped. Its nested promises and deferred pushes carry the run's values.
- a loader the route registers on the live lane is a hole even when an
  `ssr: false` loader awaited it at capture, or awaits it on the HIT: its
  data and its handle pushes, and those of the loaders it awaits, carry its
  run's values on a HIT and on a client navigation, also when a
  recapture's `"use cache"` hit replayed them. A run that throws, or makes
  no push, shows none of the capture's pushes once its run ends; a hole
  slower than the handler barrier shows the shell's copy in the first
  snapshot until then. A hole with its own loader `cache()` that hits shows
  the pushes that entry recorded, none if it recorded none, matching the
  data it serves.
- a dependency the route does not register, awaited at capture by an
  `ssr: false` loader outside any live loader, is on neither lane: its
  settled handle pushes come from the shell on a HIT, as the prelude shows
  them, even when a live loader also awaits it, while its data carries the
  run's value. To keep its pushes live, declare it as its own `loader()` on
  the route.

If a hole needs a value that stays put, give it its own cache (a
`"use cache"` profile, a loader `cache()`), or make it shell material (a
promise-free `ssr: false` loader).

For custom stores and diagnostics: `ShellCacheEntry.snapshot` holds only
`"segment"` and `"loader"` records (the `"item"` member of the record-family
union is gone), so shell entries are smaller, and the HIT tail's
`ppr-tail` Server-Timing prints `records=segment:1` with no `pruned=item:N`
(`pruned=` now appears only when a navigation-only entry drops its loader
pins).

### Breaking: one identity-read guard; a loader body inside `"use cache"` refuses a non-cacheable `ctx.get()` ([#998](https://github.com/rangojs/rango/pull/998))

`cookies()`, `headers()`, the theme reads (`ctx.theme`,
`getRequestContext().theme`) and `ctx.get()` of a `{ cache: false }`
variable now go through one guard and refuse in the same places.

- A loader body entered inside a `"use cache"` function
  (`await ctx.use(Loader)` in the cached body) now throws on a non-cacheable
  `ctx.get()`, as it already did on `cookies()`, `headers()` and a theme
  read. Before, the read was allowed and the loader's value was stored in the
  `"use cache"` entry, under a key that did not include it, so the next
  caller got the first caller's value. Read the variable before calling the
  cached function and pass it in as an argument.
- During a PPR shell capture, an identity read refuses the capture first,
  inside a `"use cache"` body or a `cache()` boundary too, and throws the
  capture's error. Before, `cookies()`, `headers()` and a theme read there
  threw the `"use cache"` or `cache()` error without flagging the capture.
- A non-cacheable `ctx.get()` refused inside a `cache()` boundary now names
  a string key in its message, as the `"use cache"` refusal already did.
- A non-cacheable `ctx.get()` refused during a PPR capture now throws
  `ctx.get() for a non-cacheable variable "<key>" cannot be called while
capturing a shared shell` (the key named for a string key), where it threw
  `ctx.get() cannot be called while capturing a shared shell`, and the
  capture's refusal warning names the same surface. Update any test that
  matches the old text.

Unchanged: loader bodies may read identity under a route `cache()`, a live
loader reads it freely, `ctx.dynamic()` still opts a render out, and
`invalidateClientCache()`/`keepClientCache()` still only refuse inside a
cached scope and record nothing.

### Breaking: PPR shell types lose fields nothing produced, and custom stores round-trip every entry field ([#988](https://github.com/rangojs/rango/pull/988))

These public types change. What they drop, the built-in paths never produced.

- `PprReplayBypassReason` (`@rangojs/router/testing`) no longer has
  `stale-build-entry`. A partial navigation never reported it: a build-time
  shell never carries the doc segment record partial replay consumes, and a
  prerendered URL's partial is served from its prerender artifact first
  (`prerender-store`). Remove the member from any exhaustive `switch` or
  list over the reasons; `parsePprReplayStatus()` returns `null` for it.
- `ShellCaptureDebugEvent` (`debugShellCapture`) no longer has
  `bakeWaitMs`, and the console line no longer prints `bake=`. The capture
  waits for pushed handle promises and `ssr: false` loader containers in its
  record-first step, so the field measured about 0 ms. Read
  `recordSettleMs` (`record=`) instead: it covers the same wait.
- `ShellCacheEntry` (`@rangojs/router/cache`) makes `buildVersion` and
  `snapshot` required, and the `holes`/`runs` bits of a snapshot's loader
  records are required too. The capture always set `buildVersion` and the
  bits, and now stores `snapshot: []` when it recorded nothing. A custom
  `SegmentCacheStore` with its own `getShell`/`putShell` must return every
  field `putShell` received, `buildVersion` and `snapshot` included (the
  snapshot can be an empty array). An entry read back without them is no
  longer read through a fallback: `CFCacheStore` and `VercelCacheStore`
  treat a stored shell without `buildVersion` as malformed (a reported miss,
  and the entry is evicted). A loader record without its bits (one stored
  before they existed) still reads as carrying holes and runs its loader
  body on a HIT.
- The record-family union on `ShellCacheEntry.snapshot` no longer has
  `"response"`: a capture never records the response family. Drop the
  member from any `switch` over `record.family` in a custom store.
- `ShellDocumentRead.entry` (the result of the `@internal`
  `readShellDocument`) is now `ShellEntryHead`, the entry without its
  `prelude` and `snapshot`, which the read delivers separately.

### Breaking: `state` on `router.push()`, `router.replace()`, and `<Link>` is typed, so a bare entry or an uncalled definition no longer compiles ([#997](https://github.com/rangojs/rango/pull/997))

`state` was typed `LocationStateEntry[] | unknown`, which TypeScript reduces
to `unknown`, so any value compiled. It is now `HistoryState`:
`readonly LocationStateEntry[] | PlainHistoryState`, where
`PlainHistoryState` is structured-clone-safe plain data (primitives, arrays,
`Map`/`Set`, `ArrayBuffer`, typed arrays, plain objects) that is not a
function, symbol, `Promise`, `WeakMap`, or `WeakSet`, and carries no
`__rsc_ls_*` fields. `<Link state>` takes the same type, or a click-time
getter for it. `HistoryState` and `PlainHistoryState` are exported from
`@rangojs/router/client`.

Three mistakes that compiled and then failed at runtime are now compile
errors:

```tsx
router.push(url, { state: GridState({ count: 3 }) }); // entry without the array
router.push(url, { state: [GridState] }); // definition, not called
router.push(url, { state: [GridState({ count: 3 }), { from: "list" }] }); // mixed
```

The first spread the entry's `__rsc_ls_key`/`__rsc_ls_value` fields onto
`history.state`, so `useLocationState(GridState)` read `undefined`; the second
threw `DataCloneError`; in the third only the first element picked the format,
so the rest were lost. In development all three also throw an error that names
the definition's key or the offending index, for JavaScript callers;
production builds drop the check.

Migration:

- Put typed entries in an array of entries only, and call the definition:
  `{ state: [GridState({ count: 3 })] }`.
- A state value typed `unknown` no longer compiles. Narrow it, or type it as
  `PlainHistoryState`.
- A function as `state` on `router.push()`/`router.replace()` no longer
  compiles. It reached `history.pushState` and threw `DataCloneError`; call it
  yourself (`{ state: getState() }`). A getter on `<Link state>` still works.
- `LinkState` is now `StateOrGetter<HistoryState>` (it was
  `LocationStateEntry[] | StateOrGetter<Record<string, unknown>>`), so it also
  accepts interface-typed objects, primitives, arrays, and readonly entry
  arrays.
- Plain state is checked at the top level only (array, `Map`, and `Set`
  elements included). A function, symbol, or React element inside a plain
  object, or a top-level React element or DOM node, still compiles and still
  throws `DataCloneError`. A typed `createLocationState<T>()` definition checks
  `T` all the way down.

### Breaking: location state in unit tests needs a key, and `renderRoute` pushes clear it like production ([#997](https://github.com/rangojs/rango/pull/997))

Two changes fail unit tests that passed on 0.18.0.

A `createLocationState()` definition without its plugin-injected key now
throws outside production, in tests as well as in development. Under
`NODE_ENV=test` the key read returned `undefined`, so `Def(value)`,
`useLocationState(Def)`, and `.read()`/`.write()` used
`history.state["undefined"]` with no error. The Vite plugin that injects keys
does not run in a unit-test project, so a test that renders a component
reading a definition it did not seed now fails, and a server-side test whose
code calls `Flash(value)` (`redirect(url, { state: [Flash(value)] })`,
`ctx.setLocationState(Flash(value))`) captures the missing-key error on
`thrown` instead of the redirect. The react-server test project runs with
`NODE_ENV=production`, so there an unkeyed value lands on
`locationState["undefined"]`. Production builds keep no check: the plugin
always sets the key there
([#993](https://github.com/rangojs/rango/issues/993)).

`renderRoute` (`@rangojs/router/testing/dom`) now writes the history entry of a
`useRouter().push()`/`replace()` or a `<Link>` click the way production does.
A push or `<Link>` without `state` starts an entry with no location state, so
`useLocationState()` reads `undefined` afterwards. Before, the harness left
`history.state` untouched and a seeded value survived the navigation.
`router.navigate()` from the test still leaves `history.state` alone.

Migration:

- Key each definition a test reads without a seed, once per test file:
  `withLocationStateKey(Flash, "Flash")` from `@rangojs/router/testing`
  (below). A definition passed to `renderRoute`'s `locationState` seed is keyed
  for you. Assert server-side `locationState` under the prefixed key:
  `{ __rsc_ls_Flash: value }`, or `{ [Flash.__rsc_ls_key]: value }`.
- A test that expects location state to survive a `push()` or `<Link>` click
  passes the state on that navigation:
  `router.push(url, { state: [Def(value)] })`.

### Added: `withLocationStateKey()` keys a location-state definition in a unit test ([#997](https://github.com/rangojs/rango/pull/997))

`withLocationStateKey(def, name?)` from `@rangojs/router/testing` assigns the
key the Vite plugin would inject: `withLocationStateKey(GridState,
"GridState")` sets `__rsc_ls_GridState`; without a name it keeps an existing
key or assigns a synthetic one that stays the same for that definition.
`renderRoute`'s `locationState` seed keys a definition the same way.

`renderRoute` (`@rangojs/router/testing/dom`) now applies the `state` of a
`useRouter().push()`/`replace()` or a `<Link state>` click, so a component
reading `useLocationState(Def)` sees the value it pushed with `[Def(value)]`.
Before, the harness dropped `state`.

### Fixes

- A deferred handle push from an `ssr: false` loader with its own `cache()`
  now reaches a PPR shell HIT. When the loader's `cache()` entry missed at
  capture, the shell recorded only its settled pushes and asked for the
  loader to run on a HIT; when that entry then hit, the shell's restore had
  already claimed the loader, so the entry's replay was skipped and the
  deferred push was missing from the HIT's hydration payload while the
  prelude showed it. The replay now runs: its settled values give way to the
  shell's, and its deferred ones are added
  ([#998](https://github.com/rangojs/rango/pull/998)).
- A PPR shell HIT or partial navigation replay no longer adds its
  per-request overlay store to the handler's registry of explicit
  `cache({ store })` stores. Each one added an entry, so every
  `updateTag()`/`revalidateTag()` called the app store's `invalidateTags()`
  once more per HIT served, and past the registry's cap of 64 the oldest
  entries, a `cache({ store })` store among them, were pushed out and an
  invalidation stopped reaching them until they were resolved again
  ([#998](https://github.com/rangojs/rango/pull/998)).
- A document the document cache stores no longer hands the first visitor's
  theme to `useTheme()` for everyone else. The stored document carried
  `initialTheme` from the theme cookie of the visitor who rendered it, so a
  visitor with no stored theme kept that visitor's `useTheme().theme` for the
  life of the page; the `<html>` class was right, since the theme script reads
  the cookie. A page whose response opts in to the document cache before
  `next()` (an `s-maxage` `Cache-Control` from the handler, or from
  middleware before `await next()`) now carries the no-cookie default
  (`defaultTheme`), as a `ppr` shell capture does, and a visitor with a stored
  theme gets it after hydration. Any other render, a 404 included, keeps the
  visitor's theme. A `Cache-Control` set after `await next()` or in
  `onResponse` arrives after the page is rendered: such a response is stored
  only when it was rendered with the default theme, so set `Cache-Control` in
  the handler or before `next()`
  ([#987](https://github.com/rangojs/rango/pull/987)).
- A PPR capture whose in-place retry ran out of its route `cache()` record
  now ends as a terminal no-shell: the key backs off and the route warns once.
  Before, a cold first attempt followed by an `expired` retry left the key
  without backoff, so every later request started a capture again
  ([#988](https://github.com/rangojs/rango/pull/988)).
- A PPR capture that waited in the isolate's capture queue is no longer
  treated as stranded while it runs inside its 25 s hard cap. The stampede
  guard counted the cap from scheduling, so a capture read as abandoned once
  its queue wait plus its run time passed 25 s, while it was still inside
  its own cap, and the next request for the same URL scheduled a duplicate
  capture beside it. The guard's age now counts from the task's start, so
  the queue wait and the SSR module load are not held against it, and from
  the cap's start once the capped run begins
  ([#988](https://github.com/rangojs/rango/pull/988)).
- A navigation-only PPR capture no longer makes a document MISS skip its own
  capture. A corrupt-snapshot heal stores a navigation-only entry under the
  document key, which document serving reads as a MISS; counting it as a
  stored shell made a document MISS that read the store just before skip its
  capture (`skip-stored`), for one extra MISS
  ([#988](https://github.com/rangojs/rango/pull/988)).
- A `ppr` client navigation served from stored segments (a shell replay,
  `x-rango-ppr-replay: HIT`, or the route's own `cache()`,
  `BYPASS; reason=explicit-cache-hit`) no longer re-sends a segment with
  `transition({ when })` that the navigation does not re-send on the live path
  (`BYPASS; reason=no-entry`): a segment whose `revalidate()` returns false, or
  a layout the default keeps, including the `transition(config, () => [...])`
  wrapper. The stored copy replaced the segment the client held, so a list the
  client had built up ("Load more" appending a page, then navigating to
  `?page=N`) showed only the captured page, while the live path kept it. Such a
  segment is now omitted from the response, whatever the predicate returns,
  and the client keeps its copy. The predicate still gates the transition of
  every segment the response sends. A kept layout's `when` result, which the
  replay used to deliver with the re-sent layout, no longer applies, the same
  as on the live path: the client holds by the `transition` its copy carries
  ([#989](https://github.com/rangojs/rango/issues/989)) (#986,
  [#990](https://github.com/rangojs/rango/pull/990)).
- The compile error for a `createLocationState<T>()` value that cannot be
  structured-cloned names the failing field and the reason. It reported one
  message for the whole type, so an `unknown` field three levels down took a
  hand-written type probe to find. The `LocationStateUnsafe` brand now carries
  the path, one per failing field:
  ``LocationStateUnsafe<"`unknown` cannot be verified as serializable; give it a concrete type", "items[].info.values">``
  (`.` for fields, `[string]`/`[number]` for index signatures, `[]` for array
  and `Set` elements, `[0]` for tuple elements, `<key>`/`<value>` for `Map`,
  `<root>` for the value itself). An object's own unsafe fields are reported
  before anything nested deeper, so a DOM node or class instance stops at its
  methods, and the walk stops 8 levels deep. Which types are accepted is
  unchanged
  ([#993](https://github.com/rangojs/rango/issues/993))
  ([#997](https://github.com/rangojs/rango/pull/997)).

- Work that started before `updateTag()`/`revalidateTag()` of one of its
  tags, in another request, no longer stores its value when it finishes
  (#977). Every built-in store stamps an entry when it is written
  (`CFCacheStore`'s `taggedAt`, `VercelCacheStore`'s `ta`) or checks
  nothing (`MemorySegmentCacheStore`), so a `"use cache"` call that read its
  data before another request's `updateTag("stock")` and finished after it
  was served as newer than the invalidation until it expired; 0.18.0 closed
  this only for the invalidating request. Now each writer checks, before its
  store write, whether one of the entry's tags was invalidated after its
  execution started, and skips the write if so: `"use cache"` misses and
  stale refreshes, a loader's own `cache()` misses and refreshes, route
  `cache()` records and response-route entries, and the document cache. The
  check reads this isolate's invalidations from every request, and the
  store's markers for another isolate's: KV markers on `CFCacheStore`, `tm`
  markers on `VercelCacheStore`. A loader's own `cache()` checks from the
  earliest run its value came from, so a value a parent layout's handler
  started computing before the invalidation is not stored either. A skipped
  write costs the next read a miss, never a stale read; the execution still
  returns what it read. A `"use cache"` call also no longer joins an
  in-flight execution that started before another request's, or another
  isolate's, invalidation of its tags. The document cache checks from the
  start of the request, since a middleware ahead of it can read what the
  document bakes. Writes of one request that check at the same time share
  a marker read in flight. A marker the check cannot read (an error, a KV
  timeout) counts as an invalidation there, so the write is skipped.
  Not covered: another isolate's invalidation within the execution's first
  millisecond; a KV-less `CFCacheStore` (another isolate's invalidation
  leaves no marker to read; ttl+swr bounds it); a KV marker another colo
  wrote that this colo's KV read does not return yet; with `tagCacheTtl`,
  this colo's cached marker, up to `tagCacheTtl` behind another colo; and
  an invalidation that lands between the marker read and the store write.
  An entry whose tag is invalidated more often than its execution takes
  never fills, since each write started before the latest invalidation;
  nested tags (above) make that likelier. Two routers in one isolate that
  share a tag name skip each other's writes started before an invalidation
  (a miss). A custom store takes part through `isTagsInvalidatedSince()`;
  without it, only this isolate's invalidations are checked
  ([#996](https://github.com/rangojs/rango/pull/996)).

## 0.18.0 (2026-09-30)

### Breaking: a nested `cache()` keys its records within the enclosing `cache()`'s `key()` partition ([#983](https://github.com/rangojs/rango/pull/983))

A `cache()` nested in a keyed `cache()` ignored the outer `key()`: the
innermost boundary alone decided the record key (#970). An inner `cache()`
without `key` stored under the default key, and an inner `key()` dropped the
outer one, so a visitor in one partition received what a visitor in another
partition had cached under the inner boundary. With PPR, the shell partition
follows the record key, so the shell was shared the same way.

A `key()` now partitions every record under its `cache()`. The record key is
a list of parts, outermost first, each URI-encoded and joined by `|`:

- An inner `cache()` without `key`: the enclosing `key()` results, then its
  own default key (its store's `keyGenerator` result when the store has one,
  else the default key). Its routes keep their own records, as before, and
  gain the partition.
- An inner `cache()` with its own `key`: the enclosing `key()` results, then
  its own (`tier%3Agold|v%3Aa`). Two partitions never share an inner record,
  and the inner key still splits within a partition.
- Deeper nesting composes the same way.
- Unchanged: a single keyed `cache()` keeps its raw `key()` result, a
  `cache()` with no `key` anywhere above it keeps its default key, and
  `cache(false)` caches nothing.
- A response route's entry is keyed the same way. A `ppr` route's shell and
  its client navigation replay are partitioned by the `key()` results (the
  shell key already carries the URL). Each `key()` still runs once per
  request.

```tsx
cache({ ttl: 300, key: (ctx) => `tier:${tierOf(ctx)}` }, () => [
  layout(TierLayout, () => [
    cache({ ttl: 60 }, () => [
      path("/pricing", PricingPage),
      path("/faq", FaqPage),
    ]),
  ]),
]);
// Before: the /pricing record was keyed "doc:<host>/pricing" for every tier;
// a silver visitor could HIT the record a gold visitor's request wrote.
// After: it is keyed "tier%3Agold|doc%3A<host>%2Fpricing" (or silver's);
// each tier renders its own, and /faq keeps its own record.
```

The breaking parts:

- Records under a nested `cache()` in a keyed one move to new keys, so they
  miss once after deploy.
- A prerendered `ppr` route under a `cache()` without `key`, nested in a
  keyed one, was unpartitioned and served its build-time shell. It is now
  partitioned by the outer `key()`, so it stops serving the build shell:
  each partition captures its own at runtime, and the once-per-route
  build-shell warning fires.

Migration: to share an inner cache across partitions on purpose, move it
outside the keyed `cache()`; to keep serving a route's build shell, move the
route out from under the keyed `cache()`. In tests, `shellCacheKey(url, searchParams,
partition)` takes the nested `key()` results as an array, outermost first,
and composes them the way the router does. Composed keys never collide with
each other, but a single `key()` result is stored as returned: don't return
raw request input from `key()` (prefix, normalize or encode it), or a value
containing `|` can name another partition's record
([#975](https://github.com/rangojs/rango/issues/975)).

### Breaking: reading the visitor's theme on a `ppr` or `cache()` route refuses the capture or throws, like `cookies()` ([#979](https://github.com/rangojs/rango/pull/979))

`ctx.theme` in a handler, `ctx.theme` in middleware and
`getRequestContext().theme` are the visitor's theme cookie, but they were
plain reads. A `ppr` shell, a route `cache()` entry or a `"use cache"` entry
stored the first visitor's theme and served it to every later visitor until
the entry expired (#971). The shell also stored the capturing visitor's theme
as its `initialTheme`, so on a HIT a visitor with no stored theme kept that
visitor's `useTheme().theme` for the life of the page.

The reads are now guarded like `cookies()`, with the same exemptions:

- On a `ppr` route, a handler that reads the theme has its shell capture
  refused (warned once per URL). Every request stays an
  `x-rango-shell: MISS` rendered with that visitor's theme.
- Inside a `cache()` boundary or a `"use cache"` function the read throws. A
  `cache()` route that reads it answers 500 where it used to answer 200.
- The shell's `initialTheme` is the no-cookie default (`defaultTheme`),
  whoever captured it. A visitor with a stored theme gets it pre-paint from
  the theme script and in `useTheme()` after hydration.
- The theme getters are read-only and non-enumerable. `{ ...ctx }` and
  `Object.assign({}, ctx)` no longer carry `theme`, and `ctx.theme = x` throws
  (it is typed `readonly`). Read `ctx.theme` directly.
- A fetchable loader's ctx is a spread of the request context, so an untyped
  JS fetchable loader no longer sees `ctx.theme` at runtime (`LoaderContext`
  never typed it). Read `getRequestContext().theme` or the cookie instead.
- `ctx.theme` is read when it is accessed, so after `ctx.setTheme()` in the
  same request it returns the new theme, as the middleware ctx already did.

Read the theme where it is per request: `useTheme()` in a client component,
or a live loader (no `ssr: false`).

```tsx
// Before: the first visitor's theme was stored in the shell and served to all.
path("/settings", (ctx) => <SettingsPage theme={ctx.theme} />, { ppr: true });

// After: the page reads the theme on the client.
path("/settings", () => <SettingsPage />, { ppr: true });
```

```tsx
// settings-page.tsx
"use client";
import { useTheme } from "@rangojs/router/theme";

export function SettingsPage() {
  const { theme } = useTheme();
  return <p>{`theme: ${theme}`}</p>;
}
```

A server-side read moves into a live loader, read under `loading()`:
`createLoader(async () => cookies().get("theme")?.value ?? "system")` (the
cookie name is `storageKey`).

### Breaking: a loader's own `cache()` fails the fill and stores nothing when its body reads `cookies()`/`headers()` without a `key()` ([#982](https://github.com/rangojs/rango/pull/982))

A loader bound with its own `cache()` (`loader(Loader, () => [cache({...})])`)
stores its value under loader, host, path and params. Nothing in that key
names the user, and an enclosing route `cache()` key does not partition it.
A body that read `cookies()` stored the first visitor's session in the entry
and served it to every later visitor for the TTL, with nothing thrown or
logged (#972).

On a miss, the loader now fails, and nothing is stored, when its execution
read `cookies()`, `headers()` or a non-cacheable variable
(`createVar({ cache: false })`, or a value written with
`ctx.set(..., { cache: false })`), unless the binding declares identity: a
`key()` on the loader's `cache()`, or a `keyGenerator` on its store. The check
tests only that one of them is there, so it must itself include the value. The
loader fails the same way whoever ran the body: the binding, or a reader that
started the loader first (a parent layout's handler calling `ctx.use()`). It
also fails when the body reads another loader with `ctx.use()` that read them,
including a keyed cached loader served from its own cache: that entry keeps
the read its miss made. A stale entry's background refresh fails the same way
(reported to `onError`; the stale entry keeps serving). A read that settles
after the value, in a promise inside it or in a handle push that settles
within the 5 s handle-encode timeout, can't fail what was already served: that
user gets their own value, nothing is stored, and `onError` gets the error. A
push still pending after the timeout drops the entry's handles; the value is
stored without them. A cookie write alone (`cookies().set()`) is not a read. A theme read
(`getRequestContext().theme`, or a handler or middleware `ctx.theme` read
inside a loader body) counts like a `cookies()` read. A loader without
its own `cache()` is unchanged, under a route `cache()` too.

```ts
const SessionLoader = createLoader(async () => ({
  session: cookies().get("session")?.value,
}));

// Before: user B received user A's { session: "a" } until the TTL ran out.
// After: the miss fails —
//   cookies() cannot be called inside loader "…#SessionLoader", whose own
//   cache() has no key(). …
loader(SessionLoader, () => [cache({ ttl: 60 })]);
```

Migration: add a `key()` that includes what the body reads, or drop the
loader's `cache()` if the value must stay per request.

```ts
loader(SessionLoader, () => [
  cache({
    ttl: 60,
    key: () => `session:${cookies().get("session")?.value ?? "anon"}`,
  }),
]);
```

Entries stored before the upgrade are not checked: a HIT skips the body. In a
store that versions its keys per deploy (`CFCacheStore`'s build version) they
are gone after the deploy. In one that doesn't (`VercelCacheStore` without
`options.version`, a pinned `version`, a shared external store), a leaked entry
keeps serving through its TTL and SWR window, because a failed refresh keeps
the stale entry. The same store also keeps keyed entries written before the
upgrade without the identity mark, so an unkeyed cached loader that reads one
on a HIT or stale hit fills without error, until that keyed entry is rewritten
(its refresh stores the mark), and serves that value through its own TTL and
SWR window. On such a store, when an unkeyed cached loader reads a keyed one,
bump the store's `version` or `updateTag()` the affected tags after the
upgrade.

### Breaking: a route `cache()` entry is tagged by what its content recorded, so `updateTag()` evicts shells and documents built from it ([#965](https://github.com/rangojs/rango/pull/965))

On a `ppr` route with its own `cache()`, the shell capture replays the route's
`cache()` entry instead of rendering again, so no covered handler or server
component runs. The entry carried only its `cache({ tags })`, so the shell
was stored without the tags those components recorded with `cacheTag()` or a
`"use cache"` read. `updateTag()` of such a tag then left the page on
`x-rango-shell: HIT` until the shell's ttl+swr, even after the awaited call
resolved (#957). A document-cache entry stored while the `cache()` entry was a
HIT lost the same tags.

A route `cache()` entry now stores the tags its content recorded when it was
written: render-callable `cacheTag()` calls and `"use cache"` reads, in the
handlers, server components and handle values it covers, `loading()` subtrees
included (a HIT replays their output too). A loader's tags reach the entry only when a
handler consumes its value with `ctx.use()`, whoever started the loader; a
loader nobody reads on the server (a `useLoader()` under `loading()`) runs
per request and stays off. The entry records its tags again on every HIT, so
the shell or document built from the HIT carries them.

The breaking part is that those tags also invalidate the `cache()` entry.
Before, only `cache({ tags })` did, and after `updateTag()` the entry kept
replaying the output rendered before the mutation until it expired.

```tsx
function CampaignLayout() {
  cacheTag("campaign"); // render-callable: no "use cache" around it
  return <Banner />;
}
layout(CampaignLayout, () => [
  cache({ ttl: 600 }, () => [path("/sale", SalePage, { ppr: true })]),
]);

await updateTag("campaign");
// Before: the /sale shell captured from the cache() entry stayed a HIT, and
// the entry kept the old banner, until ttl+swr.
// After: shell and entry are dropped; the next request renders fresh.
```

Migration: none is needed for correctness. Suppose a tag inside a cached
subtree is meant for the document only, and it changes often enough that
re-rendering the entry costs too much. On a route without `ppr`, move the
`cacheTag()` to a layout above the `cache()`: that layout re-runs on every
HIT and stays out of the entry.

`CFCacheStore.set()` now resolves once its Cache API write lands. Before, it
resolved as soon as the write was scheduled. The PPR capture waits for the
page render's `cache()` write before reading it, so it replays the entry
instead of rendering the page a second time. In the production run of
`tests/cloudflare-basic` `ppr-tag-eviction` (10 repeats, 60 captures), captures
that re-rendered went from 30 to 0.

### Breaking: a PPR shell HIT never runs a route handler; everything a handler produces is baked into the shell ([#969](https://github.com/rangojs/rango/pull/969))

A `ppr` route's shell HIT used to re-run the route's handlers in several
cases: a handler that awaited a loader (`ctx.use(Loader)`), a handle push with
a promise nested in its value, a `transition({ when })` predicate the
pre-handler gate had not evaluated, a route `cache()`
whose own tier missed or used `key()`, a store `keyGenerator`, a build-time
shell, and a capture whose segment record did not settle in time. The re-run
cost the handlers' work on every HIT, and its output replaced the captured
output in the page payload, so the payload could disagree with the HTML the
shell had frozen. A handler promise passed to a component under `<Suspense>`,
or an async server component, was a hole only when it lost the capture's
timing race, so whether it streamed per request or froze depended on how fast
it was.

The capture now waits for everything a handler produces, within
`ppr.captureTimeout`, stores it as the shell's segment record, and renders the
shell from that record. Every HIT replays the record; only middleware and
loaders run (not a promise-free `ssr: false` loader, below). A value you want
fresh per request belongs in a live loader.

```tsx
layout(async (ctx) => {
  const reviews = fetchReviews(ctx.params.id); // not awaited
  return (
    <Suspense fallback={<Spinner />}>
      <Reviews data={reviews} />
    </Suspense>
  );
});
// Before: when fetchReviews was slower than the capture's quiet window, the
// shell froze the spinner and every HIT fetched and streamed the reviews.
// After: the capture waits for fetchReviews; the reviews are in the shell and
// every HIT serves them until the shell expires or its tags are invalidated.
```

Migration: everything a handler produces is shell material, as it is under
`cache()`: a promise it passes to a component under `<Suspense>`, an async
server component, a nested promise in a handle it pushes, and a loader it
awaits are all awaited at capture (bounded by `ppr.captureTimeout`) and served
frozen for the shell's lifetime. A HIT never runs a handler. To keep a value
fresh per request, load it in a loader without `ssr: false` and read it with
`useLoader` under `loading()` or an inline `<Suspense>`; inside an
`ssr: false` loader, return that part as a nested promise. Request-scoped
reads the capture now waits for refuse it: `cookies()`, `headers()`, a
`{ cache: false }` variable, and `ctx.dynamic()` inside a handler promise, an
async component, a handle push, or a loader a handler awaits. A normal
`ctx.get()` value is not guarded: shell material is shared per host, URL and
request partition, so a variable your middleware sets per visitor (a tenant,
a locale, a user) and a handler reads is captured once and served to every
visitor of that URL in that partition. Declare such a variable with
`createVar({ cache: false })` to make the capture refuse instead, or
partition the route by it (below). `cache(false)`, or a `condition()` that returns false, on a
`ppr` route now renders the request like a cache miss (no shell, no
`x-rango-shell` header, no capture); before, the document still served shell
HITs and only the handlers the HIT re-ran saw the opt-out.

Shells are partitioned by the same request keys that partition the route's
`cache()` record: the route's `cache({ key })`, or the store's
`keyGenerator`. Each partition captures, serves and replays its own shell;
a visitor is never served another partition's. A route with neither keeps
one shell per host, path and filtered search.

```tsx
cache(
  { ttl: 300, key: (ctx) => `tier:${ctx.request.headers.get("x-tier")}` },
  () => [path("/pricing", PricingPage, { ppr: true })],
);
// Before: one /pricing shell; a HIT replayed whichever tier captured it.
// After: /pricing has a shell per tier; gold and silver each capture their own.
```

A route's `key()` runs once per request: the shell read, the record lookup
(document or client navigation) and the capture share its result, so a
`key()` that reads `cookies()` works on a `ppr` route (the capture used to
run it again and its guard refused the capture). A store `keyGenerator` runs
once per default key it is given; one that returns the default key unchanged
partitions nothing. A `key()` or `keyGenerator` that throws serves no shell
for that request, like the record path renders uncached. A build-time shell
is never served for a partitioned route: the build captured one partition.

Keep partition values to a small, known set (normalize a header or cookie to
the tiers or locales you serve before returning it): every distinct value
captures and stores a shell of its own. Query strings multiply shells the same
way, since the shell key includes the sorted search: a product page reached as
`?color=red&size=m` and `?color=blue&size=m` has two shells, and an appended
tracking param mints another. `createRouter({ cache: { searchParams } })`
drops params from the key, shell included (for example
`{ exclude: TRACKING_SEARCH_PARAMS }`); exclude only a param the shell does
not render from.

A unit test pins both through `serveShellRequest`
(`@rangojs/router/testing/flight`): count a handler's runs across a MISS and
the HITs after it (they stay put while a loader under `loading()` runs on
every HIT), and serve each partition with its own request headers; the
result's `key` is the key production resolved, partition included.

Also changed:

- `@rangojs/router/testing`: `shellCacheKey(url, searchParams, partition)`
  takes the request partition (what the route's `key()` or the store's
  `keyGenerator` returns) for a partitioned route, and appends it
  URI-encoded, as the serve path does.
- `@rangojs/router/testing/flight`: `serveShellRequest`'s `key`, and so
  `readEntry()`, is the shell key the serve path resolved for the document,
  request partition included.
- `@rangojs/router/cache`: the `ShellCacheEntry` fields `handlerLiveHoles`
  and `transitionWhen` are removed. No HIT runs a handler, so no entry marks
  itself as needing one; a custom store that set or read them can drop them.
- `@rangojs/router/testing`: the `PprReplayBypassReason` values
  `"handler-live-holes"` and `"transition-when"` are removed; a partial
  navigation no longer reports them.
- A HIT whose segment record cannot be read has already sent the shell and
  cannot render the rest without running handlers. It ends the response with
  a script that reloads the page once with a `_rsc_shell=miss` query marker;
  a request carrying the marker renders like a cache miss (no shell, no
  capture), so the reload cannot repeat. The router drops the marker from the
  request before anything reads it, so middleware, handlers, loaders, cache
  keys and `useSearchParams` see the URL the visitor asked for, and the
  browser drops it from the address bar before the page hydrates. When the entry is broken (a record
  that fails to decode, a snapshot that lacks it or does not parse) the HIT
  also replaces the entry and schedules a recapture; when a `CFCacheStore`
  snapshot read was only slow (over max(`kvReadTimeoutMs`, 1 s) on the
  document read) the entry stays. Before, the HIT re-ran the handlers.
- A shell never outlives the route `cache()` entry it was captured from: it
  stays fresh no longer than that entry does and is served no longer than
  that entry can be (its ttl, and its ttl + swr, are capped to what the entry
  has left, in whole seconds). An entry already in its `swr` window gives a
  shell that is stale from the start, served while it recaptures; each
  isolate recaptures a stale shell at most once per second. A capture that
  outlives the entry it read retries once with a fresh render. No shell is
  stored when that retry's entry runs out too, when the capture budget
  leaves no time to retry, or when the capture wrote the entry itself and it
  ran out before the store; the URL then backs off, and a warning with the
  entry's `ttl` and `swr` is logged once per route. Before, a
  document request could replay the capture's handler output for the whole
  shell ttl after the route's `cache()` entry had expired or refreshed, while
  a client navigation of the same URL read the newer entry. In dev, an
  explicit `ppr.ttl`/`ppr.swr` that the entry reduces warns once per route and
  states what the shell is stored with. A custom store's `putShell` receives
  a capped window in whole seconds; its ttl is 0 for a shell that is stale
  from the start.
- `CFCacheStore` with KV writes every PPR shell to KV. A shell whose lifetime
  is under KV's 60-second `expirationTtl` minimum is written with that
  minimum, and its reads still expire it at its own deadline. Before, such a
  shell (a `ppr` ttl + swr under 60 s, or one capped by a short route
  `cache()`) stayed in the Cache API of the colo that captured it.
- A request whose route is partitioned (`cache({ key })` or a store
  `keyGenerator`) does not serve the route's build-time shell; when the route
  has one, a once-per-route warning says so. A `keyGenerator` that returns the
  default key unchanged partitions nothing and keeps it.
- A capture that runs out of `ppr.captureTimeout` is not retried in place: its
  handlers may still be running. The no-shell warning names the cause.
- `ppr.maxSnapshotBytes` bounds only the loader data the snapshot pins; the
  segment record is always kept. A capture whose whole entry, measured as the
  store writes it (prelude, snapshot, and a head carrying the postponed state
  and tags), exceeds the store's value limit is refused with a warning:
  25 MiB by default (Cloudflare KV), three quarters of `maxItemBytes` on
  `VercelCacheStore`.
- A capture that produced no segment record is refused instead of stored.
- `ppr.captureTimeout` also bounds the capture's match, at runtime and at
  build time: handlers, and the loaders they await, that have not returned by
  the deadline store no shell (the warning names them). Before, the deadline
  started after the match.
- A shell's tags are its segment record's (what the handlers, the server
  components they render and the loaders they consume recorded, #965), its
  bake-lane loaders' and `ppr.tags`, so a capture that renders the page and
  one that replays the route's `cache()` record store the same set. A tag
  recorded on the request outside what the shell renders no longer tags it.
- `debugShellCapture` events carry `recordSettleMs` (`record=`) and
  `entryBytes` (`entry=`); `snapshotBytes` counts the loader pins only.
- `ShellCaptureDebugEvent["outcome"]` gains `"expired"`: an attempt whose
  route `cache()` entry ran out before it could store the shell (retried
  once in place), and `"skip-stored"`: a document MISS skipped its capture
  because another request's capture stored the shell while the MISS
  rendered. Before, that MISS captured the page again, and the new store
  dropped the isolate's memo of the shell stored a moment earlier, so the
  next HIT read the store instead. A `switch` over the outcome that checks
  exhaustiveness needs cases for both.

Measured with `vite preview` against the previous commit: test-app
`/shell-cache` captured in 288 ms instead of 1,182 ms and reached its first HIT
in 2.3 s instead of 3.6 s (its segment record used to miss the capture's 1 s
write window, so the entry stored none and every HIT re-ran the handlers);
`/shell-cache/baked-only` reached its first HIT in 0.5 s instead of 2.5 s. On
`tests/cloudflare-basic` the stored `/ppr-large` entry is the same 1,647,731
bytes and its HIT's first byte on the #941 edge-latency harness is unchanged
(8.3-8.5 ms untagged, 9.4-9.6 ms tagged).

### Breaking: on a `ppr` route, a loader a handler awaits cannot read `cookies()` or `headers()` ([#969](https://github.com/rangojs/rango/pull/969))

A small, intended limit that follows from the change above. Handler output is
baked by design, and a loader a handler awaits (`await ctx.use(Loader)`) is
part of it: it runs at capture, and every HIT serves the captured value. It
used to be exempt from the capture guard because the handler re-ran on every
HIT; with no handler on a HIT, an identity read there would show the capturing
user to every visitor, so the capture now refuses it. Awaiting a loader from a
handler is not the common path (components read loaders with `useLoader`),
and `cache()` is unchanged: on a route without `ppr`, such a loader may still
read `cookies()` and `headers()`.

Symptom: the route answers `x-rango-shell: MISS` on every request, and the
server logs, once per key:

```
[rango] Shell capture for "<key>" was refused: the loader "<loader id>" called cookies() during capture; request-scoped data must not bake into the shared shell. Read it in a loader without ssr: false and consume it with useLoader under loading() or an inline <Suspense> (a live hole). …
```

Fix: register the loader on the route with `loading()` (the live lane, run on
every request) and read it with `useLoader` in a client component instead of
awaiting it in the handler:

```tsx
path("/account", AccountPage, { name: "account", ppr: true }, () => [
  loader(UserLoader), // reads cookies(); live, fresh on every HIT
  loading(<AccountSkeleton />),
]);
```

When the value has a small, known set of values (a tier, a locale),
partitioning the route with `cache({ key })` also works: `key()` may read
`cookies()` or `headers()` and selects which shell a visitor gets. The loader
itself still must not call them; hand it the value through a variable your
middleware sets.

### Breaking: a promise-free `ssr: false` loader does not run on a PPR shell HIT ([#969](https://github.com/rangojs/rango/pull/969))

A HIT is rendered from the shell, so live values are meaningless there, the
same reason no handler runs. A bake-lane (`ssr: false`) loader whose return
held no promises used to run on every HIT anyway, in the background, and its
result was discarded. Now it does not run: the container pinned at capture is
served.

A client navigation that replays the shell (`x-rango-ppr-replay: HIT`) now
matches the document HIT. Before, it ran every loader and served its fresh
values. Now a promise-free `ssr: false` loader is served from its pin without
running, and one whose return holds promises runs with its baked parts pinned
over the fresh result, including an `ssr: false` loader on an entry that also
has `loading()`.

```tsx
path("/product/:id", ProductPage, { name: "product", ppr: true }, () => [
  loader(ProductLoader, { ssr: false }), // returns { name, description }
]);
// Before: ProductLoader's body ran on every HIT; its result was discarded.
// After: it runs at capture only; every HIT serves the captured container.
```

Side effects in such a loader's body (logging, counters, writes) now happen
once per capture instead of once per request; move per-request work into
middleware or a live loader. Its own `cache()` is read at capture only, so a
recapture reads through it. A loader whose return holds promises is unchanged:
it runs on every HIT, because only its body can create the live promises, and
its baked parts are overlaid on the fresh result.

The settled handle pushes of the loaders a bake-lane loader awaits with
`ctx.use()`, and those a loader's own `cache()` entry replays at capture, are
now recorded with the shell too, so they still appear, once, on a HIT that
runs neither. A push the capture cannot record (a deferred push, or one
holding a promise) keeps those loaders running on each HIT, in the
background, as before.

### Breaking: a loader's own `cache()` entry is tagged by what its body recorded, so `updateTag()` drops it ([#968](https://github.com/rangojs/rango/pull/968))

A loader bound with its own `cache()` (`loader(Loader, () => [cache({...})])`)
stored only its `cache({ tags })`. On a HIT its body does not run, so the tags
the body recorded were lost for that request: `cacheTag()` calls, and the tags
of `"use cache"` reads inside it. `updateTag()` of such a tag left the loader
serving its old value until ttl+swr. A route `cache()` record, PPR shell or
document written over the HIT lacked the tag too, so the fix above (#965)
could not evict them either.

The entry now stores the tags its body recorded when it was written: its
`cacheTag()` calls, its `"use cache"` reads, render-time tags of server
components in its value or handle pushes, and the tags the loaders it reads
with `ctx.use()` record, including a loader the route or a layout also binds,
or the handler read first. A loader it reads that has its own `cache()` also
brings its `cache({ tags })` and, on a HIT, its stored tags. Every HIT records
them again, so a record, shell or document built over the HIT carries them, and
so does a loader that reads this one. A stale HIT's background refresh stores
the refreshed body's tags, not the stale entry's, and runs the loaders it reads
again rather than reusing the page's stale copies.

The breaking part is that those tags now invalidate the loader's entry.
Before, only `cache({ tags })` did.

```tsx
export const ProductLoader = createLoader(async (ctx) => {
  cacheTag(`product-${ctx.params.id}`);
  return db.product(ctx.params.id);
});
loader(ProductLoader, () => [cache({ ttl: 600 })]);

await updateTag("product-42");
// Before: /product/42 kept the old product until the entry's ttl.
// After: the entry is dropped; the next request runs the loader.
```

Migration: none is needed for correctness. If a tag the body records is meant
for the page only, and dropping the loader's entry with it costs too much, call
`cacheTag()` in the handler that reads the loader instead of in the loader
body. An entry written before this release carries only its `cache({ tags })`
until it expires or is rewritten. One rare case keeps a loader's
`cache({ tags })` off a reader's entry: a cached loader reads another loader
before that loader's own `cache()` binding starts (a cached layout loader
reading a route's cached loader) and writes its entry first. It still stores
the tags that loader's body records; add `cacheTag()` for the config tags in
that loader's body if the reader must drop with them.

### Added: `runLoader()` runs a loader through its own `cache()` ([#968](https://github.com/rangojs/rango/pull/968))

`runLoader()` and `runLoaderResult()` take a `cache` option: the options a
route binds the loader with (`loader(Loader, () => [cache({...})])`). The call
goes through the production loader-cache read-through against `cache.store` or
`cacheStore`, so a HIT returns the stored value without running the body, and
`updateTag()` of a tag the body recorded drops the entry. Use it in the
react-server project (real Flight); the write is a background task the call
does not await.

```ts
const load = () =>
  runLoader(ProductLoader, {
    params: { id: "42" },
    cacheStore,
    cache: { ttl: 600 },
  });
await load(); // MISS: the body runs
await load(); // HIT, once the write landed: the body does not run
await runInRequestContext(() => updateTag("product-42"), { cacheStore });
await load(); // MISS again
```

### Breaking: a PPR hole reads the current `"use cache"` entry, not the shell's captured copy ([#958](https://github.com/rangojs/rango/pull/958))

When a `ppr` route's shell and one of its live holes (a loader under
`loading()` or an inline `<Suspense>`) read the same `"use cache"` entry,
a shell HIT used to hand the hole the copy frozen in the shell's capture
snapshot, so the hole matched the shell until the shell expired. The hole now
reads the entry from the cache store. It is still cached under its own
profile (ttl, swr, tags) and does not re-execute on every request; once the
entry expires or is invalidated and refreshes, the hole shows the refreshed
value while the shell keeps the value it was captured with. Nothing changes
for an entry a loader also read during the capture (an `ssr: false` loader,
or a loader a handler awaits): the hole keeps the captured value for it too.

```tsx
async function getStock(sku: string) {
  "use cache: short"; // ttl 60
  return fetchStock(sku);
}
// The layout (shell) and the loader under loading() (hole) both read it.
// Before: after the entry refreshed, the hole still showed the captured stock.
// After: the hole shows the refreshed stock; the shell keeps the captured one.
```

Migration: if the hole must show the shell's value, pass it down from the
shell (a prop, or a handle the hole reads) instead of reading the entry again
in the live loader.

### A PPR shell entry stores only what a HIT reads ([#958](https://github.com/rangojs/rango/pull/958))

A shell entry's capture snapshot held every cache read the capture made. When
every HIT replays the handlers' output from the captured segment record, the
`"use cache"` items the handlers read to produce it are never read again; the
capture no longer stores them. A navigation-only entry (captured for partial
navigations) stores only its segment records. On `tests/cloudflare-basic`
`/ppr-large` the stored entry went from 3,272,863 to 1,647,811 bytes (snapshot
2,643,864 to 1,018,799), which a HIT reads and parses after its first byte. In
dev the same snapshot was 16,960,162 bytes, over the 8 MiB `maxSnapshotBytes`
cap, so it was not stored at all; it now is (1,374,662 bytes). Under
`debugPerformance` the `shell tail` line and `ppr-tail` row show what was
dropped next to what was kept (`records=segment:1 pruned=item:5`).

### Added: a tag-marker memo for PPR shell reads, and a fresh-reads cookie after `updateTag()`/`revalidateTag()` ([#960](https://github.com/rangojs/rango/pull/960))

A tagged PPR shell HIT waited for its tag-invalidation markers before its
first byte: on `CFCacheStore` a KV read that started once the entry's head
named the tags, on `VercelCacheStore` a runtime-cache read after the entry
read. Both stores now remember which tags each shell carried (and take a
route's `ppr.tags` as known up front), start those marker reads alongside the
entry read, and keep marker values per isolate, stale-while-revalidate: a
value younger than `memo.markerFreshMs` (default 1000 on `CFCacheStore`, 300
on `VercelCacheStore`) is used as is, one younger than `memo.markerMaxStaleMs`
(default 10000 and 2000) is used while a background read refreshes it, and an
older one waits for the store read. `{ markerFreshMs: 0 }` turns the value
memo off. With the #941 edge latencies injected, a tagged shell's first byte
on `CFCacheStore` is 0.1 ms instead of 10.5 ms on a shell memo hit and 8.3 ms
instead of 17.5 ms on a store read; on `VercelCacheStore`, with a 6 ms
runtime-cache read modeled, 0.1 ms instead of 7.0 ms and 10.8 ms instead of
18.5 ms. Only PPR shell reads use the value memo: `cache()`, `"use cache"`
and response entries, and the shell write gate, keep reading their markers.

A mutation still gets correct reads. The request that runs `updateTag()` or
`revalidateTag()` reads its own writes, the isolate that runs it writes the
new marker into its memo, and its response sets the fresh-reads cookie:
`<state cookie prefix>-fresh` (`rango-state-fresh` by default, one per prefix,
so every router on the host that shares the prefix honors it), `HttpOnly`,
`SameSite=Lax`, `Path=/`, `Secure` on https, with a `Max-Age` of the longest
time the stores' memos can be stale plus 1 s (11 s for `CFCacheStore` with
KV, 3 s for `VercelCacheStore` and for `CFCacheStore` without KV). The same
user's requests that carry it skip both memos on every isolate. That closes,
for the mutating user, the two cases the shell memo left open:
`CFCacheStore` without KV in purge mode, and `VercelCacheStore` in another
region. Other users can get a shell whose memoized marker predates an
invalidation for up to `markerMaxStaleMs`, on top of the platform's own
consistency (KV propagates across locations in up to about 60 s); set
`{ shellMs: 0, markerFreshMs: 0 }` where every user's next request must see an invalidation.
A store with both memos off (for example `MemorySegmentCacheStore` alone)
sets no cookie. The cookie is lost when `updateTag()`/`revalidateTag()` runs
after the response headers were sent (from a streaming loader or render; dev
warns). Any client can send the cookie; it only makes that client's own
requests read the store, the cost of memos off.

A response whose request called `updateTag()` or `revalidateTag()` now
carries that `Set-Cookie` when an invalidated store keeps memos, which keeps
it out of the document cache, a response route's `cache()`, and CDNs that
do not cache responses with cookies (Cloudflare's among them). Under `debugPerformance`
the `ppr:shell-marker` row adds `memo=fresh|stale|read|bypass`,
`hint=<hinted>/<tags>`, `lead=` (how long the hinted marker reads ran before
the entry named its tags), and `fresh-reads` when the cookie was present.

### Added: a per-isolate PPR shell memo in `CFCacheStore` and `VercelCacheStore` ([#959](https://github.com/rangojs/rango/pull/959))

A warm isolate serving the same PPR shell repeatedly re-read and re-parsed the
stored entry on every HIT. Both stores now keep the last fresh read of each
shell for `memo.shellMs` (default 2000; `{ shellMs: 0 }` turns it off) under a
`memo.shellMaxBytes` cap (default 16 MiB, least recently used evicted), and
serve the next HITs from memory. On a storefront-sized shell a `CFCacheStore`
memo hit's first byte is 0.2 ms instead of 8.3 ms (untagged) and 10.2 ms
instead of 17.3 ms (tagged) with Cloudflare's measured I/O latencies injected;
a `VercelCacheStore` memo hit is 0.1 ms instead of 10.8 ms and 6.9 ms instead
of 17.9 ms with a 6 ms runtime-cache read modeled. Under `debugPerformance`
both stores report the read as `ppr:shell-read (hit memo)` with a
`ppr:shell-memo` row (hit or miss, and the memo's size), and a
`VercelCacheStore` HIT now reports its store read and tag-marker read too.
`VercelCacheReadOutcome`, the outcome the `VercelCacheStore` `debug` option
receives, gains `"memo-hit"`.

The tag-marker check still runs on every HIT, and the isolate that runs
`updateTag()`/`revalidateTag()` drops its own memoized copies, so neither that
request nor a later one on the same isolate gets the invalidated shell. With
KV bound, a `CFCacheStore` memo in any isolate rejects it once that isolate's
marker read sees the invalidation (see the tag-marker memo above). What
another isolate can still serve for up to one window: the previous
capture of a key another isolate just recaptured; for `CFCacheStore` without
KV in purge mode, a purged shell (the purge reaches the stored entry, not
other isolates' memos), the mutating user's next request included when it
lands on another isolate; for `VercelCacheStore`, a shell invalidated from
another region (the tag markers are a regional `cache.set`; without the memo,
`expireTag` removed the entry everywhere within about 300 ms) or by a platform
`expireTag` issued outside rango. The fresh-reads cookie (above) sends the
mutating user's next requests past the memo; an app where every user's next
request must see the invalidation sets `{ shellMs: 0, markerFreshMs: 0 }` (with
KV, `CFCacheStore`'s marker memo serves other users an invalidated shell for
up to `markerMaxStaleMs` even with the shell memo off).
`VercelCacheStore` keeps one memo per `cache` handle: create the
`getCache()` handle once per process, as the updated examples do, or the
memo never hits.

### Added: a PPR shell HIT broken into `debugPerformance` rows ([#955](https://github.com/rangojs/rango/pull/955))

Under `debugPerformance`, a PPR shell HIT reported one `ppr:shell-read` row.
With `CFCacheStore`, that read is now broken into `ppr:shell-match`,
`ppr:shell-head` and `ppr:shell-prelude` (with byte counts),
`ppr:shell-marker` (the tag-marker read and how long the commit waited on it),
and, for a KV hit after a Cache API miss, a `ppr:shell-l1-miss` row first.
Every store then shows `ppr:shell-open` (the integrity check and decode) and
`ppr:shell-commit` (chunk count and prelude bytes), both labelled `cpu`. The
work after the commit (snapshot read and parse, seed, tail) prints as one
`[RSC Perf] … shell tail:` line with snapshot bytes, records per family, and
CPU durations, and rides the next request's `Server-Timing` as `ppr-tail`, now
in production too when the HIT collected metrics. In production, nothing is
collected when `debugPerformance` is off.

### Added: `serveShellRequest()`, a real PPR shell capture and HIT in unit tests ([#966](https://github.com/rangojs/rango/pull/966))

No `@rangojs/router/testing` primitive ran a `ppr` route's shell capture or
served a shell HIT, so what a HIT shows, when a shell recaptures, and what
`updateTag()` evicts could only be tested in e2e (#956).
`serveShellRequest(router, url, options?)` from
`@rangojs/router/testing/flight` serves one GET through the router's
production request handler, with its `nonce`, `version`, `cache` config and
middleware, and settles the request's background tasks before it resolves. The
first request for a `ppr` route is a MISS whose capture has stored the shell;
the next one with the same store is a HIT from it. `partial` serves a client
navigation and reports its `x-rango-ppr-replay` decision:

```tsx
const cacheStore = new MemorySegmentCacheStore();
const miss = await serveShellRequest(router, "/product/1", { cacheStore });
// miss.shellStatus === "MISS"; await miss.readEntry() is the stored shell
const hit = await serveShellRequest(router, "/product/1", { cacheStore });
// hit.shellStatus === "HIT"
// hit.prelude: the shell as captured; hit.flight: this request's tail
```

Only the HTML step is stubbed, because `react-dom/server` does not load under
the react-server condition: the prelude is the Flight text the capture
rendered, and a HIT body is that prelude followed by the tail's Flight. Real
prelude HTML, its `<body>` sanity gate, SSR render errors, the capture
deadline's partial prelude, and fizz resume of the holes stay e2e.

`resetShellTestState()`, from the same entry, clears the PPR state a worker
keeps across requests and a test file keeps across tests: the capture's
backoff and stampede guard, and `CFCacheStore`'s isolate memos. Call it in
`beforeEach`.

### Fixes

- The request that calls `revalidateTag()` reads its own writes. A server
  action that called `revalidateTag("x")` and then rendered got the
  pre-invalidation value of `"use cache"` and `cache()` entries tagged `x`:
  on `CFCacheStore` with KV until the KV marker write landed, and for the
  rest of the request once a read had memoized the absent marker; on
  `VercelCacheStore` until `expireTag` landed; on `MemorySegmentCacheStore`
  when the read started in the same tick, as a `"use cache"` call right after
  `revalidateTag()` does. `revalidateTag()` now calls each store's
  `invalidateTags()` before it returns, and each built-in store marks the
  tags as invalidated for the rest of that request before its first await;
  only the durable write (KV marker, tag purge, `expireTag`) stays in the
  background. Other requests see the invalidation when that write lands, as
  before. The mark only turns that request's hits into misses: if the
  durable write fails, the request pays extra misses, not a stale read. This
  also changes the failed-write case of `await updateTag()` on `CFCacheStore`
  and `VercelCacheStore`: the call still rejects, and the rest of the request
  now misses on the tags instead of reading the entries.
  `VercelCacheStore` stamps tagged entries with their write time, so an entry
  the request writes after its invalidation still hits (one written in the
  same millisecond misses); entries written before this release count as
  older. A custom `SegmentCacheStore` gets the same behavior by recording the
  invalidation in request-scoped state before the first `await` of its
  `invalidateTags()`. More same-request cases are fixed, for both verbs. A
  `"use cache"` call made earlier in the request, whose store write was
  still pending, was reused by the same call after the invalidation
  (`await getStock("beer"); revalidateTag("stock"); await getStock("beer")`
  returned `"beer #1"` twice), and with `await updateTag()` its write landed
  after the invalidation and was read back. A stale entry's background
  refresh that started before the call wrote its pre-invalidation value
  after it, for the rest of the request and for later requests. Now an
  execution or refresh that started before one of its own tags was
  invalidated is neither joined nor written, and concurrent calls after the
  invalidation share one fresh execution. An execution with other tags, or
  one that starts after the call in the same millisecond, still fills the
  store. The mask also reaches contexts derived from the request (a PPR HIT
  tail after an invalidation in middleware). On a `CFCacheStore` in purge
  mode without KV, an L1 entry without the store's entry Cache-Tags (written
  before they existed) was served after the request's own invalidation; it
  now misses. Not covered, as before this release
  ([#977](https://github.com/rangojs/rango/issues/977)): a `"use cache"`
  execution in another request, or a loader's own `cache()` in any request,
  that started before the invalidation can still write its value after it,
  on every built-in store, and later reads can get that value
  ([#981](https://github.com/rangojs/rango/pull/981)).
- In dev, a PPR route whose `ssr: false` loader returns JSX now captures its
  shell and HITs. Before, Flight logged
  `Attempted to render <…> without development properties`, the capture
  failed with `TypeError: Cannot read properties of undefined (reading 'stack')`,
  and every request stayed `x-rango-shell: MISS`. The same applies to JSX in a
  handle value pushed during a capture. A promise in the props of a host
  element, `<Suspense>` or a client component (`<p>{fetchStock()}</p>`) is a
  live hole and the rest of that JSX stays baked on every HIT. A server
  component with a promise in its props
  (`reviews: <Reviews data={fetchReviews()} />`) is a live hole as a whole: on
  a HIT it renders from the fresh loader run. Before, in production too, the
  shell stored that server component's output rendered with a placeholder in
  place of the promise, and every HIT served it
  ([#967](https://github.com/rangojs/rango/pull/967)).
- A PPR shell capture no longer stalls when an `ssr: false` loader value
  reaches the same promise-holding object twice
  (`{ summary: shared, card: { shared } }`). The snapshot encode waited
  forever on the capture's never-settling stand-in for that promise, so the
  shell was never stored
  ([#967](https://github.com/rangojs/rango/pull/967)).
- A loader body that reads a loader bound with its own `cache()`
  (`await ctx.use(ProductLoader)`) gets the binding's value, as a handler read
  does. On a loader-cache HIT the read used to run the bound loader's body
  again, so the reader saw a different value from the one the page rendered,
  and the body ran twice in one request
  ([#968](https://github.com/rangojs/rango/pull/968)).
- A `CFCacheStore` PPR shell read whose memoized shell went stale keeps the
  route's `ppr.tags` in its tag-marker prefetch. When the isolate's tag-name
  hints had evicted the key, the store read started those marker reads only
  after it parsed the entry's head ([#963](https://github.com/rangojs/rango/pull/963)).
- A PPR shell HIT whose capture snapshot is already in memory
  (`MemorySegmentCacheStore`, build-time shells, the new shell memo) no longer
  starts the resumed tail's work before the prelude is written: the tail waits
  one macrotask after the commit when the snapshot had already arrived (one
  still arriving on I/O yields on its own). With the shell memo on local
  workerd, a storefront-sized HIT's first byte over a trivial response went
  from 5.9 ms to 1.3 ms ([#959](https://github.com/rangojs/rango/pull/959)).
- A PPR shell capture no longer renders the page's server components twice.
  It rendered them once for the stored segment record and again for the page
  payload the shell's HTML was frozen from, so uncached nondeterministic
  server output (an async server component reading a counter or the clock)
  could differ between the shell's HTML and the payload every HIT replays,
  and hydration repaired the mismatch on every HIT. The capture now renders
  the shell from the stored record.
- A PPR shell HIT whose captured segment record fails to decode now schedules
  a recapture. The HIT reports `cache-corrupt` and degrades as described under
  "a PPR shell HIT never runs a route handler" above; before, nothing replaced
  the entry, so every HIT re-rendered the handlers until the shell expired
  ([#958](https://github.com/rangojs/rango/pull/958)).
- A PPR shell capture no longer gives up while a client component in the
  shell is still loading its module. The capture aborted a fixed number of
  task turns after the page payload arrived, and a client component outside
  any Suspense boundary could still be loading then, so the attempt stored
  nothing and retried 400 ms later: about 400 ms more per `Prerender` + `ppr`
  URL that loaded a client module first (with `DEBUG=rango:prerender`,
  `vite build` logs `shell capture attempt 1/2 for <url> produced no shell`). On
  `tests/cloudflare-basic`, `/ppr-shell/prerendered/alpha` went from 495-501 ms
  to 112-119 ms, `/ppr-shell/passthrough/baked` from 447-452 ms to 38-39 ms, and
  the shell phase from 1329-1366 ms to 552-584 ms. A runtime capture in a cold
  isolate had the same race. Once its payload settles, the capture now waits,
  within `ppr.captureTimeout`, for the client module loads in flight in the
  isolate, including loads another render requested; live loaders
  and promises passed down from the server still postpone as holes
  ([#954](https://github.com/rangojs/rango/pull/954)).
- A `vite build` that rewrote a router's `named-routes.gen.ts` (the first
  build after adding, renaming or removing a route, or any build that found
  the file out of date) could skip every build-time PPR shell. The build-time
  server that runs route discovery and the shell phase watched the project,
  so the rewrite could reload its modules (when the router file's importers
  end at an entry nothing imports, as in a Cloudflare `worker.rsc.tsx`) and
  drop the route trie discovery had installed; the shell phase then matched
  each `Prerender` + `ppr` URL in declaration order. A wildcard such as
  `path("/*")` declared before the route won, every candidate logged
  `SHELL SKIP <url> - no router matched "<route>" (matched: <wildcard route>, ...)`,
  and the routes fell back to capturing the shell on the first request after
  deploy. The next build, with the file up to date, captured them. That
  server no longer watches files
  ([#951](https://github.com/rangojs/rango/pull/951)).
- A PPR shell HIT decodes its stored prelude once instead of twice, with the
  runtime's native `Uint8Array.fromBase64` where it exists (workerd: 0.05 ms
  instead of 0.75 ms per decode of a 614 KB prelude), and enqueues it in 32 KB
  chunks instead of one write. A streaming compressor handed one write
  compresses all of it before its first output byte; with 32 KB chunks, Node's
  zlib and workerd's `CompressionStream` emit their first bytes after one
  chunk (measured locally; Cloudflare's edge compressor was not measured).
  Partial navigation replay no longer decodes the document prelude it never
  serves. The no-shell warning names an async server component rendered
  without awaiting its data as a cause, and in dev it prints the component
  stacks still pending when the capture froze the shell
  ([#952](https://github.com/rangojs/rango/pull/952)).
- `CFCacheStore` stores a PPR shell prelude-first: a head, the raw prelude
  (no base64), then the capture snapshot, in both the Cache API and KV. A
  shell HIT reads the head and the prelude, runs the tag-marker read alongside
  the prelude read, and sends its first byte while the snapshot is still being
  read; only the resumed tail waits for it. On a storefront-sized shell (614 KB
  prelude, 2.5 MB snapshot) the first byte moved from 13.2 ms to 3.6 ms over a
  trivial response on local workerd, and from 21.0 ms to 8.3 ms (29.8 ms to
  17.5 ms when tagged) with Cloudflare's measured I/O latencies injected. The
  public `getShell`/`putShell` contract is unchanged. Shells move to a new key
  namespace; existing entries are already misses after a deploy (buildVersion)
  and age out. One failure mode changes: a truncated, corrupt, or slow
  snapshot used to make the read a MISS; on the document read (slow meaning
  over max(`kvReadTimeoutMs`, 1 s)) it is now a HIT whose resumed tail cannot
  replay the segment record, so the page reloads once into a cache-miss
  render (see "a PPR shell HIT never runs a route handler" above), and a
  truncated or corrupt entry is also evicted, replaced and recaptured.
  `getShell` (partial navigations, the testing helpers) keeps
  `kvReadTimeoutMs` and misses
  ([#953](https://github.com/rangojs/rango/pull/953)).

## 0.17.0 (2026-09-28)

### The default document restores scroll on back/forward ([#948](https://github.com/rangojs/rango/pull/948))

An app that passes no `document` to `createRouter` now gets
`<Html.ScrollRestoration />` from the router's default document, next to the
`Html.Meta` and `Html.Scripts` it already rendered. Back and forward return to
the scroll position each page was left at, saved per history entry in
`sessionStorage`, and the router sets `history.scrollRestoration = "manual"`.
New navigations still scroll to the top or the hash target.

To keep the browser's own back/forward scrolling, or to pass `getKey`, provide
your own `document`. With the default document, a second
`<Html.ScrollRestoration />` in a layout only logs
`[Scroll] Already initialized`.

### Back/forward scroll is left to the browser when it owns restoration ([#923](https://github.com/rangojs/rango/pull/923))

With a custom `document` that doesn't render `<Html.ScrollRestoration>`, the
browser restores back/forward scroll itself, but the router also called
`scrollTo(0, 0)` after every `popstate`. When the browser restored first, the
router's call won and back landed at the top of the page (reported in mobile
Safari). The router no longer scrolls on back/forward for an entry whose
`history.scrollRestoration` is `"auto"`. That also covers entries created
before `<Html.ScrollRestoration>` mounted. A bfcache restore no longer switches
`scrollRestoration` to `"manual"` in apps that never mounted
`<Html.ScrollRestoration>`, so the browser keeps restoring there too.

### Breaking: the document components move under `Html` ([#937](https://github.com/rangojs/rango/pull/937))

`MetaTags`, `Scripts` and `ScrollRestoration` are replaced by one namespace
exported from `@rangojs/router/client`: `Html.Meta`, `Html.Scripts` and
`Html.ScrollRestoration`, with the same props. The old component exports are
removed, with no aliases.

```tsx
// before
import { MetaTags, Scripts, ScrollRestoration } from "@rangojs/router/client";
<head><MetaTags /><Scripts /></head>
<body><Scripts position="body" />{children}<ScrollRestoration /></body>

// after
import { Html } from "@rangojs/router/client";
<head><Html.Meta /><Html.Scripts /></head>
<body><Html.Scripts position="body" />{children}<Html.ScrollRestoration /></body>
```

A server root layout can render `<Html.Meta />` as well as a client document,
and an app that never renders `<Html.ScrollRestoration />` does not bundle it.
The script renderer's dev warnings are now prefixed `[Html.Scripts]`.
`useScrollRestoration`, `ScrollRestorationProps`, the `Meta`, `Script` and
`Breadcrumbs` handles, and `ThemeScript` are unchanged.

### Back/forward keeps an entry's location state and scroll position ([#943](https://github.com/rangojs/rango/pull/943))

Going back to an entry the router's history cache no longer holds (it keeps 20
entries; also after a deploy or a cross-tab cache clear) refetches the page.
That refetch used to replace the entry's `history.state`, so
`useLocationState()` returned `undefined` for an entry that had state, and with
`<Html.ScrollRestoration>` the entry's saved scroll position was lost. It also saved
the page being left under the returning entry's key. The entry's history state
is now kept as the browser restored it, with any server-set state merged in.

With `<Html.ScrollRestoration>`, back and forward now also save the scroll position
of the page being left, so forward to a page you scrolled and then left with
back returns to where you were instead of the top.

### Breaking: `intercept()` `use()` rejects items an intercept never applies ([#872](https://github.com/rangojs/rango/pull/872), [#879](https://github.com/rangojs/rango/pull/879))

An intercept's `use()`, and the `.use` of a handler mounted with
`intercept()`, now throw at definition time for `revalidate()`,
`errorBoundary()`, `notFoundBoundary()`, `cache()`, `parallel()`,
`intercept()`, `include()`, and a `layout()` with `use()` items of its own. A
rejected helper that is called but not returned throws too. The error names
the intercept and says where the item goes. `middleware()`, `loader()` (which
keeps its own `revalidate()` and `cache()`), `loading()`, `transition()`, route
items, and a `layout()` used as modal chrome stay valid.

In 0.16.0 these items were dropped or misplaced without an error:

- `revalidate()`, `errorBoundary()` and `notFoundBoundary()` were stored on
  the intercept and never read, from the explicit `use()` and from the
  handler's `.use` alike.
- A nested `layout()`'s own `use()` items were dropped.
- `parallel()` and `intercept()` in an explicit `use()` registered on the
  enclosing layout.

`InterceptUseItem` no longer includes `revalidate()`, `errorBoundary()` or
`notFoundBoundary()`, so a typed explicit `use()` fails to compile with them.
A handler's `.use` is typed for every mount site, so there the check is
runtime only: a handler mounted with both `path()` and `intercept()` whose
`.use` returns `errorBoundary()` still works on the `path()` mount, but route
registration (`router.routes()`) now throws at startup.

Migration: put boundaries on the layout or path that declares the intercept
(its boundaries handle the intercept's handler and loader errors, see #878
below), `revalidate()` on the intercept's loader, and `cache()` on the target
route. For a handler shared between `path()` and `intercept()`, move the
boundaries out of its `.use` into the `path()` call's own `use()`.

```tsx
// before: throws at definition time
intercept("@modal", "product", <ProductModal />, () => [
  loader(ProductLoader),
  errorBoundary(<ModalError />),
]),
// after
layout(<ShopLayout />, () => [
  errorBoundary(<ShopError />),
  intercept("@modal", "product", <ProductModal />, () => [
    loader(ProductLoader),
  ]),
]),
```

### Breaking: `ctx.reverse` in middleware and response routes is typed global-only ([#873](https://github.com/rangojs/rango/pull/873))

`MiddlewareContext["reverse"]` and `ResponseHandlerContext["reverse"]` are now
the new exported `GlobalReverseFunction`. Both are built from the route map
alone at runtime, with no `include()` scope and no param auto-fill, so a
dot-local `ctx.reverse(".name")` always threw `Unknown route` on the request;
it is now a compile error. Response routes also lose a permissive fallback:
when no route in the generated map had a `search` schema, 0.16.0 typed their
reverse as `(name: string, ...)`, so an unknown name, a name held in a
`string`, or a call missing required params compiled. With a generated map
these are now checked against it, as middleware reverse already was. Without
a generated map, any name except a dot-prefixed literal is accepted. Runtime
behavior is unchanged. Pass the fully qualified name and every param.

### Breaking: a component that throws while a route is prerendered fails the build ([#917](https://github.com/rangojs/rango/pull/917))

A `Prerender()` route or `Static()` handler could return normally while its
tree held a component that threw during the build-time render, such as an
async server component whose fetch failed. Flight encoded that component as an
error row, the build logged `OK`, and the route served its error boundary
until the next build. The error now takes the same path as a handler throw:

- `prerender.onError: "fail"` (the default) fails the build and names the URL
  and the error.
- `"warn"` logs `WARN` and skips the URL.
- A `Skip` thrown by the component skips the URL.
- The router's `onError` receives it with phase `"prerender"` or `"static"`.

Intercept variants and handle values are checked the same way. In dev, the
`/__rsc_prerender` endpoint falls through to a live render for such a route
instead of serving a payload that holds the error row.

Migration: a build that passed with such a route now fails. Fix the component,
`throw new Skip()` for URLs that cannot render at build time, or set
`rango({ prerender: { onError: "warn" } })` to skip them.

### Breaking: a `middleware()` wrapper with no routes inside rejects `layout()` ([#922](https://github.com/rangojs/rango/pull/922))

`middleware(fn, () => [layout(...)])` with no route inside the callback now
throws when `router.routes()` runs, in a path's children and in a layout's
children alike. In 0.16.0 the nested `layout()` never rendered, while the
middleware ran for every route of the enclosing path or layout: a wrapper with
no routes scopes nothing. The error points to the flat form, which renders the
layout and runs the middleware for the same routes. A wrapper with routes
inside may still hold a `layout()`, and a routeless wrapper without one
(`middleware(fn, () => [loader(L)])`) is unchanged.

```tsx
// before: AccountNav never rendered; now throws at definition time
path("/account", AccountPage, { name: "account" }, () => [
  middleware(requireAuth, () => [layout(<AccountNav />)]),
]),
// after
path("/account", AccountPage, { name: "account" }, () => [
  middleware(requireAuth),
  layout(<AccountNav />),
]),
```

### Breaking: a `"use cache"` function that reads a `{ cache: false }` variable throws ([#935](https://github.com/rangojs/rango/pull/935))

`ctx.get()` of a `createVar({ cache: false })` variable, or of a value written
with `ctx.set(key, value, { cache: false })`, now throws inside a `"use cache"`
function, as it already did inside a `cache()` boundary. It throws whether the
read goes through `getRequestContext().get()`, a handler ctx or a response-route
ctx passed in. In 0.16.0 the read returned the value, the result was stored
under a key that did not include it, and later callers were served the first
caller's value until the entry expired. Ordinary variables stay readable. A
loader body the cached function consumes with `await ctx.use(Loader)` stays
exempt, as under `cache()`; a `"use cache"` function called from a loader does
not.

Migration: read the value before calling the cached function and pass it in as
an argument, so it becomes part of the cache key.

```ts
const Tenant = createVar<string>({ cache: false });

// before: the first tenant's nav was served to every tenant; now throws
async function getNav() {
  "use cache";
  return loadNav(getRequestContext().get(Tenant));
}
// after
async function getNav(tenant: string) {
  "use cache";
  return loadNav(tenant);
}
const nav = await getNav(ctx.get(Tenant)!);
```

### Breaking: `"use cache"` runs a call uncached when an argument cannot be serialized ([#934](https://github.com/rangojs/rango/pull/934))

A `"use cache"` function that took a `Request` served the first caller's
result to every later caller. The key encoder writes the same placeholder,
`"$T"`, for any value it cannot serialize, so
`getPage(new Request("https://a.example/"), "/")` and
`getPage(new Request("https://b.example/"), "/")` shared one entry. Functions,
class instances and symbols, top-level or nested, collided the same way. Now:

- A `Request` (such as `ctx.request`) keys by its URL: host, pathname and the
  user-facing search params, normalized as for `ctx`. Headers and cookies are
  not in the key.
- The request's `env` is left out of the key.
- React elements (`header`/`children` slots) and client or server references
  stay out of the key and the call stays cached, as before.
- Any other argument that cannot be serialized runs the call uncached and
  warns once per function in dev.

A call that passed a binding such as `env.DB`, a callback or a class instance
was cached in 0.16.0 and now runs every time. Pass `env`, or the serializable
values the function needs:

```ts
// before: keyed by id alone, whichever db was passed; now runs uncached
async function getProduct(db: D1Database, id: string) {
  "use cache";
  return db.prepare("SELECT * FROM products WHERE id = ?").bind(id).first();
}
// after
async function getProduct(env: Env, id: string) {
  "use cache";
  return env.DB.prepare("SELECT * FROM products WHERE id = ?").bind(id).first();
}
```

### Breaking: a loader or middleware `ctx` passed to `"use cache"` is keyed and guarded like a handler `ctx` ([#946](https://github.com/rangojs/rango/pull/946))

A fetchable loader called with a request body shared one `"use cache"` entry
across every body. Its ctx is marked request-scoped, so a `"use cache"`
function taking it was keyed by route, params and search, never the body: in
0.16.0 two users' `load({ method: "POST", body })` calls with different bodies
got the first caller's result. A ctx carrying a `body` or form data now runs
the call uncached and warns in dev.

The loader ctx (`getProduct(ctx)` inside a loader) and the middleware ctx were
not marked request-scoped. In 0.16.0 a `"use cache"` call taking one was keyed
by the ctx's plain fields as the Flight encoder serialized them: the full URL
including internal `_rsc*` parameters (so a document load and a client
navigation of the same page used separate entries), pathname, params and the
env's plain values, but not the route name. Its `ctx.use(Handle)` pushes were
not recorded, so they were missing on every hit, and nothing guarded
`{ cache: false }` reads or middleware writes. They now behave like a handler
ctx:

- The ctx is left out of the key and its route fields are folded in: host,
  route name, pathname, params and search (a loader ctx also carries the
  response type). A loader ctx keys exactly like the handler ctx of the same
  request. A middleware ctx has a route name only once the route is matched.
- A loader ctx's `ctx.use(Handle)` pushes are captured on a miss and replayed
  on a hit into the loader's segment, once per request, as for a handler ctx.
- `ctx.get()` of a `{ cache: false }` variable through either ctx throws
  inside the function. A loader body the function consumes with
  `await ctx.use(Loader)` stays exempt.
- A middleware ctx's `set()`, `header()` and `ctx.headers` writes throw inside
  the function; their effect would be lost on a hit.

Request headers and cookies are not in the key, as with a handler ctx: a
function that reads them through `ctx.request` gets one entry per route. Read
those values outside and pass them in.

```ts
async function getProduct(ctx: { params: { id: string } }) {
  "use cache";
  ctx.use(Breadcrumbs)({ label: "Product" });
  return db.product(ctx.params.id);
}
export const ProductLoader = createLoader(async (ctx) => getProduct(ctx));
// before (0.16.0): keyed by the raw URL, so a navigation missed the entry the
// document load wrote, and the crumb was missing on every hit
// after: one entry per route, id and query; the crumb is replayed on a hit
```

### Added: `router.debugManifest()` on the public `Rango` type ([#874](https://github.com/rangojs/rango/pull/874))

`debugManifest()` was typed only on the internal router interface, so calling
it needed a cast. It is now on `Rango`, and its return type
`SerializedManifest` is exported from `@rangojs/router`. It also threw
`Duplicate route name` for any router that uses `include()`, because lazy
include placeholders carried the parent `urls()` handler and re-registered its
routes. Placeholders are now skipped, so routes mounted with `include()` are
absent from the result.

### Added: per-navigation loader seeds and held navigations in `renderRoute()` ([#893](https://github.com/rangojs/rango/pull/893))

`renderRoute().navigate()` from `@rangojs/router/testing/dom` committed
urgently and took no per-navigation data, so the 0.16.0 `useLoader().isLoading`
stale state could only be tested in e2e. `navigate(url, { loaders })` now takes
loader seeds for that navigation, merged over the render-time seeds, and a spec
with `transition` (`{}` mirrors a bare `transition()`) commits the navigation
through production's transition path. A reader held on screen then reports
`isLoading: true` on the old data while a pending Promise seed is unsettled,
and `false` with the new data in the commit that settles it:

```tsx
const { router } = await renderRoute(
  [{ path: "/products/:id", Component: ProductPrice, transition: {} }],
  { request: "/products/1", loaders: [[ProductLoader, { price: 10 }]] },
);
await router.navigate("/products/2", { loaders: [[ProductLoader, next]] });
// ProductPrice: isLoading true with price 10 until `next` settles
```

Without `transition`, the commit stays urgent and a pending read suspends to
its `<Suspense>` fallback. `useNavigation().state`, `useLinkStatus().pending`
and `useAction().state` stay `idle`, and production's same-structure hold
without `transition()` is not modeled.

### Fixes

- An intercept handler that throws or calls `notFound()` no longer fails the
  soft navigation with a 500 that bypasses every boundary. The modal slot
  renders the `errorBoundary()` / `notFoundBoundary()` of the layout or path
  that declares the intercept (or the nearest ancestor with one), with a
  500 / 404 status, as intercept loader errors already did. A thrown
  `Response` (`redirect()`) still short-circuits; an async handler under
  `loading()` still streams its rejection and is now reported to `onError`
  ([#878](https://github.com/rangojs/rango/pull/878)).
- A loader with its own `cache()` (`loader(Def, () => [cache()])`) skips its
  body on a hit, so the body's `ctx.use(Handle)` pushes (Meta title,
  breadcrumbs) were missing on every hit. The miss now records the pushes of
  the body and of loaders it awaits through `ctx.use`, and every hit, stale
  included, appends them to the owning segment. A stale revalidation's fresh
  pushes go only into the refreshed entry
  ([#877](https://github.com/rangojs/rango/pull/877)).
- A route under `cache()` recorded every handle push of its segments,
  including pushes from DSL `loader()` bodies. On a hit the record was
  replayed and the loader re-ran and pushed again, so a handle without
  key-based dedupe showed the value twice. DSL-loader pushes are now left out
  of the `cache()` record; handler pushes and pushes from a handler's
  `ctx.use(Loader)` are still recorded
  ([#880](https://github.com/rangojs/rango/pull/880)).
- A `"use cache"` hit replaced the calling segment's handle arrays, wiping the
  handler's earlier pushes and concurrent loader pushes, and the miss recorded
  every push made while the body ran. Each execution now records only its own
  pushes (nested cached functions roll up into the caller), and a hit appends
  them. A layout and a page calling the same cached function each keep their
  copy, and a stale hit's background refresh no longer leaks its pushes into
  the live response ([#882](https://github.com/rangojs/rango/pull/882)).
- The stale-route refresh and proactive caching swapped the request's handle
  store for a fresh one while they re-rendered in the background. The
  foreground was still producing the page (a stale hit re-runs its loaders;
  proactive caching starts while the body streams), so handle pushes made in
  that window went into the background render and were missing from the page.
  Both now render on a derived request context with its own store.
  `RequestContext._handleStore`, an `@internal` field typed through
  `getRequestContext()` from `@rangojs/router/rsc`, is now `readonly`
  ([#883](https://github.com/rangojs/rango/pull/883)).
- Intercept loaders honour the loader's own `cache()`:
  `intercept(..., () => [loader(Def, () => [cache()])])` re-ran the loader on
  every intercept navigation. A handler's `ctx.use(Loader)` stays a live read
  memoized per request; `cache()` belongs to the DSL `loader()` binding
  ([#884](https://github.com/rangojs/rango/pull/884)).
- Build-time PPR shell capture passed global and route middleware a
  `ctx.reverse` scoped to the previewed route (`include()` scope, param
  auto-fill), while live requests pass the global-only map reverse, so a
  `.name` call resolved at build and threw `Unknown route` live. Build capture
  now uses the same global-only reverse
  ([#876](https://github.com/rangojs/rango/pull/876)).
- PPR capture warnings (bake cost, no usable shell, identity refusal, rejected
  or redirecting loader) and the `cookies()`/`headers()` capture error still
  advised `loading()` or nested promises. They now state the lane rule: only
  `loader(Def, { ssr: false })` executes at capture, and every other loader is
  live and needs `loading()` or an inline `<Suspense>` above its reader
  ([#871](https://github.com/rangojs/rango/pull/871)).
- `import type { LoaderOptions } from "@rangojs/router"` failed for installed
  consumers: the root `types` condition resolves to the `react-server` entry,
  which did not export it ([#870](https://github.com/rangojs/rango/pull/870)).
- A layout above a `cache()` boundary was stored in the route's cache entry and
  replayed on every hit: it ran 0 times, its output was the miss render's, and
  a header it wrote was missing from every hit. The entry now holds only the
  boundary's subtree, and a hit renders the segments above the boundary on
  every request, document and partial alike, as the `cache()` docs describe.
  A `ppr` route keeps whole-chain coverage: its chain bakes into the shell
  ([#911](https://github.com/rangojs/rango/pull/911)).
- A `cache()` among a path's children, as in
  `path("/p", Page, { name: "p" }, () => [cache({ ttl: 60 }), layout(<Chrome />)])`,
  cached nothing, and a `layout()` declared after it never rendered. It now
  caches that path: the handler and the path's own layouts and parallels are
  stored and replayed, and everything above the path stays live. The same form
  caches a response route (`path.json(..., () => [cache({ ttl })])`), and
  `cache(false)` there opts the path out of an enclosing `cache()`. The path's
  handler now runs under the `cache()` guards, so a header write or a
  `cookies()` read in it throws
  ([#919](https://github.com/rangojs/rango/pull/919)).
- An async intercept handler that rejected while the intercept's async
  `layout()` or one of its loaders was still pending raised an
  `unhandledRejection`, which under Node's default
  `--unhandled-rejections=throw` can crash the process. The modal slot still
  renders the declaring layout's `errorBoundary()` with a 500, and the
  rejection is now handled ([#899](https://github.com/rangojs/rango/pull/899)).
- An intercept declared in a layout with no routes of its own ignored its
  ancestors' `errorBoundary()` and `notFoundBoundary()`: a handler throw or
  `notFound()` rendered the default "Internal Server Error" / "Not Found"
  fallback, and a loader error rendered no fallback. The boundary lookup now
  continues from the routeless layout to the layout that holds it and that
  layout's ancestors, which also gives the routeless layout's own loaders a
  boundary. A boundary on the routeless layout itself still wins, and the
  status stays 500 / 404 ([#903](https://github.com/rangojs/rango/pull/903)).
- A loader with its own `cache()` replays the handle pushes of the loaders it
  awaits through `ctx.use` (#877 above). When a sibling DSL loader or the
  handler also read that dependency, the dependency still ran live on a hit,
  so its push appeared twice (a crumb without `href`, or any handle that does
  not dedupe); on a stale hit the background refresh took the dependency's
  only run and the push could be missing. Each dependency's pushes now reach
  the page once per request: if the dependency runs live after the replay, its
  live value replaces the replayed one in place; if it ran first, the replay
  skips it. A replacement that lands after the document's handle snapshot
  reaches the client after hydration, like any late loader push. 0.16.0
  showed one push; this was a regression from #877
  ([#905](https://github.com/rangojs/rango/pull/905)).
- A `"use cache"` function records the handle pushes of loaders it reads
  through `ctx.use`. When the handler or a DSL loader also read that loader,
  a hit appended the recorded push and the loader ran live too, so the push
  showed twice (a crumb without `href`, or any handle that does not dedupe).
  On a stale hit the background refresh took the loader's only run, so the
  page kept the stale push. Each loader's pushes now reach the page once per
  request, as with a loader's own `cache()` (#905 above): a live run after
  the hit replaces the replayed value in place, a run before it makes the hit
  skip it, and a loader read only inside the function is replayed once. The
  function's own pushes replay as before. An entry written before this change
  does not record which loader pushed, so it replays in full, and still shows
  such a push twice, until it expires or its stale refresh rewrites it. This
  had happened since 0.16.0 ([#938](https://github.com/rangojs/rango/pull/938)).
- On a `ppr` route, a string, number or boolean handle value pushed during the
  shell capture by a loader that an `ssr: false` loader awaits through
  `ctx.use()`, or replayed from an `ssr: false` loader's own `cache()`, was
  recorded into the shell. A hit that replays the record ran that loader again,
  so `useHandle` returned the value twice and hydration did not match the
  prelude, which showed it once. These pushes are now left out of the record,
  as object values already were. An `ssr: false` loader's own settled pushes
  are still recorded (#875 above)
  ([#895](https://github.com/rangojs/rango/pull/895)).
- The stale-route refresh and proactive caching appended the re-render's
  `transition({ when })` predicates to the live request. When the refresh got
  there before the response's transition gate ran, the gate evaluated the
  predicate on the stale hit, where values set by the cached handler with
  `ctx.set()` are missing, so the stored transition could be dropped and the
  navigation streamed its `loading()` fallback instead of holding. With
  `debugPerformance`, a loader called from a handler during the refresh also
  showed up in the stale response's Server-Timing. Both background lanes now
  keep their own predicate list and record no metrics; a stale hit always
  replays its stored transition
  ([#892](https://github.com/rangojs/rango/pull/892)).
- The stale-route refresh and proactive caching wrote to the live request's
  response: `header()`, `setCookie()` / `deleteCookie()`, `setStatus()`
  (including the 500 or 404 an error or not-found boundary sets) and
  `onResponse()` callbacks. Depending on timing, a stale hit could go out with
  a header, a `Set-Cookie` or an `onResponse` transform from the refresh, or
  with status 500 when the refresh's handler threw. The background render now
  writes to a throwaway response that is never merged, so a stale hit matches
  a fresh hit. Writes inside the `cache()` boundary still throw in the
  refresh, as on a miss ([#901](https://github.com/rangojs/rango/pull/901)).
- A stale-route refresh whose handler threw or called `notFound()` wrote its
  error or not-found boundary render over the stale entry with a fresh `ttl`,
  so every hit served the error page until the entry expired or a later
  refresh succeeded. A background render that ends with a non-200 status is
  no longer written, as a miss never stores one: the stale entry keeps
  serving, and the next stale read after the store's revalidation marker
  lapses (30 s in `CFCacheStore` and `VercelCacheStore`) refreshes again.
  Proactive caching follows the same rule
  ([#904](https://github.com/rangojs/rango/pull/904)).
- A route under `cache()` whose handler resolved but whose tree held an async
  server component that threw during the cache write was stored with a Flight
  error row, and every hit rendered the error boundary until the entry
  expired, even after the upstream recovered. Flight reports such a throw
  through `onError` and completes, and the status stays 200, so the non-200
  gate did not see it. The entry is now not written, and the skipped write is
  reported to `onError` with phase `"cache"` and category `"cache-write"`. The
  next request renders fresh; on a stale-hit refresh the stale entry keeps
  serving ([#910](https://github.com/rangojs/rango/pull/910)).
- The same rule now covers a `"use cache"` result, a loader's own `cache()`
  value, and the handle values recorded with any of these or with a route
  `cache()`. A value holding an async component that threw or a promise that
  rejected was stored with an error row, so every hit rendered the error
  boundary or the replayed handle promise rejected (React error #441). The
  entry is now not written, and the failure is reported as `cache-write` on a
  miss or `stale-revalidation` on a stale refresh, which keeps the stale entry.
  A handle value that fails to encode refuses the whole entry, since a hit
  without its handle record would serve a page missing its title or
  breadcrumbs. A deterministic non-serializable value (a function or class
  instance) was stored and then failed to decode on every hit; it is now
  reported as `cache-write` on each miss and never stored
  ([#916](https://github.com/rangojs/rango/pull/916)).
- The document cache (`createDocumentCacheMiddleware`, `s-maxage`) and the PPR
  shell capture stored a render in which a component threw after the response
  started streaming, such as an async server component whose fetch failed, or
  a client component that threw during SSR inside `<Suspense>`. Flight and
  Fizz report such an error through `onError` and finish with an error row or
  an errored Suspense boundary, the status stays 200, and every hit served the
  error until the TTL expired. The document cache now skips the write
  (`cache-write`), and a stale refresh that errors keeps the stale entry; the
  shell capture stores nothing and backs the key off. The current response is
  unchanged. A Flight error the router already reported as `"rendering"` is
  not reported again, so the skip shows only as a `[DocumentCache]` or
  `[ShellCache]` log line. A loader error behind `loading()` never reaches
  `onError`, so that render is still stored. `renderHTML` now logs Fizz errors
  with `console.error(error)`, without React's dev "[Server]" badge
  ([#920](https://github.com/rangojs/rango/pull/920)).
- A `layout()` after a bare `cache()` in a layout's children, as in
  `layout(<AppShell />, () => [path("/a", A, { name: "a" }), cache({ ttl: 60 }), layout(<PromoBanner />)])`,
  never rendered on the routes before the `cache()`. It now wraps every route
  of the layout, as it does without the `cache()`: live on the routes before
  the `cache()`, cached with the routes after it. On a route after the
  `cache()`, a `parallel()` after it no longer runs twice on a miss and once,
  discarded, on a hit, and a `middleware()` after it no longer runs twice.
  Routeless entries nested in a routeless entry, such as a `layout()` in a
  `cache(o, () => [...])` or `transition(cfg, () => [...])` with no routes,
  render too ([#922](https://github.com/rangojs/rango/pull/922)).
- A `cache()` inside a routeless `layout()`, `middleware()` or `transition()`
  wrapper in a path, as in
  `path("/p", Page, { name: "p" }, () => [layout(<Chrome />, () => [cache({ ttl: 300 })])])`,
  cached nothing. It now caches that path, like a `cache()` among the path's
  own children (#919), and the path's handler runs under the `cache()` guards
  ([#922](https://github.com/rangojs/rango/pull/922)).
- A GET for a page with `?__prerender_collect` in its URL returned the route's
  serialized segments, handle data, route name and params as
  `application/json` instead of the page, in production as well as dev, and
  skipped SSR and PPR shell serving. Nothing has sent that parameter since
  prerendering moved to `matchForPrerender`, so the handler is removed. Such a
  request now renders the page like any other, and `__prerender_collect` is no
  longer excluded from cache keys
  ([#931](https://github.com/rangojs/rango/pull/931)).
- A PPR shell could be stored with a Flight error row in the snapshot record
  of an `ssr: false` loader, and every shell hit seeded the loader from it.
  The capture encodes each such loader value a second time to pin it, and did
  not check that encode for errors. A server component in the value that threw
  only on that run was stored, and so was a value Flight cannot encode (a
  function, a class instance, a promise inside a `Map` that rejects) at build
  time, where the capture refuses only on SSR errors. The capture now stores
  nothing, reports `cache-write` and backs the key off, the same as a shell
  component that throws (#920); a build-time capture skips the shell and the
  route keeps runtime capture
  ([#932](https://github.com/rangojs/rango/pull/932)).
- An `errorBoundary()`, `notFoundBoundary()` or `intercept()` declared in a
  routeless entry nested in another one was never found: a `layout()` after a
  bare `cache()` (for the routes before the `cache()`), or a `layout()` in a
  routeless `transition(cfg, () => [...])` or `cache(o, () => [...])`. A
  handler error, `notFound()` or server action error rendered an ancestor's
  boundary or the default fallback, and the intercept neither opened on a soft
  navigation nor was pre-rendered. These lookups now walk nested routeless
  entries in the same order as the first level: the entry's own, then its
  routeless entries in render order, then the parent. The build also
  pre-renders an intercept declared directly after a bare `cache()` once
  instead of twice for the routes after it
  ([#933](https://github.com/rangojs/rango/pull/933)).
- On a `ppr` route, a PPR shell hit restored the handle pushes an `ssr: false`
  loader made during the shell capture, and the loader's re-run on the hit
  pushed them again. A handle that does not dedupe by key, such as a custom
  handle or a crumb without an `href`, showed the value twice, and hydration
  did not match the prelude, which showed it once. The re-run's pushes now
  replace the restored ones in place, so each value appears once and the
  live value wins; a push that lands after the document's handle data was
  sent reaches the client after hydration. With the loader's own `cache()`,
  a hit on that cache no longer replays them a second time. The record gains
  an optional `handleOwners` field on `CachedEntryData`; a custom
  `SegmentCacheStore` that stores the whole entry keeps it, and a record
  without it restores as before. Shell entries from an earlier build are
  already recaptured by the build-version gate. This supersedes the #875
  known-limitation note under Docs below
  ([#936](https://github.com/rangojs/rango/pull/936)).
- A `"use cache"` hit can be asserted through the testing primitives. The
  `@vitejs/plugin-rsc/rsc` stub that `rangoTestAliases()` installs threw from
  its encoder and serializer, so a cached function run through
  `renderHandler` or `runLoader` with a seeded `cacheStore` never wrote an
  entry and ran on every call, although the testing skill said a seeded store
  asserts real cache behavior. Under the react-server condition (the Flight
  project) the stub now runs the vendored react-server-dom builds plugin-rsc
  wraps. The body runs once across calls, the value round-trips through
  Flight, and an error row is not stored. The write is a background
  (`waitUntil`) task the primitives do not await: a call before it lands joins
  the still-running execution, and a call after it reads the store. In the
  node project React's server build does not load, so calls still run
  uncached, and any other failure to load the Flight builds now throws.
  A function written with the directive also stayed a plain function in a
  test: `rango()` runs the `"use cache"` transform only in its `rsc`
  environment, and Vitest transforms in `ssr`. The new
  `rangoUseCacheTransform()` from `@rangojs/router/testing/vitest` runs the
  same transform in a Vitest project, with the ids `vite dev` emits; add it to
  the Flight project's `plugins` next to `rangoUseClientTransform()`
  ([#944](https://github.com/rangojs/rango/pull/944)).

### Docs

- READMEs, every shipped skill, `packages/rangojs-router/docs`, and the docs
  site were checked against source. Corrected examples include the intercept
  modal wrapper rendering `<Outlet />`, server `errorBoundary()` fallbacks
  receiving only `{ error }`, the i18n middleware no longer reading
  `ctx.params`, and `revalidate()` examples narrowing with
  `ctx.isAction() ? ctx.isAction(X) : undefined`. The docs site gains
  `testing` and `client-urls` guides
  ([#869](https://github.com/rangojs/rango/pull/869)).
- `useLoader().isLoading` on a held navigation follows the loader family
  (`$$id`), not the segment: a persisting layout that reads the same
  `createLoader` reports `true` too. Documented as designed in the `hooks` and
  `view-transitions` skills; the 0.16.0 entry below is amended
  ([#868](https://github.com/rangojs/rango/pull/868)).
- A bake-lane (`ssr: false`) loader re-runs on every PPR shell hit, and the
  hit also replays its captured handle pushes, so a handle that does not
  dedupe by key shows them twice. Documented in the `ppr` and `shell-manifest`
  skills and guides; `Meta` and `Breadcrumbs` dedupe and are unaffected. No
  runtime change ([#875](https://github.com/rangojs/rango/pull/875)).
  Superseded: the hit now replaces those pushes (see Fixes above).
- The `server-actions` skill documents the default CSRF origin check (the
  Origin/Referer vs Host rule, the 403 rejection, and what it does not cover);
  the `response-routes` skill says response routes are outside it and shows a
  `requireSameOrigin` middleware
  ([#881](https://github.com/rangojs/rango/pull/881)).
- The `intercept` skill and the `intercepting-routes` guide list `route` among
  an intercept's allowed `use()` items and say the boundary lookup from a
  routeless declaring layout continues upward. The `handler-use` skill
  documents that `intercept()` checks its explicit `use()` and the handler's
  `.use` together at runtime (#879), and that modal chrome is a `layout()` with
  no `use()` items of its own. `route-definition-rules.md` and the internal
  reference docs were corrected for drift found reviewing v0.16.0..main
  ([#903](https://github.com/rangojs/rango/pull/903)).

### Internal

- Playwright `globalTimeout` (10 min) applies only under CI; a local full
  dev + production run is no longer cut off behind a passing summary
  ([#866](https://github.com/rangojs/rango/pull/866)).
- Local e2e server reuse probes `GET /` for an app-specific marker and fails
  with the `lsof` listener instead of reusing a foreign process on the port
  ([#867](https://github.com/rangojs/rango/pull/867)).
- Origin-guard e2e (dev + production) sends a cross-site no-JS form post and a
  cross-site RSC action call to a real action: both get 403 and the action
  never runs; a same-origin control runs it
  ([#887](https://github.com/rangojs/rango/pull/887)).
- `@playwright/test` moves to `^1.62.0` in every workspace package that
  declares it (the lockfile resolves 1.63.0). 1.57 dropped empty multipart
  fields, so a posted server-action form lost its `$ACTION_ID_` field. The
  origin-guard no-JS case now runs urlencoded and multipart (dev +
  production). The router's `@playwright/test` peer range stays `^1.49.1`
  ([#890](https://github.com/rangojs/rango/pull/890)).
- Local e2e server reuse probes with `Host: localhost:<port>`, the Host the
  suites send, so this checkout's host-fixture servers from an earlier run are
  reused instead of rejected as foreign. The router and cloudflare-basic
  Playwright webServers call `./node_modules/.bin/vite` directly, so they also
  start in a git worktree with symlinked `node_modules`
  ([#891](https://github.com/rangojs/rango/pull/891)).
- Unit tests pin that a route handler under `loading()` that rejects after the
  200 has gone out is never written to the route cache, on the miss, stale
  refresh, proactive caching, partial navigation, parallel-slot and intercept
  lanes. No runtime change ([#908](https://github.com/rangojs/rango/pull/908)).

## 0.16.0 (2026-09-20)

### `useLoader().isLoading` is true for data held on screen while a navigation re-runs its loader

When a navigation keeps the current content visible while its loader re-runs
(a `transition()` same-route nav such as `/products/1 -> /products/2`, a
same-structure search/filter nav), the reader still showing the old data now
reports `isLoading: true` from the moment the new tree is committed until the
commit that swaps `data`, so a stale indicator can be rendered from it. The
flag never flashes back to `false` on the old data: every transition commit
announces the loader streams the committed tree is still receiving
(`announcePendingStreams` in `loader-store.ts`, called inside the
`startTransition` in `browser/partial-update.ts`), and the hook answers with a
`useOptimistic` pin that React reverts in the commit that brings the new data.
Loaders the navigation does not re-run keep their data and stay `false`. The
pin follows the loader family (`$$id`), not the segment: if the same
`createLoader` is also registered on a persisting layout, that layout's
`useLoader` reports true too — the loader is in flight, even though the
layout copy is not replaced. A fully-prefetched nav commits settled data and
flags nothing; a cold navigation that remounts the route is unchanged (the
read suspends to its fallback); an ephemeral `useFetchLoader` read outside
route context is never pinned. Pinned
dev and production in the test-app (`/swr-product/:id`, and `/tx-group-a/:id`
with a persisting layout loader) and cloudflare-basic (`/features/:slug`).

### A layout over a wrapper-form `transition()` block no longer wraps every sibling route

`layout(Shell, () => [transition(cfg, () => [routes])])`, the shape the
view-transitions guide recommends, was classified as an orphan (routeless)
layout because the orphan check could not see routes inside a transition
block. Orphans are pushed onto the parent's wrapper list and render around the
parent's entire content, so `Shell`, and any `loader()`, `middleware()` or
`loading()` on it, applied to every sibling route of its parent instead of its
own routes. The wrapper-form transition item now carries its children and the
check recurses through any item that does; the same change covers `cache()`
and `middleware()` blocks over a transition block, and a lazy `include()`
inside a transition block is now discovered. Child-form `transition(cfg)` and
routeless transition blocks are unchanged (still orphan wrappers).

### Streaming Suspense boundaries are no longer client-rendered by the theme provider's mount re-sync

Every page load re-rendered `ThemeProvider` from its mount effect (`mounted`,
system theme, stored-theme re-sync) and published a NEW context object even
when no field changed. A provider value change propagates to every dehydrated
Suspense boundary still waiting on the streamed document (React marks them
conservatively; it cannot see their consumers), and React then abandons the
server HTML for those boundaries and client-renders them from the Flight
payload. On a page whose shell hydrates before a `loading()` boundary
finishes streaming, that discarded the outlined server markup and, until the
boundary's `$RC` script ran, left a hidden duplicate of the content in the
document. The context value now keeps its identity across the re-sync when its
fields are unchanged, so a pending boundary stays dehydrated and adopts the
server HTML. `resolvedTheme` also no longer reports `"light"` before mount for
a concrete `defaultTheme` rendered without `initialTheme` (standalone
`ThemeProvider`, `renderRoute`); it reports the theme from the first render
instead of flipping at mount. Root cause of the dev-only `use-cache-inline-action` flake
(strict-mode locator hit both copies). Still open: when the re-sync genuinely
changes a field (dark system theme, a stored theme differing from the
server's), the value must publish and a boundary pending at that moment is
still client-rendered; wrapping the re-sync in `startTransition` was measured
and does not help (React retries on a hydration lane and client-renders
anyway). Unit: `theme-provider.test.tsx` "context value identity across the
mount re-sync". E2e (dev + production, test-app and cloudflare-basic):
`streamed-boundary-adoption.test.ts` pins that every server boundary marker
survives in the settled DOM.

### Dependencies: `@vitejs/plugin-rsc` `^0.5.35`

0.5.35 adds Node stream entry points (`/rsc/server.node`, `/rsc/client.node`,
`/ssr.node`, `/rsc/static.node`); the rest is dependency churn. Nothing in the
router adopts them: the Flight and SSR layers stay on the Web-stream entries in
every preset. The benchmark behind that decision (Flight unchanged, SSR gain
inside request noise once the Flight tee and `injectRSCPayload` stay Web
streams) is recorded in `docs/internal/why-web-streams-everywhere.md`.

## 0.15.1 (2026-09-14)

### `{ ssr: false }` loaders that redirect or notFound no longer 500 the document

A `loader(Def, { ssr: false })` settles before the document flushes, and its
read site decodes synchronously. When the loader threw `redirect()` or
`notFound()`, that decode threw inside the Fizz shell (flagged content renders
without a Suspense boundary, and a layout reader sits above every boundary),
so the document was a 500 with the dev overlay instead of the documented 200
plus client replace. The server tree builder now resolves the settled signal
itself, the same way the aggregate forceAwait/action path already did: a
redirect replaces the whole page with the redirect carrier (200 document, the
client replaces on hydration; any ancestor read is skipped), and a notFound
renders the not-found UI at the owning segment with the real 404 the flag
already guaranteed. A flagged loader error that has an `errorBoundary()`
fallback takes the same route (fallback planted, no shell throw). Build-shell
capture now refuses to bake a flagged loader that settled with a signal, the
same way it already refused a rejected one, so a redirect can never be frozen
into a shell every visitor shares. Pinned dev and production in the test-app
and cloudflare-basic (`client-urls-ssr-signals` fixtures: layout-owned,
route-owned, and layout-reads-child redirect readers, plus a notFound page).

## 0.15.0 (2026-09-13)

### Loader bodies must not carry `"use server"`

The Vite plugin now rejects an inline `"use server"` directive inside a
`createLoader()` callback, in dev and build:

```
[rango] createLoader() body at src/catalog.loader.ts:3 carries a "use server" directive. ...
```

The directive never meant "server only". It tells the RSC toolchain to hoist
the body and register it as a client-callable server reference, so every
loader written that way was also reachable as an action through
`?_rsc_action=<id>` with caller-supplied arguments. Loader bodies already run
only on the server, addressed by id, so the directive did nothing useful.
Every example in the docs, skills, and in-repo apps used to carry it; all of
them are updated. Migration is deleting that one line per loader. For a
build-time guarantee that a module never reaches the client graph, use
`import "server-only"`.

Two related contracts are now pinned by dev and production e2e in both the
test-app and cloudflare-basic (`client-urls-vars` fixtures): route
`middleware()` variables set with `ctx.set()` (a `createVar()` token or a
string key) are visible to `clientUrls()` group loaders on document loads and
partial navigations; and the `_rsc_loader` fetch lane (`useFetchLoader()`,
`load()`, `useRefreshLoaders()`) runs only global `router.use()` middleware
plus the loader's own `{ middleware }` list, never the route chain, so
`createLoader(fn, true)` sees none of those variables. The loader skill now
says so next to the `true` example.

## 0.14.0 (2026-09-13)

The instance a client route group renders optimistically now survives the
canonical commit: state entered while the server is still responding is kept,
effects run once, and same-route param navigations inside a group hold the
previous content until the new data lands. Minor bump for the changed
same-route behavior; no DSL change.

### Breaking: group-stable segment for `clientUrls()` ([#852](https://github.com/rangojs/rango/pull/852))

0.13.0 rendered the destination of an in-group navigation before the server
responded, but the canonical commit still mounted the destination as a new
segment, so the instance the user was already interacting with was replaced.
Every route of one group mount now shares a segment key, the group's routes
get one wrapper shape, and `ClientUrlsRoot` renders the same wrapper chain in
both states, so the commit reconciles into the same position.

- Text typed into a field during the wait survives the commit; the
  destination's mount effect runs once instead of twice.
- Same-route param navigations inside a group (`/items/1` -> `/items/2`) now
  hold the previous content until the new data lands instead of remounting
  with a fresh skeleton. `transition()` in a group configures the
  view-transition animation; it no longer changes whether content is held.
  Server routes outside a group keep the param-bearing key and the
  `transition()` opt-in.
- A navigation that presented optimistically commits in the transition lane,
  so a read that still suspends holds the presented content instead of
  flashing a fallback.
- `loading()` on a group route is now the `Suspense` boundary inside the
  client root rather than a segment-level `LoaderBoundary`; the fallback and
  the reads are the same. Server-side semantics are untouched: `loading()`
  still masks loaders for PPR shell capture and drives SSR.
- The streamed loader error boundary resets its caught marker when the route
  or params change. As a surviving instance it kept rendering a loader
  redirect for the previous route; a redirect, `notFound()`, or error fallback
  caught for one route no longer leaks into the next.

Hard loads, prefetch, intercept targets, redirects, and errors are unchanged.
Design and mechanics: `docs/design/client-urls-optimistic-destination.md`.

## 0.13.0 (2026-09-12)

Client route groups are instant by default: a cross-route navigation inside a
`clientUrls()` group now renders the destination component before the server
responds. `loading()` becomes the optional route-level boundary around that
render instead of the only way to present anything early. Minor bump: the DSL
is unchanged, but the runtime contract for `useLoader` and the route hooks
inside a group changes.

### Breaking: `clientUrls()` renders the destination optimistically by default ([#850](https://github.com/rangojs/rango/pull/850))

Before, an in-group navigation showed the destination's `loading()` if it had
one and otherwise kept the origin page on screen with `useOutlet().pending`
until the canonical response committed. Now the destination component
renders at once, in a transition lane:

- `useLoader()` on a destination loader suspends until the canonical commit
  instead of throwing "not found in context". It suspends into the route's
  `loading()` when declared, into the nearest inline `<Suspense>` inside the
  component otherwise, and a destination with no boundary at all keeps the
  origin visible exactly as before (React holds the previous content in the
  transition lane).
- `useParams`, `usePathname`, and `useSearchParams` inside the rendered
  destination describe the destination (the local match's params, the target
  pathname and search). Outside the optimistic branch — chrome above the
  group, the URL bar, history, `useNavigation`, `useLinkStatus` — they keep
  the committed location until the server confirms; a redirect or error
  discards the branch and its values.
- The canonical commit after an optimistic presentation is tagged with a
  dedicated transition type that router `<ViewTransition>` boundaries map to
  `none`, so a `transition()` route animates once, at the click, not again
  when the identical content commits.
- The optimistically rendered instance is replaced by the committed segment
  when the response lands: local state entered during the window does not
  survive and effects run once per instance. A group-stable segment that
  keeps the instance alive is the documented follow-up.

Unchanged: hard loads still await middleware and `loader(Def, { ssr: false })`;
same-route param and search navigations keep held data and the `transition()`
hold; fully prefetched clicks commit from cache; intercept targets decline
local presentation; middleware and loader redirects or errors replace the
optimistic branch. There is no per-route opt-out: a route whose shell must
not render before authorization belongs in `urls()`.

Placement rule: a `useLinkStatus` or `useNavigation` reader inside content
the optimistic layer swaps unmounts at click; keep such readers in chrome
that survives the swap. Design and rationale:
`docs/design/client-urls-optimistic-destination.md`.

## 0.12.4 (2026-09-11)

Bug-fix release: the async `include()` form now mounts a `clientUrls()` module
directly, so a server `urls()` wrapper module is no longer needed to code-split
a client route group.

### Fix: async `include()` resolves a `clientUrls()` module directly ([#848](https://github.com/rangojs/rango/pull/848))

`include("/portal", () => import("./portal.client.js"), { name: "portal" })`
rejected a module whose default export is a `clientUrls()` definition
("include() provider ... must resolve to a urls() value") at the first request
into the prefix and at build-time discovery, while the eager
`include("/portal", portalUrls)` form and static route-type generation both
accepted it. The provider resolver now adapts a `clientUrls()` source (the
definition object, or its server-side client reference) through the same
adapter the eager mount uses, and route names infer through the thunk. No
startup saving comes with the async form for a client group — a `"use client"`
module is only a reference stub in the RSC graph — so pick whichever keeps
your mounts uniform. The nested caveat is unchanged: a client group mounted
inside an async `urls()` module still needs explicit names on every segment.

- Covered by runtime, build-time, and public-testing-primitive unit tests, dev +
  production e2e in the test-app and cloudflare-basic, and a local HMR test that
  adds and removes routes in the async-mounted module.
- The cloudflare-basic router-chunk bundle ratchet is re-baselined from 43 KB to
  44 KB: main measured 44031B against the 44032B limit, and this change adds
  5 B of client-reference registration-order noise, no runtime.

## 0.12.3 (2026-09-10)

Docs-and-skill release for React 19.3, with no runtime change: the shipped
`view-transitions` skill now says the `<ViewTransition>` layer works on stable
React 19.3+ (it is feature-detected, so 0.12.2 already activates it there), and
documents the transient duplicate host during a transition commit and the
doubled hydration effects in dev StrictMode that come with 19.3.

### Dependencies: React 19.3 in the workspace catalog ([#842](https://github.com/rangojs/rango/pull/842))

`react` / `react-dom` move to `^19.3.0` for every app in this repo. The router's
peer range stays `>=19.2.8 <20`, so consumers on 19.2.8 are unaffected; 19.3
is now what the e2e suites run against. Two things change on React 19.3
itself, both feature-detected rather than gated on the version:

- `transition()` now wraps segment content in React's `<ViewTransition>` on
  stable React, because 19.3 exports `ViewTransition` / `addTransitionType`.
  On 19.2 that layer is still a no-op and only the `startTransition` content
  hold applies. The view-transitions guide, skill, and internal docs no longer
  say the animation layer needs an experimental build. Tests that assert on
  a `transition()` route with strict Playwright locators can now hit the
  transient duplicate host during a transition commit; both docs gained a
  testing note and `tests/cloudflare-basic/e2e/location-state.test.ts` shows
  the fix.
- In development with StrictMode on (the default), hydration effects now run
  twice as well as the render (React 19.3 double-invokes effects during
  hydration, react#35961). The `hook-render-stability` e2e contract is updated
  from one hydration commit to two; production and `strictMode: false` are
  unchanged.

## 0.12.2 (2026-09-05)

React Compiler is now documented and tested through `@vitejs/plugin-react`
6.1's native `compiler` option. The `react-compiler` skill shipped in this
package describes the one-flag setup and keeps the Babel wiring as a fallback.
No runtime changes.

### Docs: React Compiler via plugin-react 6.1's native `compiler` option ([#840](https://github.com/rangojs/rango/pull/840))

The documented React Compiler wiring is now `react({ compiler: true })` on
`@vitejs/plugin-react` 6.1 with its optional peer `oxc-transform-react`, in
place of the Babel pair (`@rolldown/plugin-babel` + `reactCompilerPreset()`).
The `react-compiler` skill and the docs guide cover the native option: the
client-only contract (`consumer !== "server"`), `logDiagnostics`, and the
version coupling between `oxc-transform-react` and plugin-react's peer range
(pin the range plugin-react declares; a newer binding fails npm's resolver).
The Babel wiring stays documented as a fallback. No router code changed;
Rango's compiler apps (e2e-basic, vite-rsc-demo, cloudflare-basic) run the
native option in dev and production e2e.

## 0.12.1 (2026-08-31)

Standalone Vite 8 consumers can assemble the Vercel function launcher without
esbuild, and consumer Flight tests that import `"use client"` islands no
longer need a direct `@vitejs/plugin-rsc` dependency.

### Fixed: bundle the vercel function launcher with rolldown ([#838](https://github.com/rangojs/rango/pull/838))

Vite 8 no longer ships esbuild, so a standalone `preset: "vercel"` consumer
failed at assemble with "esbuild ships with Vite". The launcher is now
bundled with rolldown (a production dependency of Vite 8), resolved through
the app's vite install. `srvx` and `@vercel/functions` stay inlined;
`./rsc/index.js` stays a runtime-relative external.

### Fixed: resolve plugin-rsc vendor from the router in rangoUseClientTransform ([#838](https://github.com/rangojs/rango/pull/838))

`rangoUseClientTransform()` injected
`@vitejs/plugin-rsc/vendor/react-server-dom/server.edge` into consumer
`"use client"` modules. Consumer apps do not depend on plugin-rsc, so
`renderServerTree` of an island failed to load. The vendor file is now
resolved from `@rangojs/router` and injected as a file URL.

## 0.12.0 (2026-08-28)

Adopts `@vitejs/plugin-rsc` 0.5.34 (`getClientEntryUrl`, split `/rsc/server`
and `/rsc/client` runtimes) and restores file-level `"use cache"` wrap when
Vite/oxc emit `directive: null` on a sibling handler. 0.5.34 is a hard floor
— upgrade the peer with the router.

### Fixed: hoist `"use cache"` when sibling handlers have `directive: null` ([#836](https://github.com/rangojs/rango/pull/836))

Inline `"use cache"` hoist against `@vitejs/plugin-rsc` 0.5.34: strip
`directive: null` fields Vite/oxc now emit on ordinary ExpressionStatements
before calling `transformHoistInlineDirective`. 0.5.34's `matchDirective`
does `stmt.directive.match(...)` after `"directive" in node`, so a file that
mixes a cached function with a sibling handler whose first statement is an
expression threw and the wrap was dropped (cache-tag / inline-handler e2e
never hit).

### Dependencies: `@vitejs/plugin-rsc` `^0.5.34` ([#836](https://github.com/rangojs/rango/pull/836))

Generated SSR entries use `getClientEntryUrl()` for `headScripts: "preinit"`
instead of the deprecated `loadBootstrapScriptContent`. RSC runtime imports
split onto `@vitejs/plugin-rsc/rsc/server` and `/rsc/client`. File-level
`"use cache"` leaves mixed `"use server"` exports for plugin-rsc — both the
hoisted `$$hoist_*` helpers and the `registerServerReference` rebinds of the
original export names.

0.5.34 is a hard floor: `@vitejs/plugin-rsc` is a singleton peer, and pnpm
resolves an in-range older install (0.5.31-0.5.33) with only a warning —
such an install then fails module linking at boot (`/rsc/server`,
`/rsc/client`, and `ssr`'s `getClientEntryUrl` do not exist there). Upgrade
the peer together with the router.

`SSRDependencies.loadBootstrapScriptContent` is now optional (a
`headScripts: "preinit"` entry uses `getClientEntryUrl` instead);
`createSSRHandler`/`createShellCaptureHandler` throw at construction when
neither bootstrap dependency is usable, instead of per-request.

## 0.11.0 (2026-08-18)

Client `revalidate()` now receives the same callable `isAction(...refs)`
matcher as the server predicate. This is a breaking type/shape change: the
old boolean truthiness check stays compiling but always takes the "is an
action" branch.

### Breaking: clientUrls `revalidate()` gets the callable `isAction()` matcher ([#834](https://github.com/rangojs/rango/pull/834))

`ClientRevalidateArgs.isAction` changed from a **boolean** to the same
callable `isAction(...refs)` matcher the server predicate receives. The old
truthiness idiom keeps compiling but silently inverts — a function is always
truthy — so audit any predicate written against the boolean form:

```ts
// before — boolean (now always truthy, silently returns false):
isAction ? false : defaultShouldRevalidate;
// after — call the matcher:
isAction() ? false : defaultShouldRevalidate;
```

Client predicate chains now also mirror the server's semantics exactly: a
boolean is a hard decision that short-circuits the chain, and a
`{ defaultShouldRevalidate }` verdict threads into later predicates.

## 0.10.1 (2026-08-18)

Metadata and docs refresh for the public repository — no code changes
(source diffs since 0.10.0 are comment-only).

### Changed: package metadata and npm README ([#824](https://github.com/rangojs/rango/pull/824), [#830](https://github.com/rangojs/rango/pull/830))

- The published tarball now includes the MIT `LICENSE` file; 0.10.0
  declared MIT but shipped no license text.
- `repository`, `homepage`, and `bugs` point at
  <https://github.com/rangojs/rango> instead of the pre-transfer
  private repository path.
- The README frames stability as pre-1.0 semver 0.x and recommends
  `npm install @rangojs/router@latest`; the `experimental` dist-tag is
  documented as the way to track `main` between tagged releases.

## 0.10.0 (2026-08-13)

`loader(Def, { ssr: false })` now delivers its settled value in place on
document renders — the content sits at its document position, and handle
pushes land in the captured shell. A new `rango({ progressiveChunkSize })`
option controls Fizz outlining; unset, a matched flagged loader auto-raises
the budget so React does not park the awaited markup in a trailing
`<div hidden>` + `$RC()` reveal.

### Added: in-place delivery for `{ ssr: false }` loaders ([#823](https://github.com/ivogt/vite-rsc/pull/823))

Document renders await flagged loaders before first flush and hand
`useLoader` the settled result, not a fulfilled Flight thenable. Unflagged
siblings keep streaming. Shell capture bakes the same lane so title/meta
handle pushes are in the stored prelude, not only after hydration.

```tsx
path("/products/:category", ProductList, () => [
  loader(ProductListLoader, { ssr: false }), // in the SSR HTML, in place
  loader(RecommendationsLoader),             // still streams
]),
```

`loading(false)` routes get the same stamp after their pre-flush await.
Parallel slots that own `loading()` stay on the aggregate (that is what
pins the fallback); an all-flagged slot still settles to a decoded array.

### Added: `rango({ progressiveChunkSize })` and ssr:false auto-raise ([#823](https://github.com/ivogt/vite-rsc/pull/823))

The generated SSR entry forwards React Fizz's completed-boundary outlining
budget to live `renderToReadableStream` and PPR `prerender`. Resume
inherits the capture value from postponed state.

When the option is unset and the matched chain has a flagged loader,
`createSSRHandler` auto-raises to `Number.MAX_SAFE_INTEGER` so completed
content stays inline. An explicit value disables the auto-raise. Capture
never auto-raises. `Infinity` emits as `Number.POSITIVE_INFINITY` (JSON
cannot serialize it).

```ts
// vite.config.ts — pin the budget (also disables auto-raise)
rango({ progressiveChunkSize: Number.MAX_SAFE_INTEGER });
```

Custom SSR entries set `createSSRHandler({ progressiveChunkSize })` /
`createShellCaptureHandler({ progressiveChunkSize })` the same way.

No migration. Existing `{ ssr: false }` routes pick up in-place delivery
with no config; set the option only to pin or opt out of the auto-raise.

## 0.9.1 (2026-08-03)

Dev-only patch: Cloudflare dev no longer amplifies `clientUrls()`
route-shape edits into unbounded reload work. No API changes.

### Fixed: bounded HMR reload work for `clientUrls()` edits in Cloudflare dev ([#822](https://github.com/ivogt/vite-rsc/pull/822))

Editing a `clientUrls()` module's route shape in Cloudflare dev could drive
the dev server into runaway work — a large pilot app reached the V8 heap
limit and the Vite process died. Three paths were unbounded and are now
closed:

- A router generation probed for a newer discovery epoch rendered the full
  app per probe (every 25 ms). Any probed generation now answers with an
  empty response carrying its actual epoch.
- Repeat workerd reloads fired on every mismatched probe. They now use
  100 ms – 1 s exponential backoff, and stale probe response bodies are
  cancelled instead of buffered.
- The clientUrls importer invalidation restarted a full graph traversal at
  every importer (quadratic on large graphs) and ran redundantly on
  Cloudflare, whose rediscovery already invalidates wholesale. It now
  shares one traversal set and runs only where a local module runner
  exists.

Production builds are untouched — the probe header is inert there, now
pinned by e2e in both modes — and the Node dev path keeps its existing
invalidation behavior.

## 0.9.0 (2026-07-29)

One breaking change — the loader SSR-completeness opt-in is renamed to the
knob the API already had — and an SSR correctness fix for absolute-URL
`<Link>`s.

### Breaking: `loader(Def, { ssr: false })` replaces `stream: "navigation"` ([#820](https://github.com/ivogt/vite-rsc/pull/820))

```tsx
// before
loader(ProductLoader, { stream: "navigation" }),
// after
loader(ProductLoader, { ssr: false }),
```

Migration is a grep: `stream: "navigation"` → `ssr: false`. Passing the
removed option throws a targeted error naming the replacement, on both DSL
surfaces (`urls()` and `clientUrls()`).

Semantics are unchanged — this is one vocabulary, not new behavior:
`ssr: false` on a loader means the same thing it has always meant on
`loading(fallback, { ssr: false })`, read from the other end. The flagged
loader is awaited before first flush on document requests (its data, handle
pushes, and a thrown `notFound()`'s 404 status are deterministically in the
SSR'd HTML; no fallback paints for it), client navigations keep streaming it
behind the fallback, scoping stays per-loader, and under `ppr` it remains
the bake lane. `ssr: true` is accepted as the explicit default. Serialized
clientUrls projections are unaffected (the wire format did not change).

### Fixed: absolute-URL `<Link>`s hydrate cleanly; external links are external from the first byte ([#821](https://github.com/ivogt/vite-rsc/pull/821))

`Link` classified absolute URLs against `window.location.origin`; on the
server the `ReferenceError` was silently swallowed, so SSR HTML never
carried `data-external` and every absolute-URL `<Link>` was a hydration
mismatch — genuinely external links (CMS navs pointing at another site)
only became hard navigations after the client patched the attribute in.

The server now classifies against the request origin, threaded into the
SSR navigation store through the same channels as the search seeding —
document renders, ppr shell capture, and resume all agree with what the
browser will conclude. No consumer changes; deployments behind proxies
should forward `Host`/proto correctly (the same requirement redirects
already have). Build-time prerendered shells remain host-agnostic:
absolute links in their static parts keep the internal classification.

## 0.8.0 (2026-07-28)

Edge-only ppr: `CFCacheStore` no longer requires a KV namespace for shell
caching. No breaking API changes; two new store-surface additions
(`putShell`'s `"uncacheable"` result, `SegmentCacheStore.tagHistoryInert`).

### Highlights

#### Edge-only ppr — KV-less `CFCacheStore` stores shells L1-only ([#819](https://github.com/ivogt/vite-rsc/pull/819))

Previously a `CFCacheStore` without a KV binding silently disabled ppr:
`getShell`/`putShell` no-oped, the capture scheduler never rendered, and
every `ppr` route was a permanent `x-rango-shell: MISS`. Now the same
config captures and serves shells from the per-colo Cache API alone:

```ts
cache: (env, ctx) => ({
  store: new CFCacheStore({ ctx }), // no `kv` — shells are per-colo
}),
```

First request MISS + background capture, subsequent requests in that colo
HIT — the stored prelude flushes in the first bytes, `loading()` holes
stream live. Each colo warms its own shell; that is the edge-only trade
(no cross-colo KV promotion). `workers.dev`/`pages.dev` previews work too
(the store keys L1 under its internal fallback host there).

Tag eviction mirrors the data families' purge-mode stance. With
`tagPurge`, purge-by-tag evicts shell L1 entries (they already carry the
namespaced `Cache-Tag` tokens) and the per-request memo keeps
read-your-own-writes; without it, a tagged shell warns once that
invalidation cannot reach it and expires by ttl+swr. Untagged edge-only
ppr is warning-free. With KV bound, nothing changes — shells keep the
durable generation-marker check.

Three KV-less boundaries are hard, not degraded: tagged build-manifest
shells are declined outright (`SegmentCacheStore.tagHistoryInert` — the
immutable asset could never be evicted, so the route keeps
runtime-capture semantics); a tag set whose `Cache-Tag` header overflows
is acknowledged `"uncacheable"` from `putShell` and the capture scheduler
backs the key off instead of re-rendering per MISS; and
`tagInvalidationTtl` is dead config without KV — it no longer caps L1
retention and its KV-floor validation warning no longer fires.

### Internal

- New dedicated e2e config (`tests/cloudflare-basic/playwright.edge-only.config.ts`)
  boots the app with the KV binding dropped and pins MISS → capture → HIT,
  clean HIT hydration, and the tagged build-shell decline, dev + production.

## 0.7.0 (2026-07-28)

Shell caching comes to clientUrls groups, `stream: "navigation"` loaders
become shell material under ppr, and the dev-mode client-reference dedup
gets exports-map precision. No breaking API changes; one behavioral change
for `stream: "navigation"` loaders on ppr routes (below).

### Highlights

#### `ppr` on clientUrls group routes ([#817](https://github.com/ivogt/vite-rsc/pull/817))

Group routes can now declare shell caching exactly like server pages:

```tsx
"use client";
export default clientUrls(({ path, loader, loading }) => [
  path("/", ShopFront, { ppr: { ttl: 300, swr: 120 } }, () => [
    loader(FeaturedLoader),
    loading(<GridSkeleton />),
  ]),
]);
```

The option projects through the group's JSON projection onto the
materialized server route, so the whole runtime engages unchanged: the
group's static markup freezes into a per-URL shell — its `useSearchParams`
read included, since search is part of shell identity — `loading()`
subtrees stay the live holes, and a HIT flushes the stored prelude in the
first bytes and hydrates with zero errors. The navigation axis works too:
soft navigations into a warmed group route serve the stored navigation
payload (`x-rango-ppr-replay: HIT`) and viewport prefetches enqueue
navigation-only captures.

#### `stream: "navigation"` loaders bake into the shell ([#817](https://github.com/ivogt/vite-rsc/pull/817))

The flag's document promise — data, handle pushes, and status in the HTML
before first flush — previously degraded silently under ppr: the loader
was masked like any live loader and its data arrived in the resume stream,
never the prelude. The capture lane is now per loader: a flagged loader
executes at capture and its SETTLED return is shell material (frozen for
the shell's lifetime, snapshot-pinned so HIT hydration agrees
byte-for-byte), while nested promises in the return stay live holes —
promise shape is the liveness declaration — and unflagged siblings stay
fully dynamic. `loading()` becomes optional when every loader on a route
is flagged: nothing masks, so the shell captures complete.

This is a behavioral change if you already use `stream: "navigation"` on a
ppr route: the loader's settled data is now frozen per shell lifetime
(govern freshness with `ppr.ttl`/`swr`/`tags`) instead of streaming fresh
into the resume. Express per-request material as a nested promise or move
it to an unflagged loader.

#### Exports-map-precise client-reference dedup in dev ([#816](https://github.com/ivogt/vite-rsc/pull/816))

Deep third-party `"use client"` imports (`lib/context`, not re-exported
from the package root) lost their symbols in dev — the dedup rewrote the
module to the bare package root. It now resolves the module's precise
public subpath through the package's `exports` map (star patterns
included, every candidate verified by resolving back to the same file),
falling back to the documented root-barrel behavior only when no public
subpath maps. Context identity dedupes correctly for non-barrel packages.

### Fixes

- `Static()` / `Prerender()` handler values inside `clientUrls()` are
  rejected with a targeted message naming the wrapper and pointing at the
  `ppr` path option — build-time handlers are server-DSL surface and
  cannot mount in a client group ([#818](https://github.com/ivogt/vite-rsc/pull/818)).
- `expose-action-id` adopts plugin-rsc's public `getPluginApi` and
  tolerates both server-reference manager shapes, failing loudly if
  neither matches ([#816](https://github.com/ivogt/vite-rsc/pull/816)).

### Dependencies

- `@vitejs/plugin-rsc` `^0.5.31` (carries the pluggable server-function
  registration API), react/react-dom peers to `19.2.8`
  ([#816](https://github.com/ivogt/vite-rsc/pull/816)).

### Internal

- New e2e surfaces: head-script `preload` mode (dedicated config, both
  apps) and deep client-package resolution, dev + production.
- The clientUrls group DSL scope is settled: shell caching is the `ppr`
  option and the `stream: "navigation"` bake lane; build-time
  prerendering stays with the server tree around the include.

## 0.6.0 (2026-07-28)

This release ships three large pieces: client route groups (`clientUrls()`),
streaming loader data with an implicitly-suspending `useLoader`, and a
reworked search-params surface with a React Router-style setter. One breaking
change: the `useSearchParams` return shape.

### Highlights

#### `clientUrls()` — client route groups with instant navigation, server authority ([#812](https://github.com/ivogt/vite-rsc/pull/812))

A new DSL for defining a group of client-rendered routes inside a single
`"use client"` module and mounting it in the server tree with `include()`:

```tsx
"use client";
import { clientUrls } from "@rangojs/router/client";

export default clientUrls(({ layout, path, loader, loading }) => [
  layout(ShopLayout, () => [
    path("/", ProductGrid, { name: "index" }),
    path("/product/:slug", ProductDetail, { name: "product" }, () => [
      loader(ProductLoader),
      loading(<DetailSkeleton />),
    ]),
  ]),
]);
```

Navigation inside a group matches locally and presents instantly, while the
server keeps authority: mount-scoped middleware and guards still run on every
group navigation, loaders execute on the server and stream in, and thrown
`notFound()`/`redirect()` from a group loader behave like route authority
signals. Groups support projected per-loader `revalidate()` predicates,
module-local `intercept()` slots, a data-only `transition()` opt-in, and
per-loader `stream: "navigation"` for SSR-complete delivery. The group DSL is
deliberately minimal — error boundaries are plain React boundaries, and
parallel routes, caching, and middleware stay in the server tree around the
mount.

The full client-hook surface is settled for groups and pinned by tests:
`useMount`, `useHref`, mount-relative `useRouter().push("cart")` (relative
paths resolve against the include mount; absolute paths stay app-absolute),
the local `useReverse(routes)` form backed by per-module generated route
maps, `useLocationState` write lanes, and the rest. The review lives in
`docs/design/client-urls-hooks-review.md`.

#### Streaming loader data and implicitly-suspending `useLoader` ([#813](https://github.com/ivogt/vite-rsc/pull/813))

Loader data no longer gates rendering at the route boundary: loaders kick off
at match time and settle during Flight serialization, and `useLoader` reads
suspend at the read site to the nearest boundary — `loading()` or an inline
`<Suspense>`. `Outlet` gained a `fallback` prop as the layout-owned pending
boundary. Under ppr, value-slot loaders are live at capture: nothing from a
loader can bake into a shared shell, so per-request data stays per-request by
construction.

#### `useSearchParams` tuple with setter, and search as first-class state ([#815](https://github.com/ivogt/vite-rsc/pull/815))

`useSearchParams` now returns a React Router-style tuple:

```tsx
const [searchParams, setSearchParams] = useSearchParams();
setSearchParams({ category: "electronics" }, { replace: true, scroll: false });
setSearchParams((prev) => {
  prev.set("page", "2");
  return prev;
});
```

The setter replaces the whole search string (React Router semantics) and
navigates same-route, so loaders re-evaluate per their `revalidate()`
contract. Around it, search became first-class across the stack:

- During document SSR the hook carries the live request's real search values,
  and the browser's first render seeds from its own URL — hydration agrees,
  and search-derived branches SSR correctly instead of flickering in.
- Same-route search navigations hold previous content through the commit
  (like actions) instead of re-streaming the `loading()` fallback — filter
  UIs stop flashing skeletons.
- On ppr routes, search is part of shell identity: the shell key already
  embeds the sorted, `cache.searchParams`-filtered search, and the capture
  and resume renders now seed that same string — so a static part may read
  search and each query-string variant gets its own correct shell.

### Breaking changes

`useSearchParams` no longer returns a bare `URLSearchParams`. Destructure the
tuple:

```tsx
// before
const params = useSearchParams();
// after
const [params, setParams] = useSearchParams();
```

There is no transitional API; the old shape is gone.

### Fixes

- `redirect(url, { state })` thrown from a loader silently dropped its
  location state — streaming loaders settle after payload metadata is
  flushed, so the state never reached the wire. The state now travels on the
  loader-result marker and merges at the redirect target, so flash messages
  survive loader redirects ([#815](https://github.com/ivogt/vite-rsc/pull/815)).
- `rango generate` silently skipped modules containing only `clientUrls()` —
  the classify sniff matched the lowercase `urls(` token, which
  `"clientUrls("` does not contain. Per-module route maps now generate for
  default-exported group modules, enabling the local `useReverse` form
  ([#815](https://github.com/ivogt/vite-rsc/pull/815)).
- `revalidate()` can no longer blank an unrendered parallel slot: the
  new-segment seed is floored so a slot that never rendered keeps its
  fallback instead of emptying ([#814](https://github.com/ivogt/vite-rsc/pull/814)).
- Removed the dev warning claiming location state "will be lost" on full-page
  SSR redirects — loader redirects now deliver state on document loads, so
  the blanket claim was wrong ([#815](https://github.com/ivogt/vite-rsc/pull/815)).

### Internal

- Bundle guards: the client boot closure (bootstrap + react + router) is
  asserted free of app code, and a production probe pins that landing on a
  group route preloads its chunk in the first HTML bytes — no
  hydration-time chunk waterfall.
- The clientUrls hook-contract settlement review
  (`docs/design/client-urls-hooks-review.md`) covers the full
  `@rangojs/router/client` export surface; every row is settled and pinned.
