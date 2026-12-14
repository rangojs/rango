import path from "node:path";

/** Where `@cloudflare/vite-plugin` writes an app's production build. */
export interface CloudflareOutput {
  /** The Worker's folder; holds `rsc` and `client`. */
  readonly root: string;
  /** The Worker bundle (the rsc environment). */
  readonly rsc: string;
  /** The ssr environment, nested in the Worker bundle. */
  readonly ssr: string;
  /** The static assets served next to the Worker (the client environment). */
  readonly client: string;
}

/**
 * Resolve the build output of a Cloudflare app. The plugin owns this layout
 * and gives the app no option to change it; every app here has a single
 * Worker, which the plugin names `default` whatever its deployed name is.
 */
export function cloudflareOutput(appDir: string): CloudflareOutput {
  const root = path.join(
    appDir,
    ".cloudflare",
    "output",
    "v1",
    "workers",
    "default",
  );
  const rsc = path.join(root, "bundle");
  return {
    root,
    rsc,
    ssr: path.join(rsc, "ssr"),
    client: path.join(root, "assets"),
  };
}
