# Streaming, preview, and deployment

Keeping responses streamed through a custom Worker entry, choosing local
tooling, route-owned CORS, deploying the built Worker, and isolating
dev/preview differences.

## Contents

- [Keep streamed responses intact](#keep-streamed-responses-intact)
- [Use Vite for local RSC work](#use-vite-for-local-rsc-work)
- [Handle route-owned CORS](#handle-route-owned-cors)
- [Deploy the built Worker](#deploy-the-built-worker)
- [Debug a dev-preview difference](#debug-a-dev-preview-difference)

## Keep streamed responses intact

Anything that awaits the full Rango response body removes streaming:

```typescript
// Wrong: drains the stream.
const response = await router.fetch(request, { env, ctx });
const html = await response.text();
return new Response(rewrite(html), response);

// Correct: preserve the body stream while changing headers.
const response = await router.fetch(request, { env, ctx });
const headers = new Headers(response.headers);
headers.set("X-App", "worker");
return new Response(response.body, {
  status: response.status,
  statusText: response.statusText,
  headers,
});
```

Keep buffering on a legacy proxy branch if it is required there, but never run
it on the `router.fetch()` branch.

## Use Vite for local RSC work

Use `vite dev` and `vite preview`. The Cloudflare Vite plugin runs the Worker
inside Miniflare/workerd with the same binding shape as deployment.

Avoid diagnosing streaming with `wrangler dev`: local gzip compression can
buffer the response. If that tool is unavoidable, compare
`Accept-Encoding: identity` and `Accept-Encoding: gzip` before blaming the
router. Deployed Cloudflare compression streams.

Verify first-byte behavior directly:

```bash
curl --no-buffer --raw -H 'Accept-Encoding: identity' http://localhost:5173/slow
```

## Handle route-owned CORS

Vite's CORS middleware answers preflight `OPTIONS` before the Worker in both
`vite dev` and `vite preview` by default. A preview preflight therefore does not
prove that the deployed route's own `OPTIONS` branch works.

When the Worker must own exact CORS headers, disable the outer Vite CORS layer
in both modes:

```typescript
export default defineConfig({
  server: { cors: false },
  preview: { cors: false },
  // plugins...
});
```

Assert the full CORS set on a real non-preflight response as well as the route's
`OPTIONS` response. Keep a deployed smoke check for the final edge behavior.

## Deploy the built Worker

`vite build` writes everything a deploy needs under
`.cloudflare/output/v1/workers/default`: the Worker in `bundle/`, the client
assets in `assets/`, and the Worker's settings from `cloudflare.config.ts`.

```bash
pnpm exec cf deploy            # runs vite build (not your build script), then uploads its output
pnpm exec cf deploy --prebuilt # uploads the output of the last build
pnpm exec cf deploy --dry-run  # builds and checks, uploads nothing
```

With `@cloudflare/vite-plugin` 1 the output is in `dist/`, and you deploy the
config the build generates: `wrangler deploy -c dist/rsc/wrangler.json`, or a
plain `wrangler deploy` right after the build. Never deploy the source `main`:
Wrangler's bundler cannot reconstruct Rango's Vite virtual modules.

Before deployment:

- replace placeholder D1/KV IDs;
- apply remote D1 migrations;
- declare each secret in `cloudflare.config.ts` and set its production value with
  `cf workers secrets update`;
- run the preview parity suite against a fresh build;
- confirm no server-only secret appears in the client assets
  (`.cloudflare/output/v1/workers/default/assets`);
- smoke-test streaming and redirects on the deployed edge.

## Debug a dev-preview difference

1. Build immediately before preview; stale build output invalidates the test.
2. Compare the actual `.dev.vars`/bindings visible in each mode.
3. Send `Accept: text/html` or no `Accept` for a document request; send
   `Accept: text/x-component` only when testing Flight.
4. Disable automatic redirect following when inspecting a 3xx.
5. Test the target URL first on a fresh preview process, then after the redirect.
6. Capture both curl timing and the Worker's request log. A request absent from
   the Worker log is stuck in the outer Vite/Cloudflare layer.
7. Reduce the case to one route before assigning ownership to Rango, Vite, or
   the Cloudflare plugin.
