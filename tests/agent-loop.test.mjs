// The local agent loop's merge decisions (scripts/agent-loop.mjs). The loop merges without a
// person, so what it holds back is tested here rather than trusted.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activeAgentPrs,
  buildPrompt,
  ciVerdict,
  fixPrompt,
  isPickable,
  MAX_CHANGED_LINES,
  mergeBlocker,
  pickSearch,
} from "../scripts/agent-loop.mjs";

const pr = (overrides = {}) => ({
  number: 30,
  headRefName: "agent/issue-11-1",
  baseRefName: "main",
  isDraft: false,
  labels: [],
  ...overrides,
});
const file = (filename, additions = 1, deletions = 0, previous_filename) => ({
  filename,
  additions,
  deletions,
  previous_filename,
});

test("a small editorial PR to main may merge", () => {
  assert.equal(
    mergeBlocker(pr(), [file("README.md", 20, 5), file("tests/consistency.test.mjs", 40)]),
    null,
  );
  assert.equal(mergeBlocker(pr(), [file("examples/mcp-server/server.mjs", 10)]), null);
  assert.equal(mergeBlocker(pr(), [file("experiments/filter-to-sql/compile.mjs", 10)]), null);
});

for (const name of [
  ".github/workflows/ci.yml",
  ".claude/hooks/guard.mjs",
  "CLAUDE.md",
  "AGENTS.md",
  "scripts/agent-loop.mjs",
  ".nvmrc",
]) {
  test(`a PR that changes the loop's guardrails, ${name}, waits`, () => {
    assert.match(mergeBlocker(pr(), [file(name)]), /only you change/);
  });
}

for (const name of [
  "SPEC.md",
  "open-predicate-schema.json",
  "decisions/0016-anything.md",
  "conformance/core.json",
  "GOVERNANCE.md",
]) {
  test(`a normative PR, one that changes ${name}, waits for a person`, () => {
    assert.match(mergeBlocker(pr(), [file(name)]), /only you change/);
  });
}

for (const name of [
  "tools/generate-filter-schema.mjs",
  "examples/pet.filter.json",
  "examples/pet.capabilities.json",
  "package.json",
  "package-lock.json",
]) {
  test(`a PR that changes ${name}, which the libraries mirror or the package publishes, waits`, () => {
    assert.match(mergeBlocker(pr(), [file(name)]), /only you change/);
  });
}

test("protected files match exactly, not by prefix", () => {
  assert.equal(mergeBlocker(pr(), [file("docs/SPEC.md"), file("CLAUDE.md.bak")]), null);
  assert.equal(mergeBlocker(pr(), [file("examples/http-server/pet.filter.json")]), null);
});

test("a rename away from a protected path waits", () => {
  assert.match(mergeBlocker(pr(), [file("SPEC-old.md", 0, 0, "SPEC.md")]), /SPEC\.md/);
});

test("a PR over the line limit waits", () => {
  assert.match(mergeBlocker(pr(), [file("README.md", MAX_CHANGED_LINES + 1)]), /lines/);
  assert.equal(mergeBlocker(pr(), [file("README.md", MAX_CHANGED_LINES)]), null);
});

test("drafts, PRs to other branches and PRs labelled needs-human wait", () => {
  assert.match(mergeBlocker(pr({ isDraft: true }), []), /draft/);
  assert.match(mergeBlocker(pr({ baseRefName: "spec/x" }), []), /targets/);
  assert.match(mergeBlocker(pr({ labels: [{ name: "needs-human" }] }), []), /needs-human/);
});

test("CI's verdict comes from the check job alone", () => {
  const c = (name, bucket) => ({ name, bucket });
  assert.equal(ciVerdict([]), null);
  assert.equal(ciVerdict([c("openpredicate.tech builds against this change", "pass")]), null);
  assert.equal(ciVerdict([c("check", "pending")]), null);
  assert.equal(ciVerdict([c("check", "cancel")]), null);
  assert.equal(ciVerdict([c("check", "pass"), c("Refresh Context7", "fail")]), "pass");
  assert.equal(ciVerdict([c("check", "fail")]), "fail");
});

test("only agent branches that are not held are driven", () => {
  const prs = [
    pr({ number: 1 }),
    pr({ number: 2, headRefName: "spec/new-operator" }),
    pr({ number: 3, labels: [{ name: "needs-human" }] }),
  ];
  assert.deepEqual(
    activeAgentPrs(prs).map((p) => p.number),
    [1],
  );
});

test("issues waiting on a decision are never picked", () => {
  const search = pickSearch();
  for (const label of ["needs-human", "agent:working", "needs-decision"]) {
    assert.ok(search.includes(`-label:${label}`), label);
  }
  assert.ok(search.includes("-linked:pr"));
});

test("an issue held a moment ago is not picked again, even while the search still lists it", () => {
  const issue = (labels = [], state = "OPEN") => ({
    number: 32,
    state,
    labels: labels.map((name) => ({ name })),
  });
  assert.equal(isPickable(issue(["task"]), new Set()), true);
  // The labels have caught up.
  assert.equal(isPickable(issue(["task", "needs-human"]), new Set()), false);
  assert.equal(isPickable(issue(["task", "needs-decision"]), new Set()), false);
  // They haven't, but this run already built it.
  assert.equal(isPickable(issue(["task"]), new Set([32])), false);
  assert.equal(isPickable(issue(["task"], "CLOSED"), new Set()), false);
});

test("the build prompt names the issue and branch, the governance rules, and how to stop", () => {
  const prompt = buildPrompt({
    repo: "o/r",
    issue: 11,
    branch: "agent/issue-11-1",
    maintainer: "someone",
  });
  assert.ok(prompt.includes("gh issue view 11"));
  assert.ok(prompt.includes("git push -u origin agent/issue-11-1"));
  assert.ok(prompt.includes("Closes #11"));
  assert.ok(prompt.includes("gh issue comment 11"));
  assert.ok(prompt.includes("GOVERNANCE.md"));
  assert.ok(prompt.includes("Never mark a record accepted"));
  assert.ok(prompt.includes("anyone other than someone"));
  assert.ok(!prompt.includes("npm run build"), "this repo has no build script");
});

test("the fix prompt stops rather than change the site", () => {
  const prompt = fixPrompt({ repo: "o/r", pr: 30, branch: "agent/issue-11-1", run: 5 });
  assert.ok(prompt.includes("gh run view 5 --log-failed"));
  assert.ok(prompt.includes("openpredicate.tech"));
  assert.ok(!prompt.includes("npm run build"));
});
