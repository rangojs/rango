import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "cloudflare-basic-nonce",
    entrypoint: "./src/worker.rsc.tsx",
    workersDev: true,
    compatibilityDate: "2025-10-01",
    compatibilityFlags: ["nodejs_compat", "nodejs_als"],
    env: {
      KV: bindings.kv({ id: "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }),
    },
  },
});
