import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "cache-version-fixture",
    entrypoint: "./src/worker.rsc.tsx",
    workersDev: true,
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat", "nodejs_als"],
    env: {
      KV: bindings.kv({ id: "cacheversionfixture0000000000000" }),
    },
  },
});
