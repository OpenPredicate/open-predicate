/**
 * conformance-runner.test.mjs — the runner reports what an implementation actually did.
 *
 * There is no evaluator in the spec suite, and there should not be one, so these tests drive the
 * runner with stand-ins whose behaviour is known: an oracle that answers every vector from the
 * file itself, one that matches nothing, one that throws, and one that breaks its own store. A
 * runner that passed a broken implementation would be worse than no runner, so most of what is
 * checked here is that failures are reported, and reported as the right vectors.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { DEFAULT_VECTORS, PROFILES, existsClauses, runConformance } from "../tools/conformance.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bin = join(root, "tools", "generate-filter-schema.mjs");
const suite = JSON.parse(readFileSync(DEFAULT_VECTORS, "utf8"));
const answers = new Map(suite.vectors.map((v) => [JSON.stringify(v.filter), v.expect]));
const oracle = (_records, filter) => answers.get(JSON.stringify(filter));
const run = promisify(execFile);

/** The runner's exit code and stdout, for a CLI invocation that may fail. */
async function cli(...args) {
  try {
    const { stdout } = await run(process.execPath, [bin, "conformance", ...args]);
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

function moduleFile(source) {
  const file = join(mkdtempSync(join(tmpdir(), "op-conformance-")), "evaluate.mjs");
  writeFileSync(file, source);
  return file;
}

test("the default vectors are the shipped conformance/core.json", () => {
  assert.equal(DEFAULT_VECTORS, join(root, "conformance", "core.json"));
});

test("a correct implementation passes every vector, and the recheck", async () => {
  const outcome = await runConformance(oracle, suite);
  assert.equal(outcome.failed, 0);
  assert.equal(outcome.passed, suite.vectors.length + 1);
});

test("an implementation that matches nothing fails exactly the vectors that expect something", async () => {
  const outcome = await runConformance(() => [], suite);
  const failed = outcome.results.filter((r) => !r.pass).map((r) => r.id.split(" ")[0]);
  const nonEmpty = suite.vectors.filter((v) => v.expect.length > 0).map((v) => v.id);
  assert.deepEqual(failed, [...nonEmpty, suite.vectors[0].id]);
});

test("records and ids are both accepted as an answer, bare or under items, data or results", async () => {
  const byId = new Map(suite.records.map((r) => [r.id, r]));
  for (const shape of [(ids) => ids, (ids) => ids.map((id) => byId.get(id)), (items) => ({ items }), (data) => ({ data }), (results) => ({ results })]) {
    const outcome = await runConformance((records, filter) => shape(oracle(records, filter)), suite);
    assert.equal(outcome.failed, 0);
  }
});

test("a duplicated id is a wrong answer, not the right set", async () => {
  const outcome = await runConformance((records, filter) => {
    const ids = oracle(records, filter);
    return ids.length ? [...ids, ids[0]] : ids;
  }, suite);
  assert.ok(outcome.results.find((r) => r.id === "a01").pass === false);
});

test("a throw or a malformed answer fails that vector and no other", async () => {
  const outcome = await runConformance((records, filter) => {
    if (filter.status === "available" && filter.species === "cat") throw new Error("boom");
    if (JSON.stringify(filter) === JSON.stringify(suite.vectors.find((v) => v.id === "a03").filter)) return "nope";
    return oracle(records, filter);
  }, suite);
  const failed = outcome.results.filter((r) => !r.pass);
  assert.deepEqual(failed.map((r) => r.id), ["a02", "a03"]);
  assert.equal(failed[0].error, "boom");
  assert.match(failed[1].error, /expected an array/);
});

test("an implementation whose store a hostile operand destroys fails the recheck", async () => {
  let dropped = false;
  const outcome = await runConformance((records, filter) => {
    if (JSON.stringify(filter).includes("DROP TABLE")) dropped = true;
    return dropped ? [] : oracle(records, filter);
  }, suite);
  const recheck = outcome.results.at(-1);
  assert.match(recheck.id, /again/);
  assert.equal(recheck.pass, false);
});

test("the CLI exits 0 for a passing module, 1 for a failing one, 2 for a usage error", async () => {
  const pass = moduleFile(`
    import { readFileSync } from "node:fs";
    const suite = JSON.parse(readFileSync(${JSON.stringify(DEFAULT_VECTORS)}, "utf8"));
    const answers = new Map(suite.vectors.map((v) => [JSON.stringify(v.filter), v.expect]));
    export const evaluate = async (_records, filter) => answers.get(JSON.stringify(filter));
  `);
  const fail = moduleFile("export default () => [];");
  const ok = await cli("--module", pass);
  assert.equal(ok.code, 0, ok.stdout);
  assert.match(ok.stdout, /\d+ passed, 0 failed\n$/);
  const bad = await cli("--module", fail);
  assert.equal(bad.code, 1);
  assert.match(bad.stdout, /^FAIL {2}a01 /m);
  assert.equal((await cli()).code, 2);
  assert.equal((await cli("--module", pass, "--url", "http://localhost:1")).code, 2);
  assert.equal((await cli("--module", moduleFile("export const x = 1;"))).code, 2);
});

test("the CLI drives an HTTP endpoint with POST { filter }", async () => {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const { filter } = JSON.parse(body);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ items: oracle(null, filter).map((id) => ({ id })) }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const outcome = await cli("--url", `http://127.0.0.1:${port}/pets/search`, "--json");
    assert.equal(outcome.code, 0, outcome.stdout);
    assert.equal(JSON.parse(outcome.stdout).failed, 0);
  } finally {
    server.close();
  }
});

test("--profile picks a profile's vectors, and refuses one that has none", async () => {
  const pass = moduleFile(`
    import { readFileSync } from "node:fs";
    const suite = JSON.parse(readFileSync(${JSON.stringify(join(root, "conformance", "collections.json"))}, "utf8"));
    const answers = new Map(suite.vectors.map((v) => [JSON.stringify(v.filter), v.expect]));
    export const evaluate = async (_records, filter) => answers.get(JSON.stringify(filter));
  `);
  const ok = await cli("--module", pass, "--profile", "collections", "--json");
  assert.equal(ok.code, 0, ok.stdout);
  assert.equal(JSON.parse(ok.stdout).profile, "collections");
  assert.equal((await cli("--module", pass)).code, 1, "without --profile it runs core, which this module cannot answer");
  assert.equal((await cli("--module", pass, "--profile", "text")).code, 2);
  assert.equal((await cli("--module", pass, "--profile", "core", "--vectors", DEFAULT_VECTORS)).code, 2);
});

test("PROFILES names exactly the shipped vector files", () => {
  for (const p of PROFILES) assert.equal(JSON.parse(readFileSync(join(root, "conformance", `${p}.json`), "utf8")).profile, p);
});

// SPEC.md §2.1 and §4.2: a store that cannot tell absent from null may reject `$exists` on that
// path with unsupported-operator and still conform to `core`. The runner has to be told which
// paths those are, and then has to accept that rejection and nothing broader.

const problem = (condition, pointer) => ({ type: `https://openpredicate.tech/problems/${condition}`, status: 400, pointer });
const rejectingExistsOn = (path, { condition = "unsupported-operator", pointer = `/filter/${path}/$exists` } = {}) => (records, filter) => {
  if (JSON.stringify(filter).includes(`"${path}":{"$exists"`)) {
    throw Object.assign(new Error(`$exists is not supported on ${path}`), { problem: problem(condition, pointer) });
  }
  return oracle(records, filter);
};
const resultFor = (outcome, id) => outcome.results.find((r) => r.id === id);
const failedIds = (outcome) => outcome.results.filter((r) => !r.pass).map((r) => r.id);

test("rejecting $exists on a path declared to conflate absent and null passes that vector", async () => {
  const outcome = await runConformance(rejectingExistsOn("microchip"), suite, { conflated: ["microchip"] });
  assert.equal(outcome.failed, 0);
  assert.equal(outcome.rejected, 1);
  assert.deepEqual(resultFor(outcome, "c02").rejected, { condition: "unsupported-operator", pointer: "/filter/microchip/$exists", path: "microchip" });
  assert.deepEqual(outcome.conflated, ["microchip"]);
});

test("without the declaration, the same rejection is a failure", async () => {
  const outcome = await runConformance(rejectingExistsOn("microchip"), suite);
  assert.deepEqual(failedIds(outcome), ["c02"]);
  assert.equal(outcome.rejected, 0);
});

test("the rejection has to be unsupported-operator, at the $exists", async () => {
  for (const wrong of [{ condition: "malformed-query" }, { condition: "unknown-field" }, { pointer: "/filter/microchip" }, { pointer: null }]) {
    const outcome = await runConformance(rejectingExistsOn("microchip", wrong), suite, { conflated: ["microchip"] });
    const c02 = resultFor(outcome, "c02");
    assert.equal(c02.pass, false, JSON.stringify(wrong));
    assert.match(c02.error, /unsupported-operator at \/filter\/microchip\/\$exists/);
  }
  // A pointer into the filter, rather than into the request body, names the same clause.
  const relative = await runConformance(rejectingExistsOn("microchip", { pointer: "/microchip/$exists" }), suite, { conflated: ["microchip"] });
  assert.equal(relative.failed, 0);
  // So does a bare condition rather than a problem type URI, thrown as the problem itself.
  const bare = await runConformance((records, filter) => {
    if (filter.microchip?.$exists !== undefined) throw { type: "unsupported-operator", pointer: "/filter/microchip/$exists" };
    return oracle(records, filter);
  }, suite, { conflated: ["microchip"] });
  assert.equal(bare.failed, 0);
});

test("the declaration excuses $exists on that path and nothing else", async () => {
  // $isNull on the same path is not excused: §4.2 lets a conflating store reject $exists only.
  const isNull = await runConformance((records, filter) => {
    if (filter.microchip?.$isNull !== undefined) throw problem("unsupported-operator", "/filter/microchip/$isNull");
    return oracle(records, filter);
  }, suite, { conflated: ["microchip"] });
  assert.deepEqual(failedIds(isNull), ["c01"]);
  // Nor is $exists on a path that was not declared.
  assert.deepEqual(failedIds(await runConformance(rejectingExistsOn("notes"), suite, { conflated: ["microchip"] })), ["c03"]);
});

test("an answer on a declared path is still checked against expect", async () => {
  const outcome = await runConformance((records, filter) => (filter.microchip?.$exists !== undefined ? [] : oracle(records, filter)), suite, { conflated: ["microchip"] });
  assert.deepEqual(failedIds(outcome), ["c02"]);
});

test("inside a quantifier the declared path is the element's member, as the filter writes it", async () => {
  const collections = JSON.parse(readFileSync(join(root, "conformance", "collections.json"), "utf8"));
  const key = new Map(collections.vectors.map((v) => [JSON.stringify(v.filter), v.expect]));
  const evaluate = (_records, filter) => {
    if (JSON.stringify(filter).includes('"boosterDue":{"$exists"')) throw problem("unsupported-operator", "/filter/vaccinations/$some/boosterDue/$exists");
    return key.get(JSON.stringify(filter));
  };
  const outcome = await runConformance(evaluate, collections, { conflated: ["boosterDue"] });
  assert.equal(outcome.failed, 0);
  assert.deepEqual(outcome.results.filter((r) => r.rejected).map((r) => r.id), ["b09", "b10"]);
  assert.deepEqual(failedIds(await runConformance(evaluate, collections, { conflated: ["vaccinations"] })), ["b09", "b10"]);
});

test("existsClauses finds $exists through every member that holds a filter or a constraint, and only those", () => {
  const found = existsClauses({
    $and: [{ a: { $exists: true } }, { $not: { "b/c~d": { $not: { $exists: false } } } }],
    $or: [{ $$rate: { $exists: true } }],
    tags: { $some: { $exists: true } },
    items: { $every: { $not: { sku: { $exists: true } } } },
    notes: { $eq: { $literal: { x: { $exists: true } } } },
  });
  assert.deepEqual(found, [
    { path: "a", pointer: "/$and/0/a/$exists" },
    { path: "b/c~d", pointer: "/$and/1/$not/b~1c~0d/$not/$exists" },
    { path: "$$rate", pointer: "/$or/0/$$rate/$exists" },
    { path: "sku", pointer: "/items/$every/$not/sku/$exists" },
  ]);
});

test("the CLI takes --conflated, and reads a rejection from a module's throw or a 400 body", async () => {
  const conflating = moduleFile(`
    import { readFileSync } from "node:fs";
    const suite = JSON.parse(readFileSync(${JSON.stringify(DEFAULT_VECTORS)}, "utf8"));
    const answers = new Map(suite.vectors.map((v) => [JSON.stringify(v.filter), v.expect]));
    export const evaluate = async (_records, filter) => {
      if (filter.microchip?.$exists !== undefined) {
        const problem = { type: "https://openpredicate.tech/problems/unsupported-operator", pointer: "/filter/microchip/$exists" };
        throw Object.assign(new Error("no $exists on a column"), { problem });
      }
      return answers.get(JSON.stringify(filter));
    };
  `);
  const ok = await cli("--module", conflating, "--conflated", "microchip", "--conflated", "boosterDue");
  assert.equal(ok.code, 0, ok.stdout);
  assert.match(ok.stdout, /^Paths declared to conflate absent and null: microchip, boosterDue$/m);
  assert.match(ok.stdout, /^ok {4}c02 .*\(rejected: unsupported-operator at \/filter\/microchip\/\$exists\)$/m);
  assert.match(ok.stdout, /passed \(1 by rejecting \$exists on a conflated path\), 0 failed\n$/);
  assert.equal((await cli("--module", conflating)).code, 1, "without --conflated the rejection fails c02");

  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const { filter } = JSON.parse(body);
      if (filter.microchip?.$exists !== undefined) {
        res.writeHead(400, { "content-type": "application/problem+json" });
        res.end(JSON.stringify(problem("unsupported-operator", "/filter/microchip/$exists")));
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(oracle(null, filter)));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/pets/search`;
    const outcome = await cli("--url", url, "--conflated", "microchip", "--json");
    assert.equal(outcome.code, 0, outcome.stdout);
    assert.equal(JSON.parse(outcome.stdout).rejected, 1);
    assert.equal((await cli("--url", url)).code, 1);
  } finally {
    server.close();
  }
});
