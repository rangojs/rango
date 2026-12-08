import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  evaluate,
  globToRegExp,
  labelAfterPush,
  matchLocked,
} from "./check-hook-lock.mjs";

const config = JSON.parse(
  readFileSync(new URL("./hook-lock.json", import.meta.url), "utf8"),
);
const R = "packages/rangojs-router/src";
const LABEL = config.label;
const PUSHED = "2026-12-05T10:00:00Z";
const LABELED = "2026-12-05T11:00:00Z";

test("unlocked change passes without label or link", () => {
  const r = evaluate(
    {
      changedFiles: [`${R}/router/match.ts`, "README.md"],
      labels: [],
      body: "",
    },
    config,
  );
  assert.equal(r.ok, true);
  assert.deepEqual(r.locked, []);
});

test("locked file without label and link fails with both problems", () => {
  const r = evaluate(
    { changedFiles: [`${R}/browser/partial-update.ts`], labels: [], body: "x" },
    config,
  );
  assert.equal(r.ok, false);
  assert.equal(r.problems.length, 2);
});

test("label without design link fails", () => {
  const r = evaluate(
    {
      changedFiles: [`${R}/use-loader.tsx`],
      labels: [LABEL],
      body: "no link",
      labeledAt: LABELED,
      lastPushAt: PUSHED,
    },
    config,
  );
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /link the hooks design/);
});

test("design link without label fails", () => {
  const r = evaluate(
    {
      changedFiles: [`${R}/use-loader.tsx`],
      labels: [],
      body: "see rango-d152",
    },
    config,
  );
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /missing label/);
});

test("label and design link pass (id or URL form)", () => {
  for (const body of [
    "Design: rango-t84",
    "https://devcorner.devcorner.workers.dev/t/rango-t84",
    "rango-d152",
  ]) {
    const r = evaluate(
      {
        changedFiles: [`${R}/browser/react/use-navigation.ts`],
        labels: [LABEL],
        body,
        labeledAt: LABELED,
        lastPushAt: PUSHED,
      },
      config,
    );
    assert.equal(r.ok, true, body);
  }
});

test("a longer id is not a design link", () => {
  const r = evaluate(
    {
      changedFiles: [`${R}/use-loader.tsx`],
      labels: [LABEL],
      body: "rango-t841",
      labeledAt: LABELED,
      lastPushAt: PUSHED,
    },
    config,
  );
  assert.equal(r.ok, false);
});

test("a label added before the latest push does not approve", () => {
  const r = evaluate(
    {
      changedFiles: [`${R}/use-loader.tsx`],
      labels: [LABEL],
      body: "rango-d152",
      labeledAt: PUSHED,
      lastPushAt: LABELED,
    },
    config,
  );
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /predates the latest push/);
});

test("a label with no push in this repo's activity (a fork) does not approve", () => {
  const r = evaluate(
    {
      changedFiles: [`${R}/use-loader.tsx`],
      labels: [LABEL],
      body: "rango-d152",
      labeledAt: LABELED,
      lastPushAt: null,
    },
    config,
  );
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /fork PR/);
});

test("labelAfterPush: strict order, fails closed on missing or bad times", () => {
  assert.equal(labelAfterPush(LABELED, PUSHED), true);
  assert.equal(labelAfterPush(PUSHED, PUSHED), false);
  assert.equal(labelAfterPush(PUSHED, LABELED), false);
  assert.equal(labelAfterPush(null, PUSHED), false);
  assert.equal(labelAfterPush(LABELED, null), false);
  assert.equal(labelAfterPush("not a date", PUSHED), false);
});

test("use-*.ts matches one segment only; sibling non-hook files are free", () => {
  const hit = matchLocked(
    [
      `${R}/browser/react/use-params.ts`,
      `${R}/browser/react/Link.tsx`,
      `${R}/browser/react/nested/use-x.ts`,
    ],
    config,
  );
  assert.deepEqual(hit, [`${R}/browser/react/use-params.ts`]);
});

test("lock tests and the guard itself are locked", () => {
  const files = [
    `${R}/__tests__/use-navigation-commit-lane.test.tsx`,
    "tools/hook-lock.json",
    ".github/workflows/hook-lock.yml",
  ];
  assert.deepEqual(matchLocked(files, config), files);
});

test("every locked literal path exists in the repo", async () => {
  const { existsSync } = await import("node:fs");
  const root = new URL("../", import.meta.url);
  for (const p of [
    ...config.commitFiles,
    ...config.lockTests,
    ...config.guardFiles,
  ]) {
    if (p.includes("*")) continue;
    assert.ok(existsSync(new URL(p, root)), `missing: ${p}`);
  }
});

test("globToRegExp: ** crosses segments, . is literal", () => {
  assert.ok(globToRegExp("a/**/b.ts").test("a/x/y/b.ts"));
  assert.ok(!globToRegExp("a.ts").test("aXts"));
});
