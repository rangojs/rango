"use client";

import {
  useAction,
  useInterceptSource,
  useLoader,
  useNavigation,
  usePathname,
  useRouter,
  useSearchParams,
} from "@rangojs/router/client";
import {
  ActionStaleAddressLoader,
  ActionStaleCartDefaultLoader,
  ActionStaleCartLoader,
  ActionStaleCountLoader,
  ActionStaleFillLoader,
  ActionStalePdpStaleLoader,
  ActionStalePlainLoader,
} from "./action-stale.defs.js";
import {
  addToActionStaleCart,
  addToActionStaleCartWith,
  failActionStaleCart,
} from "./action-stale.actions.js";

// <html data-as-pending> while an action is in flight, and
// <html data-as-result> with what its call settled with: the bar is in the
// layout, which every page of the fixture keeps.
function run(call: () => Promise<unknown>): void {
  const html = document.documentElement;
  html.setAttribute("data-as-pending", "");
  html.removeAttribute("data-as-result");
  call()
    .then(
      (value) => html.setAttribute("data-as-result", String(value)),
      () => html.setAttribute("data-as-result", "error"),
    )
    .finally(() => html.removeAttribute("data-as-pending"));
}

// The add action's result as useAction() reports it: kept until its next call.
function ActionStaleActionResult() {
  const { result } = useAction(addToActionStaleCart);
  return <p data-testid="as-action-result">{String(result ?? "")}</p>;
}

// The address as usePathname() and useSearchParams() read it, a shallow
// step to the next ?step (router.push with revalidate: false: no request),
// counted from the address bar so two clicks in one task make two steps,
// and router.refresh().
function ActionStaleAddress() {
  const pathname = usePathname();
  const [searchParams] = useSearchParams();
  const router = useRouter();
  const search = searchParams.toString();
  return (
    <div>
      <p data-testid="as-address">
        {search ? `${pathname}?${search}` : pathname}
      </p>
      <button
        type="button"
        data-testid="as-step"
        onClick={() => {
          const step = Number(
            new URLSearchParams(window.location.search).get("step") ?? 0,
          );
          void router.push(`${window.location.pathname}?step=${step + 1}`, {
            revalidate: false,
          });
        }}
      >
        Next step, shallow
      </button>
      <button
        type="button"
        data-testid="as-refresh"
        onClick={() => void router.refresh()}
      >
        Refresh
      </button>
    </div>
  );
}

export function ActionStaleBar() {
  const { data: cart } = useLoader(ActionStaleCartLoader);
  const { data: plain } = useLoader(ActionStalePlainLoader);
  const { data: cartDefault } = useLoader(ActionStaleCartDefaultLoader);
  const navigation = useNavigation((nav) => nav.state);
  return (
    <div>
      <p data-testid="as-cart">{`cart:${cart.cart}`}</p>
      <p data-testid="as-cart-default">{`default:${cartDefault}`}</p>
      <p data-testid="as-navigation">{navigation}</p>
      <p data-testid="as-cart-runs">{cart.runs}</p>
      <p data-testid="as-plain">{plain}</p>
      <ActionStaleActionResult />
      <ActionStaleAddress />
      <button
        data-testid="as-add-first"
        onClick={() => run(() => addToActionStaleCart("first", 500))}
      >
        Add, write first
      </button>
      <button
        data-testid="as-add-fast"
        onClick={() => run(() => addToActionStaleCart("first", 0))}
      >
        Add, write first, no delay
      </button>
      <button
        data-testid="as-add-keep"
        onClick={() => run(() => addToActionStaleCartWith("keep"))}
      >
        Add, keep the client cache
      </button>
      <button
        data-testid="as-add-invalidate"
        onClick={() => run(() => addToActionStaleCartWith("invalidate"))}
      >
        Add, invalidate the client cache
      </button>
      <button
        data-testid="as-add-last"
        onClick={() => run(() => addToActionStaleCart("last", 800))}
      >
        Add, write last
      </button>
      <button
        data-testid="as-fail"
        onClick={() => run(() => failActionStaleCart(false, 500))}
      >
        Add, then fail
      </button>
      <button
        data-testid="as-fail-keep"
        onClick={() => run(() => failActionStaleCart(true, 500))}
      >
        Add, keep the client cache, then fail
      </button>
    </div>
  );
}

// The bare layout's add (no loaders read): <html data-as-result> holds the
// count it wrote.
export function ActionStaleBareAdd() {
  return (
    <button
      data-testid="as-bare-add"
      onClick={() => run(() => addToActionStaleCart("first", 0))}
    >
      Add, write first, no delay
    </button>
  );
}

export function ActionStaleCount() {
  const { data } = useLoader(ActionStaleCountLoader);
  return <p data-testid="as-count">{`count:${data}`}</p>;
}

// The product page's same-address loader (its rule reads the page left, so
// the layout, which the document-cached pages share, stays free of it).
export function ActionStaleAddressValue() {
  const { data } = useLoader(ActionStaleAddressLoader);
  return <p data-testid="as-cart-address">{`address:${data}`}</p>;
}

// The product page's own loader, revalidated only when its entry is stale.
export function ActionStalePdpStaleValue() {
  const { data } = useLoader(ActionStalePdpStaleLoader);
  return <p data-testid="as-pdp-stale">{`pdp:${data}`}</p>;
}

export function ActionStaleFillValue() {
  const { data } = useLoader(ActionStaleFillLoader);
  return <p data-testid="as-fill">{`fill:${data}`}</p>;
}

// Inside the item intercept: the page it was opened over as
// useInterceptSource() reports it, the ?step on screen, and a shallow move to
// another step (router.replace with revalidate: false: no request).
export function ActionStaleModalControls() {
  const source = useInterceptSource();
  const [searchParams] = useSearchParams();
  const router = useRouter();
  return (
    <div>
      <p data-testid="as-modal-source">{source ?? "none"}</p>
      <p data-testid="as-modal-step">{searchParams.get("step") ?? "none"}</p>
      <button
        type="button"
        data-testid="as-modal-shallow"
        onClick={() =>
          void router.replace(`${window.location.pathname}?step=shallow`, {
            revalidate: false,
          })
        }
      >
        Next step, shallow
      </button>
    </div>
  );
}
