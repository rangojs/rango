import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "rango-docs",
    entrypoint: "./src/worker.rsc.tsx",
    workersDev: false,
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat", "nodejs_als"],
    domains: ["rangojs.dev"],
    env: {
      SITE_URL: bindings.text("https://rangojs.dev"),
      CF_VERSION_METADATA: bindings.versionMetadata(),
    },
  },
});
