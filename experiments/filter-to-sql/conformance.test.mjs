/**
 * conformance.test.mjs — this compiler, run against the portable conformance vectors.
 *
 * conformance/core.json is what an outside implementation tests itself with. This compiler is the
 * one implementation in the repository, so it has to pass the same vectors, under both of its
 * field bindings. The vectors were lifted from cases.mjs, so a second test keeps the two answer
 * keys from drifting apart: a correction made in one has to be made in the other.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CASES } from "./cases.mjs";
import { DOCUMENT_BINDING, HYBRID_BINDING, RECORDS } from "./dataset.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const core = JSON.parse(readFileSync(join(root, "conformance", "core.json"), "utf8"));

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

for (const vector of core.vectors) {
  for (const [name, binding] of Object.entries(BINDINGS)) {
    test(`core ${vector.id} ${name}: ${vector.title}`, executed, () => {
      const result = harness.search(db, vector.filter, binding);
      assert.ok(result.ids, `rejected: ${JSON.stringify(result.problem)}`);
      assert.deepEqual([...result.ids].sort(), [...vector.expect].sort());
    });
  }
}

test("a vector lifted from cases.mjs still has the case's filter and answer", () => {
  const cases = new Map(CASES.map((c) => [c.id, c]));
  for (const vector of core.vectors) {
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
