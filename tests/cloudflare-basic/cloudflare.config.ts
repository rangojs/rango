import { bindings, defineConfig } from "cf/config";

// wrangler.json next to this file declares the same bindings for
// rango({ buildEnv: "auto" }), whose getPlatformProxy() reads no other format.
// Change both together, except the compatibility date: the runtime of the
// installed wrangler rejects dates newer than itself.
export default defineConfig({
  worker: {
    name: "cloudflare-basic",
    entrypoint: "./src/worker.rsc.tsx",
    workersDev: true,
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat", "nodejs_als"],
    env: {
      KV: bindings.kv({ id: "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }),
      PRERENDER_KV: bindings.kv({ id: "0f1e2d3c4b5a69788796a5b4c3d2e1f0" }),
    },
  },
});
