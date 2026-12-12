/**
 * conformance.test.mjs — this compiler, run against the portable conformance vectors.
 *
 * conformance/*.json is what an outside implementation tests itself with. This compiler is the
 * one implementation in the repository, so it has to pass the same vectors, under both of its
 * field bindings, except where it rejects a filter it cannot compile: rejecting is what §2.1
 * requires of a backend that cannot evaluate a clause, and each such vector is listed in KNOWN
 * with its reason. Most vectors were lifted from cases.mjs, so a second test keeps the two answer
 * keys from drifting apart: a correction made in one has to be made in the other.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CASES } from "./cases.mjs";
import { DOCUMENT_BINDING, HYBRID_BINDING, RECORDS } from "./dataset.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const dir = join(root, "conformance");
const suites = readdirSync(dir)
  .filter((f) => f.endsWith(".json") && f !== "vectors.schema.json")
  .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
const core = suites.find((s) => s.profile === "core");

// Vectors this compiler rejects rather than answers. SQLite has no structural comparison of JSON
// objects, so an object operand is refused with unsupported-operator (§2.1) instead of evaluated:
// the compiler does not implement `refs` in full, and must not advertise it.
const KNOWN = {
  x03: "unsupported-operator",
  x04: "unsupported-operator",
};

// The same conditional load as compile.test.mjs: node:sqlite needs Node 22.5+.
let harness = null;
let unavailable = null;
try {
  await import("node:sqlite");
  harness = await import("./harness.mjs");
} catch (error) {
  if (error?.code !== "ERR_UNKNOWN_BUILTIN_MODULE") throw error;
  unavailable = `node:sqlite is unavailable on ${process.version} (needs Node 22.5+)`;
}
const db = harness?.openDatabase() ?? null;
const executed = { skip: unavailable ?? false };
const BINDINGS = { hybrid: HYBRID_BINDING, document: DOCUMENT_BINDING };

test("the vectors' records are this compiler's fixture records", () => {
  assert.deepEqual(core.records, RECORDS);
});

for (const suite of suites) {
  for (const vector of suite.vectors) {
    for (const [name, binding] of Object.entries(BINDINGS)) {
      test(`${suite.profile} ${vector.id} ${name}: ${vector.title}`, executed, () => {
        const result = harness.search(db, vector.filter, binding);
        if (KNOWN[vector.id]) {
          assert.ok(!result.ids, `${vector.id} is answered now; take it out of KNOWN`);
          assert.equal(result.problem.type.split("/").at(-1), KNOWN[vector.id]);
          return;
        }
        assert.ok(result.ids, `rejected: ${JSON.stringify(result.problem)}`);
        assert.deepEqual([...result.ids].sort(), [...vector.expect].sort());
      });
    }
  }
}

test("a vector lifted from cases.mjs still has the case's filter and answer", () => {
  const cases = new Map(CASES.map((c) => [c.id, c]));
  for (const vector of suites.flatMap((s) => s.vectors)) {
    const source = cases.get(vector.id);
    if (!source) continue; // authored for the vectors, not lifted
    assert.deepEqual(vector.filter, source.filter, `${vector.id}: filter differs from cases.mjs`);
    assert.deepEqual([...vector.expect].sort(), [...source.expect].sort(), `${vector.id}: answer differs from cases.mjs`);
  }
});

test("the conformance runner passes this compiler", executed, () => {
  const out = execFileSync(process.execPath, [
    join(root, "tools", "generate-filter-schema.mjs"), "conformance",
    "--module", join(root, "experiments", "filter-to-sql", "evaluate.mjs"), "--json",
  ], { encoding: "utf8" });
  const outcome = JSON.parse(out);
  assert.equal(outcome.failed, 0, JSON.stringify(outcome.results.filter((r) => !r.pass), null, 2));
  assert.equal(outcome.passed, core.vectors.length + 1);
});
