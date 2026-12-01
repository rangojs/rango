"use client";

import { memo, useLayoutEffect, type ReactNode } from "react";
import {
  Link,
  useHandle,
  useInterceptSource,
  useLoader,
  usePathname,
} from "@rangojs/router/client";
import type { LoaderDefinition } from "@rangojs/router";
import {
  interceptHeldAction,
  interceptHeldRedirectAction,
} from "./intercept-held.actions.js";
import {
  InterceptHeldCrumbs,
  InterceptHeldListLoader,
  InterceptHeldLoader,
  InterceptHeldPushLoader,
  InterceptPushLoader,
  InterceptRerunLoader,
} from "./intercept-held.defs.js";

// useInterceptSource probes (intercept-history-scenario): the address of the
// page under the open intercept, and a log of every commit of the layout's
// chrome as "<pathname> <source>", so a spec can tell that no frame showed
// the intercept's URL without its source page, or the reverse.
// SourceCommits counts the commits of a reader of the hook alone.
const SourceCommits = memo(function InterceptHeldSourceCommits() {
  const source = useInterceptSource();
  useLayoutEffect(() => {
    const w = window as unknown as { __IH_SOURCE_COMMITS__?: number };
    w.__IH_SOURCE_COMMITS__ = (w.__IH_SOURCE_COMMITS__ ?? 0) + 1;
  });
  return <span data-testid="ih-intercept-source">{source ?? "none"}</span>;
});

export function InterceptHeldSourceProbe() {
  const pathname = usePathname();
  const source = useInterceptSource();
  useLayoutEffect(() => {
    const w = window as unknown as { __IH_SOURCE_FRAMES__?: string[] };
    (w.__IH_SOURCE_FRAMES__ ??= []).push(`${pathname} ${source ?? "none"}`);
  });
  return <SourceCommits />;
}

export function InterceptHeldCrumbsBar() {
  const crumbs = useHandle(InterceptHeldCrumbs) ?? [];
  return (
    <ul data-testid="ih-crumbs">
      {crumbs.map((crumb, index) => (
        <li key={index} data-testid="ih-crumb">
          {crumb}
        </li>
      ))}
    </ul>
  );
}

function Dialog({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <div role="dialog" data-testid={testId}>
      {children}
    </div>
  );
}

function ActionButton() {
  return (
    <button
      data-testid="ih-modal-action"
      onClick={() => void interceptHeldAction()}
    >
      Call action
    </button>
  );
}

// On the index page: an action that redirects to an intercepted route.
export function InterceptHeldRedirectButton() {
  return (
    <button
      data-testid="ih-redirect-to-intercept"
      onClick={() => void interceptHeldRedirectAction()}
    >
      Redirect to an intercepted route
    </button>
  );
}

export function InterceptHeldLoaderModal({
  id,
  renders,
  loader,
}: {
  id: string;
  renders: number;
  loader: LoaderDefinition<{ runs: number }>;
}) {
  const { data } = useLoader(loader);
  return (
    <Dialog testId="ih-modal">
      <p data-testid="ih-modal-id">{id}</p>
      <p data-testid="ih-modal-renders">{renders}</p>
      <p data-testid="ih-modal-runs">{data.runs}</p>
      <ActionButton />
    </Dialog>
  );
}

// One held loader and one following the default: the server re-runs the
// second, the browser merges it into the aggregate it holds.
export function InterceptHeldMixedModal({
  id,
  renders,
}: {
  id: string;
  renders: number;
}) {
  const held = useLoader(InterceptHeldLoader);
  const rerun = useLoader(InterceptRerunLoader);
  return (
    <Dialog testId="ih-modal">
      <p data-testid="ih-modal-id">{id}</p>
      <p data-testid="ih-modal-renders">{renders}</p>
      <p data-testid="ih-modal-runs">{held.data.runs}</p>
      <p data-testid="ih-modal-rerun-runs">{rerun.data.runs}</p>
      <ActionButton />
      {/* Another intercepted route whose modal reads the held loader. */}
      <Link
        to="/intercept-held/loader/1"
        prefetch="none"
        data-testid="ih-modal-to-loader"
      >
        Open the held-loader modal
      </Link>
    </Dialog>
  );
}

export function InterceptPushModal({ id }: { id: string }) {
  const { data } = useLoader(InterceptPushLoader);
  return (
    <Dialog testId="ih-push-modal">
      <p data-testid="ih-push-modal-id">{data.id ?? id}</p>
    </Dialog>
  );
}

export function InterceptHeldPushModal({
  id,
  renders,
}: {
  id: string;
  renders: number;
}) {
  const { data } = useLoader(InterceptHeldPushLoader);
  return (
    <Dialog testId="ih-held-push-modal">
      <p data-testid="ih-held-push-modal-id">{data.id ?? id}</p>
      <p data-testid="ih-held-push-renders">{renders}</p>
      <ActionButton />
    </Dialog>
  );
}

// The /list/:id page's loader data, read in the browser: a held loader
// segment keeps the data of the page it was resolved for.
export function InterceptHeldListData() {
  const { data } = useLoader(InterceptHeldListLoader);
  return <p data-testid="ih-list-data">{data.id}</p>;
}
