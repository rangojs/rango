import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { postprocessBundle } from "../discovery/bundle-postprocess.js";
import {
  createClientUrlRevalidateIndex,
  type DiscoveryState,
} from "../discovery/state.js";
import { stageBuildAssetModule } from "../utils/prerender-utils.js";

function createMinimalState(
  projectRoot: string,
  overrides: Partial<DiscoveryState> = {},
): DiscoveryState {
  return {
    resolvedEntryPath: undefined,
    projectRoot,
    isBuildMode: true,
    viteCommand: "build",
    viteMode: "production",
    userResolveAlias: undefined,
    userRunnerConfig: undefined,
    userResolvePlugins: [],
    scanFilter: undefined,
    cachedRouterFiles: undefined,
    opts: { enableBuildPrerender: true },
    mergedRouteManifest: null,
    perRouterManifests: [],
    perRouterTrieMap: new Map(),
    perRouterPrecomputedMap: new Map(),
    perRouterManifestDataMap: new Map(),
    clientUrlRevalidate: createClientUrlRevalidateIndex(),
    prerenderManifestEntries: null,
    staticManifestEntries: null,
    shellCandidates: null,
    prerenderPayloadValues: null,
    shellPhaseTempServer: null,
    serverBuildGraph: null,
    clientBuildGraph: null,
    ssrBundle: null,
    versionModuleFiles: new Map(),
    buildData: [],
    handlerChunkInfoMap: new Map(),
    staticHandlerChunkInfoMap: new Map(),
    onDemandHandlerIds: new Map(),
    rscEntryFileName: "index.js",
    resolvedPrerenderModules: undefined,
    resolvedStaticModules: undefined,
    discoveryDone: null,
    devServerOrigin: null,
    devServer: null,
    transitionWhenOverlay: null,
    selfWrittenGenFiles: new Map(),
    SELF_WRITE_WINDOW_MS: 5_000,
    ...overrides,
  };
}

describe("postprocessBundle - static asset hashing", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "bundle-postprocess-"));
    const rscDir = join(tmpDir, "dist", "rsc");
    mkdirSync(rscDir, { recursive: true });
    writeFileSync(join(rscDir, "index.js"), "// rsc entry\n");
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("produces distinct assets for same encoded but different handles", () => {
    const sharedPayload = "0:D{}\n";
    const state = createMinimalState(tmpDir, {
      staticManifestEntries: {
        "handler-a": stageBuildAssetModule(
          tmpDir,
          "__st",
          JSON.stringify({
            encoded: sharedPayload,
            handles: { "route.index": [{ title: "Home" }] },
          }),
        ),
        "handler-b": stageBuildAssetModule(
          tmpDir,
          "__st",
          JSON.stringify({
            encoded: sharedPayload,
            handles: { "route.index": [{ title: "About" }] },
          }),
        ),
      },
    });

    postprocessBundle(state, join(tmpDir, "dist", "rsc"));

    const assetsDir = join(tmpDir, "dist", "rsc", "assets");
    const assets = readdirSync(assetsDir).filter((f) => f.startsWith("__st-"));
    expect(assets.length).toBe(2);
    expect(assets[0]).not.toBe(assets[1]);
  });

  it("reuses asset when encoded and handles are identical", () => {
    const state = createMinimalState(tmpDir, {
      staticManifestEntries: {
        "handler-a": stageBuildAssetModule(
          tmpDir,
          "__st",
          JSON.stringify({
            encoded: "0:D{}\n",
            handles: { "route.index": [{ title: "Same" }] },
          }),
        ),
        "handler-b": stageBuildAssetModule(
          tmpDir,
          "__st",
          JSON.stringify({
            encoded: "0:D{}\n",
            handles: { "route.index": [{ title: "Same" }] },
          }),
        ),
      },
    });

    postprocessBundle(state, join(tmpDir, "dist", "rsc"));

    const assetsDir = join(tmpDir, "dist", "rsc", "assets");
    const assets = readdirSync(assetsDir).filter((f) => f.startsWith("__st-"));
    // Same payload produces the same hash, so only one asset file
    expect(assets.length).toBe(1);
  });

  it("produces distinct assets when only handles differ (no-handles vs handles)", () => {
    const state = createMinimalState(tmpDir, {
      staticManifestEntries: {
        "handler-a": stageBuildAssetModule(
          tmpDir,
          "__st",
          JSON.stringify("0:D{}\n"),
        ),
        "handler-b": stageBuildAssetModule(
          tmpDir,
          "__st",
          JSON.stringify({
            encoded: "0:D{}\n",
            handles: { "route.index": [{ nav: true }] },
          }),
        ),
      },
    });

    postprocessBundle(state, join(tmpDir, "dist", "rsc"));

    const assetsDir = join(tmpDir, "dist", "rsc", "assets");
    const assets = readdirSync(assetsDir).filter((f) => f.startsWith("__st-"));
    expect(assets.length).toBe(2);
  });
});

describe("postprocessBundle - output directory", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "bundle-postprocess-out-"));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  // @cloudflare/vite-plugin 1 and the node preset build to dist/rsc;
  // @cloudflare/vite-plugin 2 builds to a directory of its own.
  it.each([
    ["dist/rsc", ["dist", "rsc"]],
    [
      "the Cloudflare build output",
      [".cloudflare", "output", "v1", "workers", "default", "bundle"],
    ],
  ])("evicts handlers and writes every asset in %s", (_name, segments) => {
    const outDir = join(tmpDir, ...segments);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(
      join(outDir, "index.js"),
      'const Page = Prerender(async () => "SECRET_HANDLER_BODY", "page#Page");\nexport { Page };\n',
    );
    const prerendered = stageBuildAssetModule(
      tmpDir,
      "__pr",
      JSON.stringify("0:D{}\n"),
    );
    const rendered = stageBuildAssetModule(
      tmpDir,
      "__st",
      JSON.stringify("1:D{}\n"),
    );
    const state = createMinimalState(tmpDir, {
      prerenderManifestEntries: { "page/": prerendered },
      staticManifestEntries: { "static#Page": rendered },
      handlerChunkInfoMap: new Map([
        [
          "index.js",
          {
            fileName: "index.js",
            exports: [
              {
                name: "Page",
                handlerId: "page#Page",
                passthrough: false,
                onDemand: false,
              },
            ],
          },
        ],
      ]),
    });

    postprocessBundle(state, outDir);

    const entry = readFileSync(join(outDir, "index.js"), "utf-8");
    expect(entry).not.toContain("SECRET_HANDLER_BODY");
    expect(entry).toContain('import("./__prerender-manifest.js")');
    expect(entry).toContain('import("./__static-manifest.js")');
    expect(
      readFileSync(join(outDir, "__prerender-manifest.js"), "utf-8"),
    ).toContain(prerendered);
    expect(
      readFileSync(join(outDir, "__static-manifest.js"), "utf-8"),
    ).toContain(rendered);
    expect(readdirSync(join(outDir, "assets")).sort()).toEqual(
      [prerendered, rendered].sort(),
    );
    if (segments[0] !== "dist") {
      expect(existsSync(join(tmpDir, "dist"))).toBe(false);
    }
  });
});
