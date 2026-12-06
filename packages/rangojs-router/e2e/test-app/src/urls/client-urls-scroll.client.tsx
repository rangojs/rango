"use client";

import { clientUrls, useLoader } from "@rangojs/router/client";
import { ClientUrlsScrollLoader } from "./client-urls.loader.js";

// A tall list and a short detail whose loading() shows at the click: the
// frame replaces the list before the response, and the browser clamps scrollY
// to it (client-urls-scroll.tsx).
// Body: tests/shared-e2e/src/client-urls-scroll-scenario.ts.

const ROWS = Array.from({ length: 60 }, (_, i) => i + 1);

function ScrollList() {
  return (
    <ol data-testid="cuscroll-list">
      {ROWS.map((row) => (
        <li key={row} style={{ height: 120 }}>
          {`row ${row}`}
        </li>
      ))}
    </ol>
  );
}

function ScrollDetail() {
  const { data } = useLoader(ClientUrlsScrollLoader);
  return <p data-testid="cuscroll-detail">{data}</p>;
}

export default clientUrls(({ path, loader, loading }) => [
  path("/", ScrollList),
  path("/items/:id", ScrollDetail, () => [
    loader(ClientUrlsScrollLoader),
    loading(<p data-testid="cuscroll-detail-loading">loading detail</p>),
  ]),
]);
