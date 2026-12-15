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

import { DEFAULT_VECTORS, PROFILES, canonicalFilter, clausesOf, runConformance } from "../tools/conformance.mjs";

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
  assert.match(ok.stdout, /\d+ passed, 0 failed\n"core" can be listed in the capability document.s profiles\.\n$/);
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

// SPEC.md §2.1: an implementation may decline any operator, provided it rejects it with
// unsupported-operator and its capability document leaves it out. The runner checks a rejection
// against that document, and accepts that rejection and nothing broader.

const problem = (condition, pointer) => ({ type: `https://openpredicate.tech/problems/${condition}`, status: 400, pointer });
const rejectingExistsOn = (path, { condition = "unsupported-operator", pointer = `/filter/${path}/$exists` } = {}) => (records, filter) => {
  if (JSON.stringify(filter).includes(`"${path}":{"$exists"`)) {
    throw Object.assign(new Error(`$exists is not supported on ${path}`), { problem: problem(condition, pointer) });
  }
  return oracle(records, filter);
};
const resultFor = (outcome, id) => outcome.results.find((r) => r.id === id);
const failedIds = (outcome) => outcome.results.filter((r) => !r.pass).map((r) => r.id);

const CORE = ["$eq", "$ne", "$in", "$nin", "$gt", "$gte", "$lt", "$lte", "$exists", "$isNull", "$not", "$unknownAs"];
/** A capability document for the vectors' records, every path offering `core` but what `without` names. */
function capabilitiesFor(records, without = {}) {
  const fields = {};
  for (const record of records) {
    for (const key of Object.keys(record)) fields[key] = { operators: CORE.filter((op) => !(without[key] ?? []).includes(op)) };
  }
  return { profiles: [], fields };
}
const declining = (without, extra = {}) => ({ ...capabilitiesFor(suite.records, without), ...extra });

test("a rejection the capability document declines passes the vector, and costs the profile claim", async () => {
  const outcome = await runConformance(rejectingExistsOn("microchip"), suite, { capabilities: declining({ microchip: ["$exists"] }) });
  assert.equal(outcome.failed, 0);
  assert.equal(outcome.rejected, 1);
  assert.equal(outcome.claimable, false);
  assert.deepEqual(resultFor(outcome, "c02").rejected, { condition: "unsupported-operator", pointer: "/filter/microchip/$exists", operator: "$exists", path: "microchip" });
  assert.equal((await runConformance(oracle, suite)).claimable, true, "every vector answered");
});

test("without a capability document, or one that lists the operator, the same rejection is a failure", async () => {
  const bare = await runConformance(rejectingExistsOn("microchip"), suite);
  assert.deepEqual(failedIds(bare), ["c02"]);
  assert.match(resultFor(bare, "c02").error, /pass --capabilities/);
  // Declining $exists while the document lists it is accepting part of what it advertises.
  const listed = await runConformance(rejectingExistsOn("microchip"), suite, { capabilities: declining({}) });
  assert.deepEqual(failedIds(listed), ["c02"]);
  assert.match(resultFor(listed, "c02").error, /lists \$exists for "microchip"/);
  assert.equal(listed.rejected, 0);
});

test("the rejection has to be unsupported-operator, at a clause of the filter", async () => {
  const capabilities = declining({ microchip: ["$exists"] });
  for (const wrong of [{ condition: "malformed-query" }, { condition: "unknown-field" }, { pointer: "/filter/microchip" }, { pointer: null }, { pointer: "/filter/notes/$exists" }]) {
    const outcome = await runConformance(rejectingExistsOn("microchip", wrong), suite, { capabilities });
    assert.equal(resultFor(outcome, "c02").pass, false, JSON.stringify(wrong));
  }
  // A pointer into the filter, rather than into the request body, names the same clause.
  const relative = await runConformance(rejectingExistsOn("microchip", { pointer: "/microchip/$exists" }), suite, { capabilities });
  assert.equal(relative.failed, 0);
  // So does a bare condition rather than a problem type URI, thrown as the problem itself.
  const bare = await runConformance((records, filter) => {
    if (filter.microchip?.$exists !== undefined) throw { type: "unsupported-operator", pointer: "/filter/microchip/$exists" };
    return oracle(records, filter);
  }, suite, { capabilities });
  assert.equal(bare.failed, 0);
});

test("any operator can be declined, logical operators through logicalOperators", async () => {
  // $isNull, which 0006 could not excuse, is declined like any other operator.
  const isNull = (records, filter) => {
    if (filter.microchip?.$isNull !== undefined) throw problem("unsupported-operator", "/filter/microchip/$isNull");
    return oracle(records, filter);
  };
  assert.deepEqual(failedIds(await runConformance(isNull, suite, { capabilities: declining({ microchip: ["$isNull"] }) })), []);
  assert.deepEqual(failedIds(await runConformance(isNull, suite, { capabilities: declining({ microchip: ["$exists"] }) })), ["c01"]);

  const noOr = (records, filter) => {
    if (Object.hasOwn(filter, "$or")) throw problem("unsupported-operator", "/filter/$or");
    return oracle(records, filter);
  };
  const withOr = suite.vectors.filter((v) => Object.hasOwn(v.filter, "$or")).map((v) => v.id);
  assert.ok(withOr.length > 0, "core has a vector with a top-level $or");
  const declined = await runConformance(noOr, suite, { capabilities: declining({}, { logicalOperators: ["$and", "$nor", "$not"] }) });
  assert.equal(declined.failed, 0);
  assert.deepEqual(declined.results.filter((r) => r.rejected).map((r) => r.rejected.operator), withOr.map(() => "$or"));
  // Absent, logicalOperators means all four, so the rejection fails.
  assert.deepEqual(failedIds(await runConformance(noOr, suite, { capabilities: declining({}) })), withOr);
});

test("a scalar shorthand is declined as $eq", async () => {
  const vector = { id: "z01", title: "shorthand", filter: { status: "sold" }, expect: ["p04"] };
  const one = { ...suite, vectors: [vector] };
  const evaluate = () => { throw problem("unsupported-operator", "/filter/status"); };
  const outcome = await runConformance(evaluate, one, { capabilities: declining({ status: ["$eq"] }) });
  assert.equal(outcome.failed, 0);
  assert.equal(outcome.results[0].rejected.operator, "$eq");
  assert.equal((await runConformance(evaluate, one, { capabilities: declining({ status: ["$ne"] }) })).failed, 2);
});

test("an answer is still checked against expect, whatever the document declines", async () => {
  const outcome = await runConformance((records, filter) => (filter.microchip?.$exists !== undefined ? [] : oracle(records, filter)), suite, { capabilities: declining({ microchip: ["$exists"] }) });
  assert.deepEqual(failedIds(outcome), ["c02"]);
});

test("inside a quantifier a rejection can't be matched against the document, and fails (§3.5)", async () => {
  const collections = JSON.parse(readFileSync(join(root, "conformance", "collections.json"), "utf8"));
  const key = new Map(collections.vectors.map((v) => [JSON.stringify(v.filter), v.expect]));
  const evaluate = (_records, filter) => {
    if (JSON.stringify(filter).includes('"boosterDue":{"$exists"')) throw problem("unsupported-operator", "/filter/vaccinations/$some/boosterDue/$exists");
    return key.get(JSON.stringify(filter));
  };
  // Even a document that declines $exists on the array itself doesn't reach its elements' members.
  for (const without of [{}, { vaccinations: ["$exists"] }]) {
    assert.deepEqual(failedIds(await runConformance(evaluate, collections, { capabilities: capabilitiesFor(collections.records, without) })), ["b09", "b10"]);
  }
});

test("clausesOf finds every operator through each member that holds a filter, a constraint or an operand", () => {
  const found = clausesOf({
    $and: [{ a: { $exists: true } }, { $not: { "b/c~d": { $not: { $exists: false } } } }],
    $or: [{ $$rate: "x" }],
    tags: { $some: { $eq: "calm" } },
    items: { $every: { $not: { sku: { $in: [1, { $field: "other" }] } } } },
    notes: { $eq: { $literal: { x: { $exists: true } } } },
  });
  assert.deepEqual(found.map((c) => [c.operator, c.path, c.pointer]), [
    ["$and", null, "/$and"],
    ["$exists", "a", "/$and/0/a/$exists"],
    ["$not", null, "/$and/1/$not"],
    ["$not", "b/c~d", "/$and/1/$not/b~1c~0d/$not"],
    ["$exists", "b/c~d", "/$and/1/$not/b~1c~0d/$not/$exists"],
    ["$or", null, "/$or"],
    ["$eq", "$$rate", "/$or/0/$$rate"],
    ["$some", "tags", "/tags/$some"],
    ["$eq", "tags", "/tags/$some/$eq"],
    ["$every", "items", "/items/$every"],
    ["$not", null, "/items/$every/$not"],
    ["$in", "items.sku", "/items/$every/$not/sku/$in"],
    ["$field", "items.sku", "/items/$every/$not/sku/$in/1/$field"],
    ["$eq", "notes", "/notes/$eq"],
    ["$literal", "notes", "/notes/$eq/$literal"],
  ]);
});

test("the CLI takes --capabilities as a file or a URL, and reads a rejection from a module's throw or a 400 body", async () => {
  const declines = join(mkdtempSync(join(tmpdir(), "op-capabilities-")), "capabilities.json");
  writeFileSync(declines, JSON.stringify(declining({ microchip: ["$exists"] })));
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
  const ok = await cli("--module", conflating, "--capabilities", declines);
  assert.equal(ok.code, 0, ok.stdout);
  assert.match(ok.stdout, /^Rejections checked against the capability document .*capabilities\.json$/m);
  assert.match(ok.stdout, /^ok {4}c02 .*\(declined \$exists on microchip: unsupported-operator at \/filter\/microchip\/\$exists\)$/m);
  assert.match(ok.stdout, /passed \(1 by rejection\), 0 failed\n"core" can't be listed in profiles \(SPEC\.md §2\.1\): a vector passed only by declining an operator\.\n$/);
  assert.equal((await cli("--module", conflating)).code, 1, "without --capabilities the rejection fails c02");
  assert.equal((await cli("--module", conflating, "--capabilities", join(tmpdir(), "no-such-capabilities.json"))).code, 2);

  const server = createServer((req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(readFileSync(declines));
      return;
    }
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
    const base = `http://127.0.0.1:${server.address().port}/pets`;
    const outcome = await cli("--url", `${base}/search`, "--capabilities", `${base}/capabilities`, "--json");
    assert.equal(outcome.code, 0, outcome.stdout);
    const json = JSON.parse(outcome.stdout);
    assert.equal(json.rejected, 1);
    assert.equal(json.claimable, false);
    assert.equal((await cli("--url", `${base}/search`)).code, 1);
  } finally {
    server.close();
  }
});

test("--canonical sends the object form, for a path that declines the shorthand (§4.7)", async () => {
  // The canonical form is a fixed point, so a filter that changes under it held a shorthand.
  const hasShorthand = (filter) => JSON.stringify(canonicalFilter(filter)) !== JSON.stringify(filter);
  const key = new Map(suite.vectors.map((v) => [JSON.stringify(canonicalFilter(v.filter)), v.expect]));
  const evaluate = (_records, filter) => {
    if (hasShorthand(filter)) throw problem("unsupported-operator", "/filter");
    return key.get(JSON.stringify(filter));
  };
  assert.ok(failedIds(await runConformance(evaluate, suite)).length > 0, "the shorthand vectors fail without --canonical");
  assert.equal((await runConformance(evaluate, suite, { canonical: true })).failed, 0);
  assert.deepEqual(canonicalFilter({ a: 1, $or: [{ b: null }], c: { $some: { d: "x" }, $not: { $eq: 2 } }, e: { $eq: { $literal: { f: 1 } } } }),
    { a: { $eq: 1 }, $or: [{ b: { $eq: null } }], c: { $some: { d: { $eq: "x" } }, $not: { $eq: 2 } }, e: { $eq: { $literal: { f: 1 } } } });
});
