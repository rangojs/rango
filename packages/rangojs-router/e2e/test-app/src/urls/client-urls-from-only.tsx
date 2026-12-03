"use client";

import { clientUrls, Link, useLoader, useOutlet } from "@rangojs/router/client";
import { ClientFromOnlyReviewLoader } from "./client-urls-from-only.loader.js";

// A group whose review route a server intercept targets (urls.tsx) with a
// when() that reads only `from`: it opens over the chat page and rejects
// every other page. Body: tests/shared-e2e/src/client-urls-from-only-scenario.ts.

function FromOnlyLayout() {
  const { content, pending } = useOutlet();
  return (
    <section data-testid="cfo-layout" data-pending={String(pending)}>
      {content}
    </section>
  );
}

function FromOnlyChat() {
  return (
    <div data-testid="cfo-chat">
      <Link
        to="/client-urls-from-only/review/alpha"
        prefetch="none"
        data-testid="cfo-chat-to-review"
      >
        Review
      </Link>
    </div>
  );
}

function FromOnlyElsewhere() {
  return (
    <div data-testid="cfo-elsewhere">
      <Link
        to="/client-urls-from-only/review/alpha"
        prefetch="none"
        data-testid="cfo-elsewhere-to-review"
      >
        Review
      </Link>
    </div>
  );
}

function FromOnlyReview() {
  const { data } = useLoader(ClientFromOnlyReviewLoader);
  return <article data-testid="cfo-review">{data}</article>;
}

export default clientUrls(({ layout, path, loader, loading }) => [
  layout(FromOnlyLayout, () => [
    path("/", FromOnlyChat, { name: "chat" }),
    path("/elsewhere", FromOnlyElsewhere, { name: "elsewhere" }),
    path("/review/:itemId", FromOnlyReview, { name: "review" }, () => [
      loader(ClientFromOnlyReviewLoader),
      loading(<p data-testid="cfo-review-loading">loading review</p>),
    ]),
  ]),
]);
