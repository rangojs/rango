// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useBeforeReload, type BeforeReloadEvent } from "../../client.js";
import { createNavigationClient } from "../../browser/navigation-client.js";
import { registerNavigationStore } from "../../browser/navigation-store-handle.js";
import { createServerActionBridge } from "../../browser/server-action-bridge.js";
import { renderRoute } from "../dom.entry.js";

// Consumer contract (skills/server-actions, "The page is older than the
// server"): useBeforeReload runs right before the router reloads a page a
// deploy left behind, once for a reload, and `cause: "action"` means the
// action did not run. Which reloads say they are one is pinned by
// version-mismatch-reload.rsc-test.tsx; the browser proof is
// e2e/before-reload.test.ts in the router test-app and tests/cloudflare-basic.

/** Where the server sends the browser: this origin, or the reload is blocked. */
const HERE = `${window.location.origin}/post`;
const NEXT = `${window.location.origin}/next`;

const DRAFT = "draft:post";

/** The skill's example: keeps the draft, puts it back, says what happened. */
function DraftForm(): ReactNode {
  const title = useRef<HTMLInputElement>(null);
  const [notSaved, setNotSaved] = useState(false);
  useBeforeReload(({ cause }) => {
    sessionStorage.setItem(
      DRAFT,
      JSON.stringify({
        title: title.current!.value,
        notSaved: cause === "action",
      }),
    );
  });
  useEffect(() => {
    const kept = sessionStorage.getItem(DRAFT);
    if (!kept) return;
    sessionStorage.removeItem(DRAFT);
    const draft = JSON.parse(kept);
    title.current!.value = draft.title;
    setNotSaved(draft.notSaved);
  }, []);
  return (
    <form
      data-testid="form"
      onSubmit={(event) => {
        event.preventDefault();
        setNotSaved(false);
      }}
    >
      <input ref={title} data-testid="title" />
      {notSaved && <p role="alert">The site was updated. Save again.</p>}
    </form>
  );
}

beforeEach(() => sessionStorage.clear());

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("renderRoute: router.beforeReload() and useBeforeReload()", () => {
  const render = () =>
    renderRoute([{ path: "/post", Component: DraftForm }], {
      request: "/post",
    });

  it("keeps what is typed at that moment, and the next document puts it back", async () => {
    const first = await render();
    const input = first.getByTestId("title");
    fireEvent.change(input, { target: { value: "A" } });
    fireEvent.change(input, { target: { value: "A long title" } });
    first.router.beforeReload({ cause: "action" });
    first.unmount();

    const next = await render();
    expect(next.getByTestId("title")).toHaveProperty("value", "A long title");
    expect(next.getByRole("alert").textContent).toContain("Save again.");

    fireEvent.submit(next.getByTestId("form"));
    expect(next.queryByRole("alert")).toBeNull();
  });

  it("reads the state of the latest render", async () => {
    const seen: string[] = [];
    const { router, getByTestId } = await renderRoute(
      [
        {
          path: "/post",
          Component: () => {
            const [title, setTitle] = useState("");
            useBeforeReload(() => seen.push(title));
            return (
              <input
                data-testid="title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            );
          },
        },
      ],
      { request: "/post" },
    );
    const input = getByTestId("title");
    fireEvent.change(input, { target: { value: "A" } });
    fireEvent.change(input, { target: { value: "A long title" } });
    router.beforeReload({ cause: "action" });
    expect(seen).toEqual(["A long title"]);
  });

  it("tells a navigation from an action, and the address about to load", async () => {
    const events: BeforeReloadEvent[] = [];
    const { router } = await renderRoute(
      [
        {
          path: "/post",
          Component: () => {
            useBeforeReload((event) => events.push(event));
            return null;
          },
        },
      ],
      { request: "/post" },
    );
    router.beforeReload({ cause: "navigation", url: "/next?tab=2#end" });
    router.beforeReload({ cause: "action" });
    expect(events).toEqual([
      { cause: "navigation", url: "http://localhost/next?tab=2" },
      { cause: "action", url: "http://localhost/post" },
    ]);
  });

  it("runs for each mounted component, also when they share one callback", async () => {
    const saveAll = vi.fn();
    function Field(): ReactNode {
      useBeforeReload(saveAll);
      return null;
    }
    function Page(): ReactNode {
      const [both, setBoth] = useState(true);
      return (
        <>
          <Field />
          {both && <Field />}
          <button data-testid="close" onClick={() => setBoth(false)} />
        </>
      );
    }
    const { router, getByTestId } = await renderRoute(
      [{ path: "/post", Component: Page }],
      { request: "/post" },
    );
    router.beforeReload({ cause: "action" });
    expect(saveAll).toHaveBeenCalledTimes(2);

    fireEvent.click(getByTestId("close"));
    router.beforeReload({ cause: "action" });
    expect(saveAll).toHaveBeenCalledTimes(3);
  });

  it("runs once when the callback re-renders its component at once", async () => {
    const run = vi.fn();
    function Page(): ReactNode {
      const [leaving, setLeaving] = useState(0);
      // An inline callback: a new function each render.
      useBeforeReload(() => {
        run();
        if (run.mock.calls.length < 5)
          flushSync(() => setLeaving((n) => n + 1));
      });
      return <p data-testid="leaving">{leaving}</p>;
    }
    const { router, getByTestId } = await renderRoute(
      [{ path: "/post", Component: Page }],
      { request: "/post" },
    );
    router.beforeReload({ cause: "action" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(getByTestId("leaving").textContent).toBe("1");
  });

  it("stops with its component", async () => {
    const run = vi.fn();
    const { router, unmount } = await renderRoute(
      [
        {
          path: "/post",
          Component: () => {
            useBeforeReload(run);
            return null;
          },
        },
      ],
      { request: "/post" },
    );
    unmount();
    router.beforeReload({ cause: "action" });
    expect(run).not.toHaveBeenCalled();
  });
});

/**
 * The real action bridge and navigation client over a fetch the test answers,
 * on renderRoute's store. `log` holds the callbacks and the document loads in
 * the order they happen.
 */
describe("useBeforeReload over the real clients", () => {
  let log: string[];
  /** Answers the oldest open request. */
  let answer: (headers: Record<string, string>) => Promise<void>;
  let sendAction: () => Promise<void>;
  let sendNavigation: () => Promise<void>;
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  const MISMATCH = {
    "X-RSC-Reload": HERE,
    "X-RSC-Version-Mismatch": "1",
  };

  async function mount(...callbacks: Array<(e: BeforeReloadEvent) => void>) {
    log = [];
    const open: Array<(response: Response) => void> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => open.push(resolve))),
    );
    answer = (headers) =>
      act(async () => {
        open.shift()!(new Response(null, { headers }));
        await flush();
      });

    const Reader = ({ run }: { run: (e: BeforeReloadEvent) => void }) => {
      useBeforeReload(run);
      return null;
    };
    const { router } = await renderRoute(
      [
        {
          path: "/post",
          Component: () =>
            callbacks.map((run, i) => <Reader key={i} run={run} />),
        },
      ],
      { request: "/post" },
    );
    vi.spyOn(window.location, "href", "set").mockImplementation((url) => {
      log.push(`load ${url}`);
    });

    const { store, eventController } = router;
    registerNavigationStore(store);
    const never = (response: Promise<Response>) => response as never;
    let callServer!: (id: string, args: unknown[]) => Promise<unknown>;
    createServerActionBridge({
      store,
      eventController,
      client: {} as never,
      deps: {
        createTemporaryReferenceSet: () => ({}),
        encodeReply: async () => "",
        createFromFetch: never,
        setServerCallback: (callback: typeof callServer) => {
          callServer = callback;
        },
      } as never,
      onUpdate: () => {},
      renderSegments: (() => null) as never,
    }).register();
    const client = createNavigationClient({ createFromFetch: never } as never);
    sendAction = () => {
      void callServer("src/post.ts#save", []).catch(() => {});
      return flush();
    };
    sendNavigation = () => {
      void client
        .fetchPartial({
          targetUrl: "/next",
          previousUrl: "/post",
          segmentIds: [],
        })
        .catch(() => {});
      return flush();
    };
  }

  const told = ({ cause, url }: BeforeReloadEvent) =>
    void log.push(`${cause} ${url}`);

  it("runs before the document is sent away, for a navigation and for an action", async () => {
    await mount(told);
    await sendNavigation();
    await answer({ ...MISMATCH, "X-RSC-Reload": NEXT });
    await sendAction();
    await answer(MISMATCH);
    expect(log).toEqual([
      `navigation ${NEXT}`,
      `load ${NEXT}`,
      `action ${HERE}`,
      `load ${HERE}`,
    ]);
  });

  it("stays silent for a request that was already out when the page was told", async () => {
    await mount(told);
    await sendAction();
    await sendNavigation();
    await answer(MISMATCH);
    await answer({ ...MISMATCH, "X-RSC-Reload": NEXT });
    expect(log).toEqual([`action ${HERE}`, `load ${HERE}`, `load ${NEXT}`]);
  });

  it("runs again for a request sent after a reload that left the page here", async () => {
    await mount(told);
    for (let i = 0; i < 2; i++) {
      await sendAction();
      await answer(MISMATCH);
    }
    expect(log).toEqual([
      `action ${HERE}`,
      `load ${HERE}`,
      `action ${HERE}`,
      `load ${HERE}`,
    ]);
  });

  it("tells of a lost action also when a navigation's answer came first", async () => {
    await mount(told);
    await sendNavigation();
    await sendAction();
    await sendAction();
    await answer({ ...MISMATCH, "X-RSC-Reload": NEXT });
    await answer(MISMATCH);
    await answer(MISMATCH);
    expect(log).toEqual([
      `navigation ${NEXT}`,
      `load ${NEXT}`,
      `action ${HERE}`,
      `load ${HERE}`,
      `load ${HERE}`,
    ]);
  });

  it("keeps saying an action was lost to a navigation sent after it, until the next action", async () => {
    await mount(told);
    await sendAction();
    await answer(MISMATCH);
    await sendNavigation();
    await answer({ ...MISMATCH, "X-RSC-Reload": NEXT });
    // An action that an older server still ran: the save went through.
    await sendAction();
    await answer({ "X-RSC-Redirect": HERE });
    await sendNavigation();
    await answer({ ...MISMATCH, "X-RSC-Reload": NEXT });
    expect(log.filter((entry) => !entry.startsWith("load"))).toEqual([
      `action ${HERE}`,
      `action ${NEXT}`,
      `navigation ${NEXT}`,
    ]);
  });

  it("a callback that throws is reported, and stops neither the others nor the reload", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const quota = new Error("QuotaExceededError");
    await mount(() => {
      throw quota;
    }, told);
    await sendAction();
    await answer(MISMATCH);
    expect(log).toEqual([`action ${HERE}`, `load ${HERE}`]);
    expect(error).toHaveBeenCalledWith(expect.any(String), quota);
  });

  it("a reload for another reason (an action that ran, a response route) loads without a word", async () => {
    await mount(told);
    await sendAction();
    await answer({ "X-RSC-Reload": HERE });
    expect(log).toEqual([`load ${HERE}`]);
  });

  it("a reload to another origin is blocked, and nobody is told", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await mount(told);
    await sendNavigation();
    await answer({ ...MISMATCH, "X-RSC-Reload": "https://evil.test/" });
    expect(log).toEqual([]);
  });
});
