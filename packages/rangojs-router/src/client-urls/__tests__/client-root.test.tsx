// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  startTransition,
  Suspense,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import {
  ensureHistoryKey,
  getSavedScrollPosition,
  initScrollRestoration,
  saveCurrentScrollPosition,
} from "../../browser/scroll-restoration.js";
import {
  createLocationState,
  Outlet,
  useLocationState,
  useOutlet,
} from "../../client.js";
import { buildHistoryState } from "../../browser/history-state.js";
import { LocationStateContext } from "../../browser/react/context.js";
import {
  locationStateSnapshot,
  resolveLocationStateEntries,
} from "../../browser/react/location-state-shared.js";
import { withLocationStateKey } from "../../testing/index.js";
import { MountContextProvider } from "../../browser/react/mount-context.js";
import { OutletProvider } from "../../outlet-provider.js";
import type { LoaderDefinition } from "../../types.js";
import { useLoader } from "../../use-loader.js";
import { useParams } from "../../browser/react/use-params.js";
import { useReverse } from "../../browser/react/use-reverse.js";
import { usePathname } from "../../browser/react/use-pathname.js";
import { useSearchParams } from "../../browser/react/use-search-params.js";
import {
  ClientUrlsGroupLayout,
  ClientUrlsInterceptLoading,
  ClientUrlsInterceptSlot,
  ClientUrlsLoading,
  ClientUrlsRoot,
} from "../client-root.js";
import { clientUrls } from "../client-urls.js";
import {
  beginClientUrlNavigation,
  clearClientUrlNavigationRegistry,
  registerClientUrlGroup,
  setActiveInterceptTargets,
} from "../navigation.js";

afterEach(() => {
  cleanup();
  clearClientUrlNavigationRegistry();
});

describe("ClientUrlsRoot layout identity (#1124)", () => {
  function Shell(): ReactNode {
    const outlet = useOutlet();
    const [count, setCount] = useState(0);
    return (
      <div data-testid="shell">
        <button onClick={() => setCount((value) => value + 1)}>{count}</button>
        {outlet.content}
      </div>
    );
  }
  function Inner(): ReactNode {
    const outlet = useOutlet();
    return <section data-testid="inner">{outlet.content}</section>;
  }
  function A(): ReactNode {
    return <p>a</p>;
  }
  function B(): ReactNode {
    return <p>b</p>;
  }
  function C(): ReactNode {
    return <p>c</p>;
  }
  function D(): ReactNode {
    return <p>d</p>;
  }
  const definition = clientUrls(({ layout, path }) => [
    layout(Shell, () => [
      path("/a", A),
      path("/b", B),
      layout(Inner, () => [path("/c", C)]),
    ]),
    layout(Shell, () => [path("/d", D)]),
  ]);

  it("keeps a layout() mounted across its routes; only the route component and layouts below the shared part mount anew", () => {
    const result = render(
      <ClientUrlsRoot definition={definition} routeId="client-route-0" />,
    );
    const shell = result.getByTestId("shell");
    for (let i = 0; i < 3; i++) fireEvent.click(result.getByRole("button"));
    shell.setAttribute("data-marker", "kept");

    result.rerender(
      <ClientUrlsRoot definition={definition} routeId="client-route-1" />,
    );
    expect(result.getByText("b")).toBeDefined();
    expect(result.getByTestId("shell")).toBe(shell);
    expect(shell.dataset.marker).toBe("kept");
    expect(result.getByRole("button").textContent).toBe("3");

    result.rerender(
      <ClientUrlsRoot definition={definition} routeId="client-route-2" />,
    );
    expect(result.getByText("c")).toBeDefined();
    expect(result.getByTestId("inner")).toBeDefined();
    expect(result.getByTestId("shell")).toBe(shell);
    expect(result.getByRole("button").textContent).toBe("3");
  });

  it("mounts a different layout() of the same component anew", () => {
    const result = render(
      <ClientUrlsRoot definition={definition} routeId="client-route-0" />,
    );
    const shell = result.getByTestId("shell");
    fireEvent.click(result.getByRole("button"));

    result.rerender(
      <ClientUrlsRoot definition={definition} routeId="client-route-3" />,
    );
    expect(result.getByText("d")).toBeDefined();
    expect(result.getByTestId("shell")).not.toBe(shell);
    expect(result.getByRole("button").textContent).toBe("0");
  });
});

// A layout() that reads its own loader, as a shop layout reads its cart: the
// optimistic frame of a navigation between its routes keeps the layout and
// its data, and waits only for what the destination mounts anew.
describe("ClientUrlsRoot optimistic frame under a kept layout() that reads its loader", () => {
  const loaderDef = (name: string) =>
    ({
      __brand: "loader",
      $$id: `loaders/shop#${name}`,
    }) as LoaderDefinition<string>;
  const CartLoader = loaderDef("CartLoader");
  const ItemLoader = loaderDef("ItemLoader");
  const PanelLoader = loaderDef("PanelLoader");
  let shopMounts = 0;
  function Badge(): ReactNode {
    return <span data-testid="badge">{useLoader(CartLoader).data}</span>;
  }
  function Shop(): ReactNode {
    useEffect(() => {
      shopMounts += 1;
    }, []);
    const { content, pending } = useOutlet();
    const { data } = useLoader(CartLoader);
    return (
      <main data-testid="shop" data-pending={String(pending)}>
        <p data-testid="cart">{data}</p>
        <Suspense fallback={<p>Loading badge</p>}>
          <Badge />
        </Suspense>
        {content}
      </main>
    );
  }
  function Home(): ReactNode {
    return <p>Home</p>;
  }
  function Item(): ReactNode {
    return <p>Item {useLoader(ItemLoader).data}</p>;
  }
  function PanelData(): ReactNode {
    return <p>Panel {useLoader(PanelLoader).data}</p>;
  }
  function Panel(): ReactNode {
    return (
      <aside>
        <Suspense fallback={<p>Loading panel</p>}>
          <PanelData />
        </Suspense>
        {useOutlet().content}
      </aside>
    );
  }
  function PanelPage(): ReactNode {
    return <p>Panel page</p>;
  }
  const definition = clientUrls(({ layout, path, loader, loading }) => [
    layout(Shop, () => [
      loader(CartLoader),
      path("/", Home, () => [loader(ItemLoader)]),
      path("/items/:id", Item, () => [
        loader(ItemLoader),
        loading(<p>Loading item</p>),
      ]),
      layout(Panel, () => [loader(PanelLoader), path("/x", PanelPage)]),
      layout(Panel, () => [loader(PanelLoader), path("/y", PanelPage)]),
    ]),
  ]);
  // The group segment's provider (segment-system.tsx) with the committed
  // route's loader data.
  const segment = (routeId: string, loaderData: Record<string, string>) => (
    <OutletProvider content={null} loaderData={loaderData}>
      <ClientUrlsRoot definition={definition} routeId={routeId} />
    </OutletProvider>
  );
  const navigate = async (href: string) => {
    let presentation: ReturnType<typeof beginClientUrlNavigation> = null;
    await act(async () => {
      presentation = beginClientUrlNavigation(
        new URL(href),
        new AbortController().signal,
      );
    });
    return presentation as ReturnType<typeof beginClientUrlNavigation>;
  };

  it("presents the destination at once; the layout keeps its instance and reads its committed data until the canonical commit", async () => {
    shopMounts = 0;
    const result = render(
      segment("client-route-0", {
        [CartLoader.$$id]: "cart:1",
        [ItemLoader.$$id]: "item:home",
      }),
    );
    const shop = result.getByTestId("shop");

    const presentation = await navigate("http://localhost/items/7");
    // The destination's own loader waits, though the committed route has
    // data under the same loader id.
    expect(result.getByText("Loading item")).toBeDefined();
    expect(result.queryByText("Home")).toBeNull();
    expect(result.queryByText(/item:home/)).toBeNull();
    expect(result.getByTestId("shop")).toBe(shop);
    expect(shop.dataset.pending).toBe("true");
    expect(result.getByTestId("cart").textContent).toBe("cart:1");
    expect(result.getByTestId("badge").textContent).toBe("cart:1");
    expect(result.queryByText("Loading badge")).toBeNull();

    await act(async () => {
      result.rerender(
        segment("client-route-1", {
          [CartLoader.$$id]: "cart:2",
          [ItemLoader.$$id]: "item:7",
        }),
      );
      presentation?.clear();
    });
    expect(result.getByText("Item item:7")).toBeDefined();
    expect(result.getByTestId("shop")).toBe(shop);
    expect(result.getByTestId("cart").textContent).toBe("cart:2");
    expect(result.getByTestId("badge").textContent).toBe("cart:2");
    expect(shopMounts).toBe(1);
  });

  it("a navigation to the committed route from an optimistic frame presents it with its own loaders pending, not the committed params' data", async () => {
    shopMounts = 0;
    const result = render(
      segment("client-route-1", {
        [CartLoader.$$id]: "cart:1",
        [ItemLoader.$$id]: "item:7",
      }),
    );
    expect(result.getByText("Item item:7")).toBeDefined();
    const shop = result.getByTestId("shop");
    // As the bridge does: abort the superseded navigation, then begin the
    // next one in the same task, before any canonical commit.
    let signal = new AbortController();
    await act(async () => {
      beginClientUrlNavigation(new URL("http://localhost/"), signal.signal);
    });
    expect(result.getByText("Home")).toBeDefined();
    let presentation: ReturnType<typeof beginClientUrlNavigation> = null;
    for (const id of ["8", "9"]) {
      await act(async () => {
        signal.abort();
        signal = new AbortController();
        presentation = beginClientUrlNavigation(
          new URL(`http://localhost/items/${id}`),
          signal.signal,
        );
      });
      expect(result.getByText("Loading item")).toBeDefined();
      expect(result.queryByText(/item:7/)).toBeNull();
      expect(result.queryByText("Home")).toBeNull();
      expect(result.getByTestId("shop")).toBe(shop);
      expect(result.getByTestId("cart").textContent).toBe("cart:1");
      expect(result.queryByText("Loading badge")).toBeNull();
    }

    await act(async () => {
      result.rerender(
        segment("client-route-1", {
          [CartLoader.$$id]: "cart:1",
          [ItemLoader.$$id]: "item:9",
        }),
      );
      presentation?.clear();
    });
    expect(result.getByText("Item item:9")).toBeDefined();
    expect(result.getByTestId("shop")).toBe(shop);
    expect(shopMounts).toBe(1);
  });

  // React renders transition lanes one at a time: the superseded index
  // navigation's canonical commit (cleared intent included) is still pending,
  // here held by the layout's revealed cart read, when the next navigation's
  // frame renders. That render still has the committed /items/7 route.
  it("a navigation to the committed route made after the superseded one handed over its canonical commit still presents the destination", async () => {
    let setSegment!: (next: {
      routeId: string;
      data: Record<string, string>;
      streams?: Record<string, Promise<unknown>>;
    }) => void;
    function Group(): ReactNode {
      const [current, setCurrent] = useState<{
        routeId: string;
        data: Record<string, string>;
        streams?: Record<string, Promise<unknown>>;
      }>({
        routeId: "client-route-1",
        data: { [CartLoader.$$id]: "cart:1", [ItemLoader.$$id]: "item:7" },
      });
      setSegment = setCurrent;
      return (
        <OutletProvider
          content={null}
          loaderData={current.data}
          loaderStreams={current.streams}
        >
          <ClientUrlsRoot definition={definition} routeId={current.routeId} />
        </OutletProvider>
      );
    }
    const result = render(<Group />);
    const shop = result.getByTestId("shop");
    const first = new AbortController();
    let toIndex: ReturnType<typeof beginClientUrlNavigation> = null;
    await act(async () => {
      toIndex = beginClientUrlNavigation(
        new URL("http://localhost/"),
        first.signal,
      );
    });
    expect(result.getByText("Home")).toBeDefined();

    // The index's canonical commit, as partial-update.ts hands it over: the
    // tree in a transition, then the intent's clear. Its cart still streams.
    await act(async () => {
      startTransition(() =>
        setSegment({
          routeId: "client-route-0",
          data: {},
          streams: { [CartLoader.$$id]: new Promise(() => {}) },
        }),
      );
      toIndex?.clear();
    });
    expect(result.getByText("Home")).toBeDefined();

    await act(async () => {
      first.abort();
      beginClientUrlNavigation(
        new URL("http://localhost/items/8"),
        new AbortController().signal,
      );
    });
    expect(result.getByText("Loading item")).toBeDefined();
    expect(result.queryByText(/item:7/)).toBeNull();
    expect(result.getByTestId("shop")).toBe(shop);
    expect(result.getByTestId("cart").textContent).toBe("cart:1");
  });

  it("an aborted navigation that nothing supersedes returns the committed route", async () => {
    const result = render(
      segment("client-route-1", {
        [CartLoader.$$id]: "cart:1",
        [ItemLoader.$$id]: "item:7",
      }),
    );
    const abort = new AbortController();
    await act(async () => {
      beginClientUrlNavigation(new URL("http://localhost/"), abort.signal);
    });
    expect(result.getByText("Home")).toBeDefined();
    await act(async () => abort.abort());
    expect(result.getByText("Item item:7")).toBeDefined();
    expect(result.getByTestId("shop").dataset.pending).toBe("false");
  });

  it("a layout() the navigation mounts anew waits for its loader, though the layout it replaces had data under the same id", async () => {
    const result = render(
      segment("client-route-2", {
        [CartLoader.$$id]: "cart:1",
        [PanelLoader.$$id]: "panel:x",
      }),
    );
    expect(result.getByText("Panel panel:x")).toBeDefined();
    const shop = result.getByTestId("shop");

    await navigate("http://localhost/y");
    expect(result.getByText("Loading panel")).toBeDefined();
    expect(result.queryByText("Panel panel:x")).toBeNull();
    expect(result.getByTestId("shop")).toBe(shop);
    expect(result.getByTestId("cart").textContent).toBe("cart:1");
  });
});

describe("ClientUrlsRoot", () => {
  // Shared by the optimistic-destination tests below.
  const AccountLoader = {
    __brand: "loader",
    $$id: "loaders/account#AccountLoader",
  } as LoaderDefinition<{ name: string }>;
  function AppLayout(): ReactNode {
    const outlet = useOutlet();
    return <main data-pending={String(outlet.pending)}>{outlet.content}</main>;
  }
  function HomePage(): ReactNode {
    return <p>Home</p>;
  }

  it("renders nested layout outlets while retaining outer loader context", () => {
    const AccountLoader = {
      __brand: "loader",
      $$id: "loaders/account#AccountLoader",
    } as LoaderDefinition<{ name: string }>;

    function AppLayout(): ReactNode {
      return (
        <main data-testid="app-layout">
          <Outlet />
        </main>
      );
    }

    function AccountLayout(): ReactNode {
      return (
        <section data-testid="account-layout">
          <Outlet />
        </section>
      );
    }

    function AccountPage(): ReactNode {
      const { data } = useLoader(AccountLoader);
      return <p data-testid="account-page">{data.name}</p>;
    }

    const definition = clientUrls(({ layout, path }) => [
      layout(AppLayout, () => [
        layout(AccountLayout, () => [path("/account", AccountPage)]),
      ]),
    ]);

    const result = render(
      <OutletProvider
        content={null}
        loaderData={{ [AccountLoader.$$id]: { name: "Ada" } }}
      >
        <ClientUrlsRoot definition={definition} routeId="client-route-0" />
      </OutletProvider>,
    );

    const app = result.getByTestId("app-layout");
    const account = result.getByTestId("account-layout");
    const page = result.getByTestId("account-page");
    expect(app.contains(account)).toBe(true);
    expect(account.contains(page)).toBe(true);
    expect(page.textContent).toBe("Ada");
  });

  it("renders a route directly when it has no layouts", () => {
    function HomePage(): ReactNode {
      return <p data-testid="home">Home</p>;
    }

    const definition = clientUrls(({ path }) => [path("/", HomePage)]);
    const result = render(
      <ClientUrlsRoot definition={definition} routeId="client-route-0" />,
    );

    expect(result.getByTestId("home").textContent).toBe("Home");
  });

  it("throws a clear error when the route id and definition do not match", () => {
    function HomePage(): null {
      return null;
    }

    const definition = clientUrls(({ path }) => [path("/", HomePage)]);

    expect(() =>
      render(
        <ClientUrlsRoot definition={definition} routeId="client-route-9" />,
      ),
    ).toThrow(
      'Client URL route mismatch: route id "client-route-9" was not found in the provided definition',
    );
  });

  it("renders destination loading and scopes pending to its layouts", async () => {
    // Reads a destination loader: no data exists before the canonical
    // response, so the read suspends into the route's loading() boundary.
    function AccountPage(): ReactNode {
      const { data } = useLoader(AccountLoader);
      return <p>Account {data.name}</p>;
    }

    const definition = clientUrls(({ layout, path, loader, loading }) => [
      layout(AppLayout, () => [
        path("/", HomePage),
        path("/account", AccountPage, () => [
          loader(AccountLoader),
          loading(<p>Loading account</p>),
        ]),
      ]),
    ]);
    const result = render(
      <ClientUrlsRoot definition={definition} routeId="client-route-0" />,
    );
    const abort = new AbortController();

    const presentation: {
      current: ReturnType<typeof beginClientUrlNavigation>;
    } = { current: null };
    await act(async () => {
      presentation.current = beginClientUrlNavigation(
        new URL("http://localhost/account"),
        abort.signal,
      );
    });

    expect(presentation.current?.routeId).toBe("client-route-1");
    expect(result.getByText("Loading account")).toBeDefined();
    expect(result.container.querySelector("main")?.dataset.pending).toBe(
      "true",
    );

    await act(async () => presentation.current?.clear());
    expect(result.getByText("Home")).toBeDefined();
    expect(result.container.querySelector("main")?.dataset.pending).toBe(
      "false",
    );
  });

  it("renders the destination component immediately when nothing suspends", async () => {
    function AccountPage(): ReactNode {
      return <p>Account</p>;
    }

    // No loading(), no loader read: the destination component IS the
    // immediate presentation. Home is gone before any response.
    const definition = clientUrls(({ layout, path }) => [
      layout(AppLayout, () => [
        path("/", HomePage),
        path("/account", AccountPage),
      ]),
    ]);
    const result = render(
      <ClientUrlsRoot definition={definition} routeId="client-route-0" />,
    );
    const abort = new AbortController();
    let presentation: ReturnType<typeof beginClientUrlNavigation> = null;
    await act(async () => {
      presentation = beginClientUrlNavigation(
        new URL("http://localhost/account"),
        abort.signal,
      );
    });

    expect(result.getByText("Account")).toBeDefined();
    expect(result.queryByText("Home")).toBeNull();
    expect(result.container.querySelector("main")?.dataset.pending).toBe(
      "true",
    );

    await act(async () => presentation?.clear());
    expect(result.getByText("Home")).toBeDefined();
  });

  it("holds the current content when the destination suspends with no boundary", async () => {
    function AccountPage(): ReactNode {
      const { data } = useLoader(AccountLoader);
      return <p>Account {data.name}</p>;
    }

    // The optimistic swap renders in a transition lane: a suspended
    // destination with no loading() and no inline boundary keeps the current
    // content visible (the pre-existing contract), pending still flips.
    const definition = clientUrls(({ layout, path, loader }) => [
      layout(AppLayout, () => [
        path("/", HomePage),
        path("/account", AccountPage, () => [loader(AccountLoader)]),
      ]),
    ]);
    const result = render(
      <ClientUrlsRoot definition={definition} routeId="client-route-0" />,
    );
    const abort = new AbortController();
    await act(async () => {
      beginClientUrlNavigation(
        new URL("http://localhost/account"),
        abort.signal,
      );
    });

    expect(result.getByText("Home")).toBeDefined();
    expect(result.queryByText(/Account/)).toBeNull();
    expect(result.container.querySelector("main")?.dataset.pending).toBe(
      "true",
    );
  });

  it("keeps the optimistic instance across the canonical commit", async () => {
    let accountMounts = 0;
    function AccountPage(): ReactNode {
      const [text, setText] = useState("");
      useEffect(() => {
        accountMounts += 1;
      }, []);
      return (
        <input
          data-testid="account-input"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      );
    }
    const definition = clientUrls(({ layout, path }) => [
      layout(AppLayout, () => [
        path("/", HomePage),
        path("/account", AccountPage),
      ]),
    ]);
    const result = render(
      <ClientUrlsRoot definition={definition} routeId="client-route-0" />,
    );
    const abort = new AbortController();
    let presentation: ReturnType<typeof beginClientUrlNavigation> = null;
    await act(async () => {
      presentation = beginClientUrlNavigation(
        new URL("http://localhost/account"),
        abort.signal,
      );
    });
    const input = result.getByTestId("account-input") as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { value: "typed while pending" } });
    });
    expect(input.value).toBe("typed while pending");

    // Canonical commit: the group-keyed segment reconciles the same
    // ClientUrlsRoot with the destination's routeId; the presentation clears.
    // The wrapper chain is identical in both states, so the instance — and
    // the state typed during the window — survives.
    await act(async () => {
      result.rerender(
        <ClientUrlsRoot definition={definition} routeId="client-route-1" />,
      );
      presentation?.clear();
    });
    expect(
      (result.getByTestId("account-input") as HTMLInputElement).value,
    ).toBe("typed while pending");
    expect(accountMounts).toBe(1);
  });

  // prefetch: false (docs/design/prefetch-false.md, "`clientUrls()` routes"):
  // the canonical commit of an adopted prefetch hands the group segment a
  // deferred for each flagged loader, where the plain click hands it the
  // response's stream. The destination is the same instance, and a read in
  // its own boundary stays on that fallback until the fill resolves it.
  it("keeps the destination and a flagged read's fallback across a commit whose loader is a hole, until it resolves", async () => {
    const ReviewsLoader = {
      __brand: "loader",
      $$id: "loaders/reviews#ReviewsLoader",
    } as LoaderDefinition<{ count: number }>;
    let mounts = 0;
    function Reviews(): ReactNode {
      const { data } = useLoader(ReviewsLoader);
      return <p>Reviews {data.count}</p>;
    }
    function ProductPage(): ReactNode {
      const [text, setText] = useState("");
      useEffect(() => {
        mounts += 1;
      }, []);
      return (
        <>
          <input
            data-testid="note"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Suspense fallback={<p>Loading reviews</p>}>
            <Reviews />
          </Suspense>
        </>
      );
    }
    const definition = clientUrls(({ layout, path, loader, loading }) => [
      layout(AppLayout, () => [
        path("/", HomePage),
        path("/product", ProductPage, () => [
          loader(ReviewsLoader, { prefetch: false }),
          loading(<p>Loading product</p>),
        ]),
      ]),
    ]);
    // The group segment's provider (segment-system.tsx): its loader streams
    // are what the canonical tree hands the group.
    const segment = (routeId: string, streams?: Record<string, unknown>) => (
      <OutletProvider content={null} loaderStreams={streams}>
        <ClientUrlsRoot definition={definition} routeId={routeId} />
      </OutletProvider>
    );
    const result = render(segment("client-route-0"));
    const abort = new AbortController();
    let presentation: ReturnType<typeof beginClientUrlNavigation> = null;
    await act(async () => {
      presentation = beginClientUrlNavigation(
        new URL("http://localhost/product"),
        abort.signal,
      );
    });
    const input = result.getByTestId("note") as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { value: "typed at the click" } });
    });
    expect(result.getByText("Loading reviews")).toBeDefined();

    let resolveHole!: (value: { count: number }) => void;
    const hole = new Promise<{ count: number }>((resolve) => {
      resolveHole = resolve;
    });
    await act(async () => {
      result.rerender(
        segment("client-route-1", { [ReviewsLoader.$$id]: hole }),
      );
      presentation?.clear();
    });
    expect((result.getByTestId("note") as HTMLInputElement).value).toBe(
      "typed at the click",
    );
    expect(result.getByText("Loading reviews")).toBeDefined();
    expect(result.queryByText("Loading product")).toBeNull();
    expect(result.container.querySelector("main")?.dataset.pending).toBe(
      "false",
    );

    await act(async () => resolveHole({ count: 5 }));
    expect(result.getByText("Reviews 5")).toBeDefined();
    expect((result.getByTestId("note") as HTMLInputElement).value).toBe(
      "typed at the click",
    );
    expect(mounts).toBe(1);
  });

  it("scopes route hooks to the optimistic branch", async () => {
    function ItemPage(): ReactNode {
      const params = useParams<{ itemId: string }>();
      const pathname = usePathname();
      const [search] = useSearchParams();
      return (
        <p data-testid="item">
          {params.itemId}|{pathname}|{search.get("tab")}
        </p>
      );
    }

    // Inside the optimistically rendered destination the route hooks
    // describe THAT route (local match params, absolute pathname, search);
    // outside it they keep the committed location (no store here: defaults).
    const definition = clientUrls(({ path }) => [
      path("/", HomePage),
      path("/items/:itemId", ItemPage),
    ]);
    const result = render(
      <MountContextProvider value="/shop">
        <ClientUrlsRoot definition={definition} routeId="client-route-0" />
      </MountContextProvider>,
    );
    const abort = new AbortController();
    await act(async () => {
      beginClientUrlNavigation(
        new URL("http://localhost/shop/items/42?tab=specs"),
        abort.signal,
      );
    });

    expect(result.getByTestId("item").textContent).toBe(
      "42|/shop/items/42|specs",
    );
  });

  // #1029: the provider still holds the entry being left while the
  // destination is presented optimistically. Inside the branch a reader gets
  // the entry the navigation will push; outside it, the committed entry's.
  describe("location state in the optimistic branch", () => {
    const Note = withLocationStateKey(
      createLocationState<{ text: string }>(),
      "OptimisticNote",
    );
    const Flash = withLocationStateKey(
      createLocationState<{ text: string }>({ flash: true }),
      "OptimisticFlash",
    );
    const read = (where: string) =>
      function Reader(): ReactNode {
        const note = useLocationState(Note);
        const flash = useLocationState(Flash);
        return (
          <p data-testid={where}>
            {`${where}: ${note?.text ?? "none"}/${flash?.text ?? "none"}`}
          </p>
        );
      };
    const Chrome = read("chrome");
    const LayoutReader = read("layout");
    const HomeReader = read("home");
    const ItemReader = read("item");
    function GroupLayout(): ReactNode {
      return (
        <main>
          <LayoutReader />
          {useOutlet().content}
        </main>
      );
    }
    const definition = clientUrls(({ layout, path }) => [
      layout(GroupLayout, () => [
        path("/", HomeReader),
        path("/items/:itemId", ItemReader),
      ]),
    ]);
    const entry = (
      ...entries: Parameters<typeof resolveLocationStateEntries>[0]
    ) => buildHistoryState(resolveLocationStateEntries(entries));
    const source = entry(Note({ text: "source" }));
    // What NavigationProvider provides: the committed entry's state.
    const tree = (routeId: string, committed: unknown): ReactNode => (
      <LocationStateContext.Provider value={locationStateSnapshot(committed)}>
        <Chrome />
        <ClientUrlsRoot definition={definition} routeId={routeId} />
      </LocationStateContext.Provider>
    );
    const mount = () => {
      window.history.replaceState(source, "");
      return render(tree("client-route-0", source));
    };
    const text = (result: ReturnType<typeof render>, where: string) =>
      result.queryByTestId(where)?.textContent ?? null;

    afterEach(() => window.history.replaceState(null, ""));

    it("the destination and the group layout read the navigation's state on the first optimistic render; chrome keeps the committed entry's", async () => {
      const result = mount();
      expect(text(result, "home")).toBe("home: source/none");
      const abort = new AbortController();
      let presentation: ReturnType<typeof beginClientUrlNavigation> = null;
      await act(async () => {
        presentation = beginClientUrlNavigation(
          new URL("http://localhost/items/42"),
          abort.signal,
          () => entry(Note({ text: "destination" }), Flash({ text: "saved" })),
        );
      });

      expect(text(result, "item")).toBe("item: destination/saved");
      expect(text(result, "layout")).toBe("layout: destination/saved");
      expect(text(result, "chrome")).toBe("chrome: source/none");
      expect(text(result, "home")).toBeNull();
      // Presentation only: the entry being left is untouched, and a flash
      // reader has not consumed a slot history does not hold yet.
      expect(window.history.state).toEqual(source);

      // Cancelled or superseded before the commit: the branch and its state
      // are discarded.
      await act(async () => presentation?.clear());
      expect(text(result, "home")).toBe("home: source/none");
      expect(text(result, "layout")).toBe("layout: source/none");
      expect(text(result, "item")).toBeNull();
    });

    it("the canonical commit hands every reader the pushed entry, and a flash slot read in the branch is cleared only then", async () => {
      const result = mount();
      const pushed = entry(
        Note({ text: "destination" }),
        Flash({ text: "saved" }),
      );
      let presentation: ReturnType<typeof beginClientUrlNavigation> = null;
      await act(async () => {
        presentation = beginClientUrlNavigation(
          new URL("http://localhost/items/42"),
          new AbortController().signal,
          () => pushed,
        );
      });
      expect(text(result, "item")).toBe("item: destination/saved");
      expect(text(result, "chrome")).toBe("chrome: source/none");
      expect(window.history.state).toEqual(source);

      // What the canonical commit does: the entry is pushed, the payload
      // re-renders the group on the destination's route with the entry's
      // state, and the presentation clears.
      await act(async () => {
        window.history.replaceState(pushed, "");
        result.rerender(tree("client-route-1", pushed));
        presentation?.clear();
      });
      for (const where of ["item", "layout", "chrome"]) {
        expect(text(result, where)).toBe(`${where}: destination/saved`);
      }
      expect(Note.read()).toEqual({ text: "destination" });
      expect(window.history.state).not.toHaveProperty(Flash.__rsc_ls_key);
    });

    it("a navigation without state presents a destination with none, not the leaving entry's", async () => {
      const result = mount();
      await act(async () => {
        beginClientUrlNavigation(
          new URL("http://localhost/items/42"),
          new AbortController().signal,
          () => entry(),
        );
      });
      expect(text(result, "item")).toBe("item: none/none");
      expect(text(result, "layout")).toBe("layout: none/none");
      expect(text(result, "chrome")).toBe("chrome: source/none");
    });

    it("a same-route intent swaps nothing: every reader keeps the committed entry's state", async () => {
      const result = mount();
      await act(async () => {
        beginClientUrlNavigation(
          new URL("http://localhost/?tab=2"),
          new AbortController().signal,
          () => entry(Note({ text: "destination" })),
        );
      });
      expect(text(result, "home")).toBe("home: source/none");
      expect(text(result, "layout")).toBe("layout: source/none");
      expect(text(result, "chrome")).toBe("chrome: source/none");
    });
  });

  it("signals pending on a same-route intent without presenting loading", async () => {
    function AppLayout(): ReactNode {
      const outlet = useOutlet();
      return (
        <main data-pending={String(outlet.pending)}>{outlet.content}</main>
      );
    }

    function HomePage(): ReactNode {
      return <p>Home</p>;
    }

    // The route HAS a loading() node — the stronger pin: a same-route intent
    // (filter/search nav) must keep the current content, never swap to the
    // route's own loading, while still reporting pending to the layouts.
    const definition = clientUrls(({ layout, path, loading }) => [
      layout(AppLayout, () => [
        path("/", HomePage, () => [loading(<p>Loading home</p>)]),
      ]),
    ]);
    const result = render(
      <ClientUrlsRoot definition={definition} routeId="client-route-0" />,
    );
    const abort = new AbortController();

    const presentation: {
      current: ReturnType<typeof beginClientUrlNavigation>;
    } = { current: null };
    await act(async () => {
      presentation.current = beginClientUrlNavigation(
        new URL("http://localhost/?category=electronics"),
        abort.signal,
      );
    });

    expect(presentation.current?.routeId).toBe("client-route-0");
    expect(result.getByText("Home")).toBeDefined();
    expect(result.queryByText("Loading home")).toBeNull();
    expect(result.container.querySelector("main")?.dataset.pending).toBe(
      "true",
    );

    await act(async () => presentation.current?.clear());
    expect(result.getByText("Home")).toBeDefined();
    expect(result.container.querySelector("main")?.dataset.pending).toBe(
      "false",
    );
  });

  it("matches mount-relative patterns under the include() prefix and ignores outside paths", async () => {
    function AppLayout(): ReactNode {
      const outlet = useOutlet();
      return (
        <main data-pending={String(outlet.pending)}>{outlet.content}</main>
      );
    }

    function IndexPage(): ReactNode {
      return <p>Index</p>;
    }

    function DetailPage(): ReactNode {
      return <p>Detail</p>;
    }

    // Patterns are definition-LOCAL; the include() mount ("/catalog", read via
    // useMount) is stripped from the navigated pathname before matching.
    const definition = clientUrls(({ layout, path, loading }) => [
      layout(AppLayout, () => [
        path("/", IndexPage),
        path("/:productId", DetailPage, () => [loading(<p>Loading detail</p>)]),
      ]),
    ]);
    const result = render(
      <MountContextProvider value="/catalog">
        <ClientUrlsRoot definition={definition} routeId="client-route-0" />
      </MountContextProvider>,
    );
    const abort = new AbortController();

    // A navigation OUTSIDE the mount gets no optimistic presentation.
    let outside: ReturnType<typeof beginClientUrlNavigation> = null;
    await act(async () => {
      outside = beginClientUrlNavigation(
        new URL("http://localhost/elsewhere/espresso"),
        abort.signal,
      );
    });
    expect(outside).toBeNull();
    expect(result.container.querySelector("main")?.dataset.pending).toBe(
      "false",
    );

    // Inside the mount, the local pathname "/espresso" matches the detail
    // route and presents it.
    const presentation: {
      current: ReturnType<typeof beginClientUrlNavigation>;
    } = { current: null };
    await act(async () => {
      presentation.current = beginClientUrlNavigation(
        new URL("http://localhost/catalog/espresso"),
        abort.signal,
      );
    });
    expect(presentation.current?.routeId).toBe("client-route-1");
    // Nothing in DetailPage suspends, so the component itself presents.
    expect(result.getByText("Detail")).toBeDefined();
    expect(result.container.querySelector("main")?.dataset.pending).toBe(
      "true",
    );

    // The bare mount is the module index.
    await act(async () => presentation.current?.clear());
    let bare: ReturnType<typeof beginClientUrlNavigation> = null;
    await act(async () => {
      bare = beginClientUrlNavigation(
        new URL("http://localhost/catalog"),
        abort.signal,
      );
    });
    expect((bare as ReturnType<typeof beginClientUrlNavigation>)?.routeId).toBe(
      "client-route-0",
    );
  });

  it("treats a falsy loading node as configured destination loading", async () => {
    function AppLayout(): ReactNode {
      const outlet = useOutlet();
      return (
        <main data-pending={String(outlet.pending)}>{outlet.content}</main>
      );
    }

    function HomePage(): ReactNode {
      return <p>Home</p>;
    }

    function AccountPage(): ReactNode {
      return <p>Account</p>;
    }

    // Presence must follow the projection's hasLoading (`!== undefined`), not
    // truthiness: loading("") is a configured empty loading state, so the
    // current branch must be replaced, not retained.
    const definition = clientUrls(({ layout, path, loading }) => [
      layout(AppLayout, () => [
        path("/", HomePage),
        path("/account", AccountPage, () => [loading("")]),
      ]),
    ]);
    const result = render(
      <ClientUrlsRoot definition={definition} routeId="client-route-0" />,
    );
    const abort = new AbortController();

    await act(async () => {
      beginClientUrlNavigation(
        new URL("http://localhost/account"),
        abort.signal,
      );
    });

    expect(result.queryByText("Home")).toBeNull();
    expect(result.container.querySelector("main")?.dataset.pending).toBe(
      "true",
    );
  });
});

// The mount is the include() PATTERN (useMount() returns it). A click
// inside the group presents its destination at the click, with the mount's
// params in the frame's useParams() as after the commit.
describe("ClientUrlsRoot under a parameterized include() mount", () => {
  const ITEM_ROUTES = { index: "/", item: "/items/:itemId" } as const;

  function IndexPage(): ReactNode {
    return <p>Index</p>;
  }

  function ItemPage(): ReactNode {
    const params = useParams();
    const reverse = useReverse(ITEM_ROUTES);
    return (
      <p data-testid="item">
        {JSON.stringify(params)}|{reverse(".item", { itemId: "7" })}
      </p>
    );
  }

  const definition = clientUrls(({ path }) => [
    path("/", IndexPage, { name: "index" }),
    path("/items/:itemId", ItemPage, { name: "item" }),
  ]);

  afterEach(() => window.history.replaceState(null, "", "/"));

  async function navigate(
    mount: string,
    origin: string,
    target: string,
  ): Promise<{
    presentation: ReturnType<typeof beginClientUrlNavigation>;
    result: ReturnType<typeof render>;
  }> {
    window.history.replaceState(null, "", origin);
    const result = render(
      <MountContextProvider value={mount}>
        <ClientUrlsRoot definition={definition} routeId="client-route-0" />
      </MountContextProvider>,
    );
    let presentation: ReturnType<typeof beginClientUrlNavigation> = null;
    await act(async () => {
      presentation = beginClientUrlNavigation(
        new URL(`http://localhost${target}`),
        new AbortController().signal,
      );
    });
    return { presentation, result };
  }

  it("/:locale presents the destination with the locale in useParams()", async () => {
    const { presentation, result } = await navigate(
      "/:locale",
      "/en",
      "/en/items/42",
    );
    expect(presentation?.routeId).toBe("client-route-1");
    expect(result.getByTestId("item").textContent).toBe(
      '{"locale":"en","itemId":"42"}|/en/items/7',
    );
  });

  it("/:locale? presents with and without the prefix", async () => {
    const prefixed = await navigate("/:locale?", "/en", "/en/items/42");
    expect(prefixed.presentation?.routeId).toBe("client-route-1");
    expect(prefixed.result.getByTestId("item").textContent).toBe(
      '{"locale":"en","itemId":"42"}|/en/items/7',
    );
    cleanup();
    clearClientUrlNavigationRegistry();

    const bare = await navigate("/:locale?", "/", "/items/42");
    expect(bare.presentation?.routeId).toBe("client-route-1");
    expect(bare.result.getByTestId("item").textContent).toBe(
      '{"itemId":"42"}|/items/7',
    );
  });

  it("/:accountId/:projectId presents with both mount params", async () => {
    const { presentation, result } = await navigate(
      "/:accountId/:projectId",
      "/acme/web",
      "/acme/web/items/6",
    );
    expect(presentation?.routeId).toBe("client-route-1");
    expect(result.getByTestId("item").textContent).toBe(
      '{"accountId":"acme","projectId":"web","itemId":"6"}|/acme/web/items/7',
    );
  });

  // Another mount param value is another instance of the include: the click
  // leaves the group (a plain navigation), as the server's intercept gate
  // treats it (server-projection.ts isInGroupOrigin).
  it("a click that changes a mount param gets no frame", async () => {
    const cases: Array<[mount: string, origin: string, target: string]> = [
      ["/:locale", "/en/items/1", "/de/items/2"],
      ["/:locale?", "/en/items/1", "/items/2"],
      ["/:locale?", "/items/1", "/en/items/2"],
      ["/:accountId/:projectId", "/acme/web", "/acme/api/items/2"],
    ];
    for (const [mount, origin, target] of cases) {
      const { presentation, result } = await navigate(mount, origin, target);
      expect(presentation, `${mount}: ${origin} -> ${target}`).toBeNull();
      expect(result.getByText("Index")).toBeDefined();
      cleanup();
      clearClientUrlNavigationRegistry();
    }
  });

  // A group route that starts with a param claims URLs the server routes
  // elsewhere: `/:slug` under `/:locale?` matches a root `/login`. The server
  // ships the routes that compete (`foreign`); one that wins gets no frame.
  it("does not present a URL a competing server route wins", async () => {
    const shop = clientUrls(({ path }) => [
      path("/items/:itemId", ItemPage, { name: "item" }),
      path("/:slug", IndexPage, { name: "product" }),
    ]);
    window.history.replaceState(null, "", "/items/1");
    render(
      <MountContextProvider value="/:locale?">
        <ClientUrlsRoot
          definition={shop}
          routeId="client-route-0"
          foreign={["/login", "/:locale/about"]}
        />
      </MountContextProvider>,
    );
    const begin = async (target: string) => {
      let presentation: ReturnType<typeof beginClientUrlNavigation> = null;
      await act(async () => {
        presentation = beginClientUrlNavigation(
          new URL(`http://localhost${target}`),
          new AbortController().signal,
        );
      });
      return presentation as ReturnType<typeof beginClientUrlNavigation>;
    };
    expect(await begin("/login")).toBeNull();
    expect(await begin("/en/about")).toBeNull();
    expect((await begin("/shoe"))?.routeId).toBe("client-route-1");
  });

  it("declines a target an intercept claims, as under a literal mount", () => {
    window.history.replaceState(null, "", "/en");
    registerClientUrlGroup(definition, "/:locale", "shop", () => {});
    setActiveInterceptTargets(["shop.item"]);
    expect(
      beginClientUrlNavigation(
        new URL("http://localhost/en/items/1"),
        new AbortController().signal,
      ),
    ).toBeNull();
    expect(
      beginClientUrlNavigation(
        new URL("http://localhost/en"),
        new AbortController().signal,
      )?.routeId,
    ).toBe("client-route-0");
  });
});

describe("intercept coordination", () => {
  function Page(): null {
    return null;
  }

  it("declines the optimistic presentation for intercept-claimed targets", () => {
    const definition = clientUrls(({ path }) => [
      path("/", Page, { name: "index" }),
      path("/items/:itemId", Page, { name: "item" }),
    ]);
    const intents: Array<unknown> = [];
    registerClientUrlGroup(
      definition,
      "/client-urls-intercept",
      "clientIntercept",
      (intent) => intents.push(intent),
    );
    setActiveInterceptTargets(["clientIntercept.item"]);
    const abort = new AbortController();

    // The canonical name (namePrefix + local name) is claimed: no intent, no
    // presentation — the canonical response will commit the modal instead.
    const claimed = beginClientUrlNavigation(
      new URL("http://localhost/client-urls-intercept/items/alpha"),
      abort.signal,
    );
    expect(claimed).toBeNull();
    expect(intents).toEqual([]);

    // A non-claimed sibling route in the same group still presents.
    const allowed = beginClientUrlNavigation(
      new URL("http://localhost/client-urls-intercept"),
      abort.signal,
    );
    expect(allowed?.routeId).toBe("client-route-0");
  });

  it("clears the target set with the registry and treats missing metadata as empty", () => {
    const definition = clientUrls(({ path }) => [
      path("/items/:itemId", Page, { name: "item" }),
    ]);
    registerClientUrlGroup(definition, "/", "", () => {});
    setActiveInterceptTargets(["item"]);
    clearClientUrlNavigationRegistry();

    registerClientUrlGroup(definition, "/", "", () => {});
    setActiveInterceptTargets(undefined);
    const abort = new AbortController();
    const presentation = beginClientUrlNavigation(
      new URL("http://localhost/items/alpha"),
      abort.signal,
    );
    expect(presentation?.routeId).toBe("client-route-0");
  });
});

describe("client-declared intercept rendering", () => {
  function DetailPage(): null {
    return null;
  }

  function DetailModal(): ReactNode {
    return <p data-testid="detail-modal">Modal</p>;
  }

  const definition = clientUrls(({ path, intercept, loading }) => [
    path("/detail/:id", DetailPage, { name: "detail" }),
    intercept("@modal", ".detail", DetailModal, () => [
      loading(<p data-testid="modal-loading">Loading modal</p>),
    ]),
  ]);

  it("renders the intercept component and loading node by index", () => {
    const result = render(
      <ClientUrlsInterceptSlot definition={definition} interceptIndex={0} />,
    );
    expect(result.getByTestId("detail-modal").textContent).toBe("Modal");

    const loadingNode = ClientUrlsInterceptLoading({
      definition,
      interceptIndex: 0,
    });
    const loadingResult = render(<>{loadingNode}</>);
    expect(loadingResult.getByTestId("modal-loading")).toBeDefined();
  });

  it("throws a clear mismatch error for an unknown intercept index", () => {
    expect(() =>
      render(
        <ClientUrlsInterceptSlot definition={definition} interceptIndex={3} />,
      ),
    ).toThrow(
      "Client URL intercept mismatch: intercept index 3 was not found in the provided definition",
    );
    expect(() =>
      ClientUrlsInterceptLoading({ definition, interceptIndex: 3 }),
    ).toThrow(
      "Client URL intercept mismatch: intercept index 3 was not found in the provided definition",
    );
  });

  it("renders child and slot outlets from the group layout", () => {
    const slotSegment = {
      id: "test.slot",
      slot: "@modal",
      component: <p data-testid="group-slot">Slot</p>,
    } as unknown as import("../../types.js").ResolvedSegment;
    const result = render(
      <OutletProvider
        content={<p data-testid="group-child">Child</p>}
        parallel={[slotSegment]}
      >
        <ClientUrlsGroupLayout slotNames={["@modal"]} />
      </OutletProvider>,
    );
    expect(result.getByTestId("group-child")).toBeDefined();
    expect(result.getByTestId("group-slot")).toBeDefined();
  });
});

// The frame replaces the page before the navigation commits, and the browser
// clamps scrollY to the shorter frame; the commit's save must not read that.
// Each route here stands in for the clamp with a scrollTo in its layout
// effect, which runs after the frame's DOM is in.
describe("ClientUrlsRoot pins the left entry's scroll at the frame's swap", () => {
  function clampsTo(y: number, text: string): () => ReactNode {
    return function Clamped(): ReactNode {
      useLayoutEffect(() => window.scrollTo(0, y), []);
      return <p>{text}</p>;
    };
  }
  function Index(): ReactNode {
    return <p>Index</p>;
  }
  const definition = clientUrls(({ path }) => [
    path("/", Index),
    path("/items/:id", clampsTo(799, "Item")),
    path("/about", clampsTo(300, "About")),
  ]);
  let key = "origin";
  let disposeScroll: (() => void) | undefined;

  beforeEach(() => {
    key = "origin";
    disposeScroll = initScrollRestoration({ getKey: () => key });
  });
  afterEach(() => {
    disposeScroll?.();
    window.scrollTo(0, 0);
  });

  const navigate = async (href: string, signal = new AbortController()) => {
    let presentation: ReturnType<typeof beginClientUrlNavigation> = null;
    await act(async () => {
      presentation = beginClientUrlNavigation(new URL(href), signal.signal);
    });
    return presentation as ReturnType<typeof beginClientUrlNavigation>;
  };
  const savedOrigin = (): number | undefined => {
    saveCurrentScrollPosition();
    return getSavedScrollPosition("origin");
  };

  it("a save of the left entry while the frame shows uses the position read before the swap", async () => {
    const result = render(
      <ClientUrlsRoot definition={definition} routeId="client-route-0" />,
    );
    window.scrollTo(0, 4302);

    await navigate("http://localhost/items/7");
    expect(result.getByText("Item")).toBeDefined();
    expect(window.scrollY).toBe(799);

    expect(savedOrigin()).toBe(4302);
    // The user scrolls the frame: the left entry's position does not move.
    window.scrollTo(0, 120);
    expect(savedOrigin()).toBe(4302);
  });

  it("a frame withdrawn with no commit brings the page back where it was", async () => {
    const result = render(
      <ClientUrlsRoot definition={definition} routeId="client-route-0" />,
    );
    window.scrollTo(0, 4302);
    const abort = new AbortController();

    await navigate("http://localhost/items/7", abort);
    expect(window.scrollY).toBe(799);
    await act(async () => abort.abort());

    expect(result.getByText("Index")).toBeDefined();
    expect(window.scrollY).toBe(4302);
    // The pin is gone: the page on screen saves live again.
    window.scrollTo(0, 4000);
    expect(savedOrigin()).toBe(4000);
  });

  it("a frame that replaces a frame keeps the position read from the page", async () => {
    render(<ClientUrlsRoot definition={definition} routeId="client-route-0" />);
    window.scrollTo(0, 4302);
    const first = new AbortController();

    await navigate("http://localhost/items/7", first);
    await act(async () => {
      first.abort();
      beginClientUrlNavigation(
        new URL("http://localhost/about"),
        new AbortController().signal,
      );
    });
    expect(window.scrollY).toBe(300);

    expect(savedOrigin()).toBe(4302);
  });

  it("a same-route navigation shows no frame and pins nothing", async () => {
    const result = render(
      <ClientUrlsRoot definition={definition} routeId="client-route-1" />,
    );
    window.scrollTo(0, 4302);

    await navigate("http://localhost/items/8");
    expect(result.getByText("Item")).toBeDefined();
    window.scrollTo(0, 4400);

    expect(savedOrigin()).toBe(4400);
  });

  it("after the canonical commit nothing scrolls back: history moved and the pin is gone", async () => {
    const result = render(
      <ClientUrlsRoot definition={definition} routeId="client-route-0" />,
    );
    window.scrollTo(0, 4302);
    const presentation = await navigate("http://localhost/items/7");

    // tx.commit: the save, the push, then the tree and the intent's clear.
    expect(savedOrigin()).toBe(4302);
    key = "destination";
    ensureHistoryKey();
    window.scrollTo(0, 0);
    await act(async () => {
      result.rerender(
        <ClientUrlsRoot definition={definition} routeId="client-route-1" />,
      );
      presentation?.clear();
    });

    expect(result.getByText("Item")).toBeDefined();
    expect(window.scrollY).toBe(0);
  });
});

describe("ClientUrlsLoading", () => {
  it("returns the route loading node or null", () => {
    function HomePage(): null {
      return null;
    }

    function AboutPage(): null {
      return null;
    }

    const loading = <span>Loading home</span>;
    const definition = clientUrls(({ path, loading: useLoading }) => [
      path("/", HomePage, () => [useLoading(loading)]),
      path("/about", AboutPage),
    ]);

    expect(ClientUrlsLoading({ definition, routeId: "client-route-0" })).toBe(
      loading,
    );
    expect(
      ClientUrlsLoading({ definition, routeId: "client-route-1" }),
    ).toBeNull();
  });

  it("throws the same mismatch error for an unknown route id", () => {
    function HomePage(): null {
      return null;
    }

    const definition = clientUrls(({ path }) => [path("/", HomePage)]);

    expect(() =>
      ClientUrlsLoading({ definition, routeId: "missing-route" }),
    ).toThrow(
      'Client URL route mismatch: route id "missing-route" was not found in the provided definition',
    );
  });
});
