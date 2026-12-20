// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { ErrorBoundary, useAction } from "../../client.js";
import { createServerActionBridge } from "../../browser/server-action-bridge.js";
import { renderRoute } from "../dom.entry.js";

// Consumer contract (skills/server-actions, "A lost connection"): an action
// lost on the network rejects its call, and the page stays for whoever
// handles the error. The router's Connection Error screen replaces the page
// only for an error nobody handled.
//
// renderRoute runs no server action (its fidelity contract), so the real
// server-action bridge is put on router.store and router.eventController,
// over a fetch that fails. happy-dom reports no unhandled rejection, so the
// test reports it as the browser does. The browser proof is
// e2e/action-lost.test.ts in the router test-app and tests/cloudflare-basic.

const SAVE = "src/comments.ts#saveComment";
let callServer: (id: string, args: unknown[]) => Promise<unknown>;
const saveComment = Object.assign((text: string) => callServer(SAVE, [text]), {
  $$id: SAVE,
});

/** What the component's call rejected with. */
let thrown: unknown;

function CommentBox({ onError }: { onError: "message" | "none" }): ReactNode {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const tracked = useAction(saveComment, (s) => s.error as Error | null);
  async function save() {
    try {
      await saveComment(text);
    } catch (e) {
      thrown = e;
      if (onError === "message") setError("not confirmed");
    }
  }
  return (
    <div data-testid="page">
      <textarea
        data-testid="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button data-testid="save" onClick={() => void save()} />
      <p data-testid="error">{error}</p>
      <p data-testid="tracked">{tracked?.name ?? ""}</p>
      <ErrorBoundary fallback={<p data-testid="form-failed">form failed</p>}>
        <form action={saveComment as unknown as (data: FormData) => void}>
          <button data-testid="submit" />
        </form>
      </ErrorBoundary>
    </div>
  );
}

async function render(onError: "message" | "none") {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }),
  );
  const result = await renderRoute(
    [{ path: "/post", Component: () => <CommentBox onError={onError} /> }],
    { request: "/post" },
  );
  const { store, eventController } = result.router;
  createServerActionBridge({
    store,
    eventController,
    client: {} as never,
    deps: {
      createTemporaryReferenceSet: () => ({}),
      encodeReply: async () => "",
      createFromFetch: (response: Promise<Response>) => response,
      setServerCallback: (callback: typeof callServer) => {
        callServer = callback;
      },
    } as never,
    onUpdate: (update) => store.emitUpdate(update),
    renderSegments: (() => null) as never,
  }).register();
  fireEvent.change(result.getByTestId("text"), {
    target: { value: "a long comment" },
  });
  return result;
}

const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 150)));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("renderRoute: an action lost on the network", () => {
  it("caught: the page stays with the typed text and the component's own message, and useAction() has the error", async () => {
    const { getByTestId, queryByText } = await render("message");
    const page = getByTestId("page");

    await act(async () => fireEvent.click(getByTestId("save")));
    await settle();

    expect(getByTestId("page")).toBe(page);
    expect(getByTestId("text")).toHaveProperty("value", "a long comment");
    expect(getByTestId("error").textContent).toBe("not confirmed");
    expect(getByTestId("tracked").textContent).toBe("NetworkError");
    expect(queryByText("Connection Error")).toBeNull();
  });

  it("not handled: the Connection Error screen replaces the page", async () => {
    const { getByTestId, queryByTestId, queryByText } = await render("none");
    await act(async () => fireEvent.click(getByTestId("save")));
    await settle();
    await act(async () => {
      window.dispatchEvent(
        Object.assign(new Event("unhandledrejection"), { reason: thrown }),
      );
    });

    await waitFor(() => expect(queryByText("Connection Error")).not.toBeNull());
    expect(queryByTestId("page")).toBeNull();
  });

  it("from a form action: the nearest ErrorBoundary shows it, and the page outside stays", async () => {
    const { getByTestId, queryByText } = await render("message");
    const page = getByTestId("page");

    await act(async () => fireEvent.click(getByTestId("submit")));
    await waitFor(() =>
      expect(getByTestId("form-failed").textContent).toBe("form failed"),
    );
    await settle();

    expect(getByTestId("page")).toBe(page);
    expect(getByTestId("text")).toHaveProperty("value", "a long comment");
    expect(queryByText("Connection Error")).toBeNull();
  });
});
