/**
 * http-example.test.mjs — examples/http-server does what its README says.
 *
 * The evaluator passes the conformance vectors of every profile `pet.filter.json` offers, each of
 * the five SPEC.md §8 conditions comes back with its pointer, and the server answers the requests
 * `openapi-3.1-post-search.yaml` shows as examples.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { runConformance } from "../tools/conformance.mjs";
import { evaluate } from "../examples/http-server/evaluate.mjs";
import { createSearchServer, search } from "../examples/http-server/server.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const json = (p) => JSON.parse(readFileSync(join(root, p), "utf8"));
const offered = json("examples/pet.capabilities.json").profiles;

for (const profile of offered) {
  test(`the evaluator passes the ${profile} conformance vectors`, async () => {
    const outcome = await runConformance(evaluate, json(`conformance/${profile}.json`));
    assert.equal(outcome.failed, 0, JSON.stringify(outcome.results.filter((r) => !r.pass), null, 2));
  });
}

const post = (body) => search(typeof body === "string" ? body : JSON.stringify(body));

test("a filter returns the matching pets, without the fields the API does not expose", () => {
  const { status, page } = post({ filter: { status: "available", species: "cat" } });
  assert.equal(status, 200);
  assert.ok(page.data.length > 0);
  for (const pet of page.data) {
    assert.equal(pet.species, "cat");
    assert.ok(!("internalNotes" in pet));
  }
});

const REJECTED = [
  ["a repeated member", '{"filter": {"weightKg": {"$gt": 1, "$gt": 9}}}', "malformed-query", "/filter/weightKg/$gt"],
  ["a misspelled operator", { filter: { name: { $eqq: "Ada" } } }, "malformed-query", "/filter/name/$eqq"],
  ["a body with no filter", { limit: 5 }, "malformed-query", ""],
  ["a field that is not queryable", { filter: { internalNotes: "x" } }, "unknown-field", "/filter/internalNotes"],
  ["an operator outside the profiles offered", { filter: { name: { $regex: "^A" } } }, "unsupported-operator", "/filter/name/$regex"],
  ["a value outside a closed domain", { filter: { status: "Available" } }, "invalid-operand", "/filter/status"],
  ["a malformed $like escape", { filter: { name: { $like: "a\\b" } } }, "invalid-operand", "/filter/name/$like"],
  ["a trailing $like backslash", { filter: { name: { $ilike: "a\\\\\\" } } }, "invalid-operand", "/filter/name/$ilike"],
  ["nesting past maxDepth", { filter: Array.from({ length: 10 }).reduce((f) => ({ $not: f }), { neutered: true }) }, "query-too-complex", "/filter"],
  // §7: a quantifier counts like any other clause, and so does what it holds.
  ["clauses past maxClauses inside a quantifier", { filter: { vaccinations: { $some: { $or: Array.from({ length: 120 }, () => ({ vaccine: "rabies" })) } } } }, "query-too-complex", "/filter"],
  ["nesting past maxDepth inside a quantifier", { filter: { vaccinations: { $some: Array.from({ length: 9 }).reduce((f) => ({ $not: f }), { vaccine: "rabies" }) } } }, "query-too-complex", "/filter"],
];

for (const [name, body, condition, pointer] of REJECTED) {
  test(`rejects ${name} with ${condition}`, () => {
    const { status, problem } = post(body);
    assert.equal(status, 400);
    assert.equal(problem.type, `https://openpredicate.tech/problems/${condition}`);
    assert.equal(problem.pointer, pointer);
  });
}

test("well-formed $like escapes pass", () => {
  for (const pattern of ["50\\%%", "a\\_b", "back\\\\slash"]) {
    assert.equal(post({ filter: { name: { $like: pattern } } }).status, 200, pattern);
  }
});

test("a rejection carries what the client needs to fix it (SPEC.md §8)", () => {
  assert.ok(post({ filter: { colour: "red" } }).problem.queryableFields.includes("status"));
  assert.ok(!post({ filter: { colour: "red" } }).problem.queryableFields.includes("vaccinations.vaccine"));
  // Inside a quantifier, the members of that array's elements, as they are written there (§8).
  const inside = post({ filter: { vaccinations: { $some: { $and: [{ vacine: "rabies" }] } } } }).problem;
  assert.equal(inside.type, "https://openpredicate.tech/problems/unknown-field");
  assert.equal(inside.pointer, "/filter/vaccinations/$some/$and/0/vacine");
  assert.deepEqual(inside.queryableFields, ["vaccine", "administeredAt", "boosterDue"]);
  assert.deepEqual(post({ filter: { status: "Available" } }).problem.accepted, ["available", "pending", "sold"]);
});

test("the server answers the OpenAPI document's example requests over HTTP", async () => {
  const doc = readFileSync(join(root, "examples", "openapi-3.1-post-search.yaml"), "utf8");
  assert.match(doc, /\/pets\/search:/);
  const server = createSearchServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/pets/search`;
  try {
    const compound = {
      filter: {
        $and: [
          { status: "available" },
          { $or: [{ species: { $in: ["cat", "dog"] } }, { tags: { $some: { $in: ["rescue", "senior"] } } }] },
          { born: { $gte: "2020-01-01" } },
        ],
      },
    };
    for (const body of [{ filter: { status: "available" } }, compound]) {
      const response = await fetch(url, { method: "POST", body: JSON.stringify(body) });
      assert.equal(response.status, 200);
      assert.ok(Array.isArray((await response.json()).data));
    }
    const bad = await fetch(url, { method: "POST", body: '{"filter": {"name": {"$regex": "^A"}}}' });
    assert.equal(bad.status, 400);
    assert.equal(bad.headers.get("content-type"), "application/problem+json");
    assert.equal((await fetch(url)).status, 405);
  } finally {
    server.close();
  }
});

test("the server publishes its capability document at GET /pets/capabilities (SPEC.md §2.2)", async () => {
  const server = createSearchServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const first = await fetch(`${base}/pets/capabilities`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("content-type"), "application/json");
    assert.deepEqual(await first.json(), { ...json("examples/pet.capabilities.json"), collation: "unicode-simple-case-folding" });
    const etag = first.headers.get("etag");
    assert.match(etag, /^"[^"]+"$/);

    const again = await fetch(`${base}/pets/capabilities`, { headers: { "if-none-match": etag } });
    assert.equal(again.status, 304);
    assert.equal(again.headers.get("etag"), etag);
    const weak = await fetch(`${base}/pets/capabilities`, { headers: { "if-none-match": `"other", W/${etag}` } });
    assert.equal(weak.status, 304);
    const stale = await fetch(`${base}/pets/capabilities`, { headers: { "if-none-match": '"other"' } });
    assert.equal(stale.status, 200);
    assert.equal((await fetch(`${base}/pets/capabilities`, { method: "POST" })).status, 405);

    // The describedby link is on the search responses, the 400s included, and resolves to the document.
    for (const body of ['{"filter": {"status": "available"}}', '{"filter": {"name": {"$regex": "^A"}}}']) {
      const response = await fetch(`${base}/pets/search`, { method: "POST", body });
      const link = response.headers.get("link");
      const target = /^<([^>]+)>;\s*rel="describedby"$/.exec(link ?? "")?.[1];
      assert.ok(target, `no describedby link on a ${response.status}: ${link}`);
      assert.equal((await fetch(new URL(target, base))).headers.get("etag"), etag);
    }
  } finally {
    server.close();
  }
});
