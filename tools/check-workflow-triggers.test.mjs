import { test } from "node:test";
import assert from "node:assert/strict";
import { scanWorkflow } from "./check-workflow-triggers.mjs";

const scan = (text) => scanWorkflow("w.yml", text).map((h) => h.trigger);

test("a mapping-form trigger is reported with its line", () => {
  const hits = scanWorkflow("w.yml", "on:\n  pull_request_target:\n");
  assert.deepEqual(hits, [
    { file: "w.yml", line: 2, trigger: "pull_request_target" },
  ]);
});

test("scalar, list and expression forms are reported", () => {
  assert.deepEqual(scan("on: pull_request_target"), ["pull_request_target"]);
  assert.deepEqual(scan("on: [push, workflow_run]"), ["workflow_run"]);
  assert.deepEqual(scan("if: github.event_name == 'workflow_run'"), [
    "workflow_run",
  ]);
});

test("comments and plain pull_request are not reported", () => {
  assert.deepEqual(
    scan(
      [
        "# pull_request_target is banned",
        "on:",
        "  pull_request: # not workflow_run",
        "    types: [opened]",
      ].join("\n"),
    ),
    [],
  );
});

test("a longer identifier is not a banned name", () => {
  assert.deepEqual(scan("on: pull_request_target_x"), []);
});
