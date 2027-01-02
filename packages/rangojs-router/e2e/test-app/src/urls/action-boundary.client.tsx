"use client";

import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ErrorBoundary,
  useAction,
  useBeforeReload,
  useLoader,
  useNavigation,
} from "@rangojs/router/client";
import {
  ActionBoundaryCartLoader,
  ActionBoundaryNoteLoader,
} from "./action-boundary.defs.js";
import {
  addToActionBoundaryCart,
  failActionBoundaryCart,
  failLateActionBoundaryCart,
  failSlowActionBoundaryCart,
  rejectActionBoundaryForm,
  slowActionBoundaryAction,
  slowActionBoundaryNote,
} from "./action-boundary.actions.js";

// <html data-ab-result> holds what the last call settled with.
async function run(call: () => Promise<unknown>): Promise<void> {
  const html = document.documentElement;
  html.removeAttribute("data-ab-result");
  try {
    html.setAttribute("data-ab-result", String(await call()));
  } catch {
    html.setAttribute("data-ab-result", "error");
  }
}

/**
 * The layout's cart count, the fail action's error as useAction() reports
 * it (kept until the action's next call), and useNavigation().
 */
export function ActionBoundaryBar() {
  const { data: cart } = useLoader(ActionBoundaryCartLoader);
  const { data: note } = useLoader(ActionBoundaryNoteLoader);
  const { error } = useAction(failActionBoundaryCart);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (error != null) setFailed(true);
  }, [error]);
  const { state: navState } = useNavigation();
  const { error: lateError } = useAction(failLateActionBoundaryCart);
  const [lateFailed, setLateFailed] = useState(false);
  useEffect(() => {
    if (lateError != null) setLateFailed(true);
  }, [lateError]);
  return (
    <div>
      <p data-testid="ab-cart">{`cart:${cart}`}</p>
      <p data-testid="ab-note">{`note:${note}`}</p>
      <p data-testid="ab-action-error">{failed ? "error" : ""}</p>
      <p data-testid="ab-late-error">{lateFailed ? "error" : ""}</p>
      <p data-testid="ab-nav-state">{navState}</p>
    </div>
  );
}

export function ActionBoundaryControls() {
  return (
    <div>
      <button
        data-testid="ab-add"
        onClick={() => void run(() => addToActionBoundaryCart())}
      >
        Add
      </button>
      <button
        data-testid="ab-fail"
        onClick={() => void run(() => failActionBoundaryCart())}
      >
        Add, then fail
      </button>
      <button
        data-testid="ab-fail-late"
        onClick={() => void run(() => failLateActionBoundaryCart())}
      >
        Add, then fail late
      </button>
      <button
        data-testid="ab-fail-slow"
        onClick={() => void run(() => failSlowActionBoundaryCart())}
      >
        Add, then fail slow
      </button>
      <button
        data-testid="ab-reject"
        onClick={() => void run(() => rejectActionBoundaryForm())}
      >
        Reject
      </button>
    </div>
  );
}

/**
 * Actions the test loses on the network (action-lost-scenario.ts), one button
 * per way to call one, beside a typed draft.
 */
export function ActionLostControls() {
  const [draft, setDraft] = useState("");
  const [message, setMessage] = useState("");
  async function save() {
    try {
      await addToActionBoundaryCart();
    } catch (error) {
      setMessage(`not confirmed: ${(error as Error).name}`);
    }
  }
  return (
    <div data-testid="ab-lost">
      <input
        data-testid="ab-lost-draft"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button data-testid="ab-lost-caught" onClick={() => void save()}>
        Caught
      </button>
      <p data-testid="ab-lost-message">{message}</p>
      <button
        data-testid="ab-lost-void"
        onClick={() => void addToActionBoundaryCart()}
      >
        Not handled
      </button>
      <button
        data-testid="ab-lost-transition"
        onClick={() =>
          startTransition(async () => {
            await addToActionBoundaryCart();
          })
        }
      >
        Not handled, in a transition
      </button>
      <ErrorBoundary fallback={<p data-testid="ab-lost-form-failed">failed</p>}>
        <ActionLostForm />
      </ErrorBoundary>
    </div>
  );
}

function ActionLostForm() {
  const [, save] = useActionState(addToActionBoundaryCart, 0);
  return (
    <form action={save}>
      <button data-testid="ab-lost-form">Form</button>
    </form>
  );
}

const KEPT_DRAFT = "ab-kept-draft";

/**
 * A draft the page keeps over the reload of a page older than the server
 * (before-reload-scenario.ts): stored right before the reload, put back by
 * the next document, which says whether the save was lost.
 */
export function KeptDraft() {
  const draft = useRef<HTMLInputElement>(null);
  const [notSaved, setNotSaved] = useState(false);
  const [, save] = useActionState(addToActionBoundaryCart, 0);
  useBeforeReload(({ url, cause }) => {
    sessionStorage.setItem(
      KEPT_DRAFT,
      JSON.stringify({ draft: draft.current!.value, url, cause }),
    );
  });
  useEffect(() => {
    const kept = sessionStorage.getItem(KEPT_DRAFT);
    if (!kept) return;
    sessionStorage.removeItem(KEPT_DRAFT);
    const record = JSON.parse(kept);
    draft.current!.value = record.draft;
    setNotSaved(record.cause === "action");
  }, []);
  return (
    <form action={save} onSubmit={() => setNotSaved(false)}>
      <input ref={draft} data-testid="ab-kept-draft" />
      <p data-testid="ab-kept-notice">{notSaved ? "Nothing was saved." : ""}</p>
    </form>
  );
}

/** The slow action's useAction() state on the page the user moved to. */
export function ActionBoundarySlowControls() {
  const { state, result, error } = useAction(slowActionBoundaryAction);
  return (
    <div>
      <button
        data-testid="ab-slow"
        onClick={() => void run(() => slowActionBoundaryAction())}
      >
        Slow
      </button>
      <p data-testid="ab-slow-state">{state}</p>
      <p data-testid="ab-slow-result">{result == null ? "" : String(result)}</p>
      <p data-testid="ab-slow-error">{error != null ? "error" : ""}</p>
      <button
        data-testid="ab-slow-note"
        onClick={() => void run(() => slowActionBoundaryNote())}
      >
        Slow note
      </button>
    </div>
  );
}
