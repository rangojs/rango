import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "cloudflare-stress-demo",
    entrypoint: "./src/worker.rsc.tsx",
    workersDev: true,
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat", "nodejs_als"],
    observability: {
      headSamplingRate: 1,
      logs: { enabled: true, invocationLogs: true },
      traces: { enabled: false },
    },
  },
});
