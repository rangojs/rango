/**
 * Which reloads say they are a version mismatch (X-RSC-Version-Mismatch),
 * over the production request handler (serveShellRequest). The browser runs
 * the useBeforeReload callbacks for those alone, and tells them an action
 * "did not run", so the header must never be on the reload that answers an
 * action after it ran: its re-render meets a page handler that returns a raw
 * 200.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";

vi.mock(
  "@vitejs/plugin-rsc/rsc/server",
  () => import("../vitest-stubs/plugin-rsc.js"),
);
vi.mock(
  "@vitejs/plugin-rsc/rsc/client",
  () => import("../vitest-stubs/plugin-rsc.js"),
);

import { resetShellTestState, serveShellRequest } from "../flight.entry.js";
import { setBuildVersions } from "../index.js";
import { createRouter, urls } from "../../index.rsc.js";

let saves = 0;

async function save(): Promise<number> {
  return ++saves;
}

const makeRouter = () =>
  createRouter({ id: "shop" }).routes(
    urls(({ path }) => [
      path("/form", () => <p>form</p>, { name: "form" }),
      path(
        "/receipt",
        () =>
          saves > 0 ? (new Response("raw") as never) : <p>no receipt yet</p>,
        { name: "receipt" },
      ),
      path.json("/data", () => ({ ok: true }), { name: "data" }),
    ]),
  );

/** The reload a response asks for, and whether it is a version mismatch. */
async function reloadOf(
  url: string,
  options?: Parameters<typeof serveShellRequest>[2],
): Promise<{ to: string | null; mismatch: boolean }> {
  const { response } = await serveShellRequest(makeRouter(), url, options);
  return {
    to: response.headers.get("X-RSC-Reload"),
    mismatch: response.headers.has("X-RSC-Version-Mismatch"),
  };
}

const saveCall = { action: { ref: save, id: "src/save.ts#save" } };

beforeEach(async () => {
  saves = 0;
  await resetShellTestState();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  setBuildVersions();
  vi.restoreAllMocks();
});

describe("a reload for a version mismatch says so", () => {
  it("an action from an older page: yes, and the action did not run", async () => {
    setBuildVersions({ data: "d2", document: "h2" });
    expect(await reloadOf("/form?_rsc_v=h1", saveCall)).toEqual({
      to: "http://localhost/form",
      mismatch: true,
    });
    expect(saves).toBe(0);
  });

  it("a navigation from an older page: yes", async () => {
    setBuildVersions({ data: "d2", document: "h2" });
    expect(await reloadOf("/form?_rsc_partial=true&_rsc_v=h1")).toEqual({
      to: "http://localhost/form",
      mismatch: true,
    });
  });

  it("an action whose re-render meets a raw 200: no, and the action ran", async () => {
    expect(await reloadOf("/receipt", saveCall)).toEqual({
      to: "http://localhost/receipt",
      mismatch: false,
    });
    expect(saves).toBe(1);
  });

  it("a navigation to a response route: no", async () => {
    expect(await reloadOf("/data?_rsc_partial=true")).toEqual({
      to: "http://localhost/data",
      mismatch: false,
    });
  });

  it("a navigation from another app, whose version always differs: no", async () => {
    setBuildVersions({ data: "d2", document: "h2" });
    expect(
      await reloadOf("/form?_rsc_partial=true&_rsc_rid=blog&_rsc_v=h1"),
    ).toEqual({ to: "http://localhost/form", mismatch: false });
  });
});
