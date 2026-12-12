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

import { DEFAULT_VECTORS, PROFILES, runConformance } from "../tools/conformance.mjs";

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
