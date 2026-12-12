/**
 * triage.test.mjs — the triage reports a disagreement with what the agent relied on, and the
 * workspace cannot be made where the agent would see the answers.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_VECTORS } from "../../tools/conformance.mjs";
import { operatorSections, sectionsOf, triage } from "./triage.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const suite = JSON.parse(readFileSync(DEFAULT_VECTORS, "utf8"));
const answers = new Map(suite.vectors.map((v) => [JSON.stringify(v.filter), v.expect]));
const oracle = (_records, filter) => answers.get(JSON.stringify(filter));

test("operators map to the sections that define them", () => {
  const map = operatorSections();
  assert.deepEqual(map.get("$in"), ["5.4"]);
  assert.deepEqual(map.get("$between"), ["5.3"]);
  assert.deepEqual(sectionsOf({ status: "x", weightKg: { $gt: 2 } }, map), ["5.1", "5.2"]);
});

test("a disagreement carries both answers and the readings for its sections, and nothing else", async () => {
  const wrong = suite.vectors.find((v) => v.id === "d08");
  const readings = [
    { section: "5.4", quote: "$nin is its negation", reading: "two-valued" },
    { section: "5.8", quote: "irrelevant", reading: "irrelevant" },
  ];
  const evaluate = (records, filter) => (filter === undefined || JSON.stringify(filter) !== JSON.stringify(wrong.filter) ? oracle(records, filter) : records.map((r) => r.id));
  const outcome = await triage(evaluate, readings, { suite, studied: ["5.3", "5.4"] });
  assert.equal(outcome.failed, 1);
  const [d] = outcome.disagreements;
  assert.equal(d.id, "d08");
  assert.deepEqual(d.expected, [...wrong.expect].sort());
  assert.equal(d.actual.length, suite.records.length);
  assert.equal(d.studied, true);
  assert.deepEqual(d.readings.map((r) => r.section), ["5.4"]);
  assert.deepEqual(outcome.uncovered, ["5.3"], "no core vector uses $between");
});

test("the workspace holds SPEC.md and the brief, and may not be inside the repository", () => {
  const out = join(mkdtempSync(join(tmpdir(), "op-prose-")), "ws");
  execFileSync(process.execPath, [join(here, "prepare.mjs"), "--sections", "5.1,5.4", "--out", out]);
  assert.ok(existsSync(join(out, "SPEC.md")));
  assert.match(readFileSync(join(out, "BRIEF.md"), "utf8"), /sections under study are §5\.1, §5\.4/);
  assert.throws(() => execFileSync(process.execPath, [join(here, "prepare.mjs"), "--sections", "5.1", "--out", join(here, "ws")], { stdio: "pipe" }), /inside the repository/);
});
