/**
 * conformance.test.mjs — the conformance vectors are well-formed, and they cover what they claim.
 *
 * The vectors in conformance/ are for implementations other than this repository's, so nothing
 * here evaluates them; experiments/filter-to-sql/conformance.test.mjs does that. These tests
 * check the vectors themselves, file by file: each matches its format, every filter is valid
 * OpenPredicate, every filter stays inside `core` and the file's profile, every operator of that
 * profile is exercised, and every answer names records that exist.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import _Ajv2020 from "ajv/dist/2020.js";
import _addFormats from "ajv-formats";

const Ajv2020 = _Ajv2020.default ?? _Ajv2020;
const addFormats = _addFormats.default ?? _addFormats;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const json = (p) => JSON.parse(readFileSync(join(root, p), "utf8"));

const schema = json("open-predicate-schema.json");
const format = json("conformance/vectors.schema.json");
const core = json("conformance/core.json");
const files = readdirSync(join(root, "conformance"))
  .filter((f) => f.endsWith(".json") && f !== "vectors.schema.json")
  .map((f) => ({ file: f, suite: json(`conformance/${f}`) }));

const ajv = new Ajv2020({ strict: true, allowUnionTypes: true, allErrors: true });
addFormats(ajv);
// Documented OpenAPI-style extension keyword; see x-profiles in the schema.
ajv.addVocabulary(["x-profiles"]);
const validFormat = ajv.compile(format);
const validFilter = ajv.compile(schema);

/** Every `$`-prefixed member name in a filter: the operators it uses. */
function operatorsIn(value, found = new Set()) {
  if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      if (key.startsWith("$")) found.add(key);
      operatorsIn(inner, found);
    }
  }
  return found;
}

const sections = new Set(
  [...readFileSync(join(root, "SPEC.md"), "utf8").matchAll(/^#{2,3} (\d+(?:\.\d+)?)\.? /gm)].map((m) => `§${m[1]}`),
);

// `text` has no vectors: §5.12 leaves tokenisation, stemming and relevance entirely to the server,
// so there is no answer a vector could state.
const UNTESTABLE = new Set(["text"]);

test("every profile but text has a vector file, named after it", () => {
  const profiles = Object.keys(schema["x-profiles"]).filter((p) => !UNTESTABLE.has(p));
  assert.deepEqual(files.map((f) => f.file).sort(), profiles.map((p) => `${p}.json`).sort());
  for (const { file, suite } of files) assert.equal(`${suite.profile}.json`, file);
});

for (const { file, suite } of files) {
  test(`${file} matches the vector format`, () => {
    assert.ok(validFormat(suite), ajv.errorsText(validFormat.errors));
  });

  test(`${file} was written against the grammar version in the schema's $id`, () => {
    assert.ok(schema.$id.includes(`/v${suite.grammar}/`), `${suite.grammar} is not the version in ${schema.$id}`);
  });

  test(`${file}: every vector's filter is valid OpenPredicate`, () => {
    const invalid = suite.vectors.filter((v) => !validFilter(v.filter)).map((v) => v.id);
    assert.deepEqual(invalid, []);
  });

  test(`${file}: every vector stays inside core and its profile, and every operator in the profile is exercised`, () => {
    const own = new Set(schema["x-profiles"][suite.profile]);
    const allowed = new Set([...schema["x-profiles"].core, ...own]);
    const used = new Set();
    for (const v of suite.vectors) {
      for (const op of operatorsIn(v.filter)) {
        assert.ok(allowed.has(op), `${v.id} uses ${op}, which is in neither core nor ${suite.profile}`);
        used.add(op);
      }
    }
    assert.deepEqual([...own].filter((op) => !used.has(op)), [], "operators no vector exercises");
  });

  test(`${file}: ids are unique, and every expected id is a record`, () => {
    const records = suite.records.map((r) => r.id);
    assert.equal(new Set(records).size, records.length, "duplicate record id");
    const ids = suite.vectors.map((v) => v.id);
    assert.equal(new Set(ids).size, ids.length, "duplicate vector id");
    for (const v of suite.vectors) {
      for (const id of v.expect) assert.ok(records.includes(id), `${v.id} expects ${id}, which is not a record`);
    }
  });

  test(`${file}: the records are core.json's, and cited sections exist`, () => {
    assert.deepEqual(suite.records, core.records, "every file searches the same records");
    for (const s of suite.vectors.flatMap((v) => v.sections ?? [])) {
      assert.ok(sections.has(s), `a vector cites ${s}, which SPEC.md does not have`);
    }
  });
}

test("a vector id means one filter, whichever file it is in", () => {
  const seen = new Map();
  for (const { file, suite } of files) {
    for (const v of suite.vectors) {
      assert.ok(!seen.has(v.id), `${v.id} is in both ${seen.get(v.id)} and ${file}`);
      seen.set(v.id, file);
    }
  }
});

test("the core vectors reach three-valued logic and missing-versus-null", () => {
  const cited = new Set(core.vectors.flatMap((v) => v.sections ?? []));
  for (const s of ["§4.1", "§4.2"]) assert.ok(cited.has(s), `no vector cites ${s}`);
});
