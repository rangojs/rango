#!/usr/bin/env node
// Privileged-trigger ban for GitHub Actions workflows.
//
// pull_request_target and workflow_run run with the base repository's write
// token and secrets on events a fork PR can cause. One later edit that checks
// out or runs PR code (an install, a build, a test) turns either into a leak
// of that token and those secrets. Checks that must not trust the PR run on
// pull_request with a read-only token and take their script from the base
// commit (see .github/workflows/hook-lock.yml).
//
// The scan is textual: any use of a banned name outside a YAML comment fails,
// whichever `on:` form names it, and an expression that tests for it too.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const BANNED_TRIGGERS = ["pull_request_target", "workflow_run"];

const BANNED_RE = new RegExp(`\\b(${BANNED_TRIGGERS.join("|")})\\b`);

/** Drops a YAML comment: `#` at the line start or after whitespace. */
function stripComment(line) {
  const m = /(^|\s)#/.exec(line);
  return m ? line.slice(0, m.index) : line;
}

/** Returns [{ file, line, trigger }] for every banned name outside comments. */
export function scanWorkflow(file, text) {
  const hits = [];
  text.split("\n").forEach((raw, i) => {
    const m = BANNED_RE.exec(stripComment(raw));
    if (m) hits.push({ file, line: i + 1, trigger: m[1] });
  });
  return hits;
}

function main() {
  const dir = new URL("../.github/workflows/", import.meta.url);
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  const hits = files.flatMap((f) =>
    scanWorkflow(
      `.github/workflows/${f}`,
      readFileSync(new URL(f, dir), "utf8"),
    ),
  );
  if (hits.length === 0) {
    console.log(
      `check-workflow-triggers: ${files.length} workflows, no ${BANNED_TRIGGERS.join(" or ")}.`,
    );
    return;
  }
  for (const h of hits) {
    console.error(
      `${h.file}:${h.line}: ${h.trigger} is banned in this repo; use pull_request with a read-only token and take trusted scripts from the base commit.`,
    );
  }
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
