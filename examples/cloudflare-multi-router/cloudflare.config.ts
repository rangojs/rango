import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "cloudflare-multi-router",
    entrypoint: "./src/worker.rsc.tsx",
    workersDev: true,
    compatibilityDate: "2025-10-01",
    compatibilityFlags: ["nodejs_compat", "nodejs_als"],
  },
});
