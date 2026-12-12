/**
 * conformance.test.mjs — the conformance vectors are well-formed, and they cover what they claim.
 *
 * The vectors in conformance/ are for implementations other than this repository's, so nothing
 * here evaluates them; experiments/filter-to-sql/conformance.test.mjs does that. These tests
 * check the vectors themselves: the file matches its format, every filter is valid OpenPredicate,
 * every filter stays inside the file's profile, every operator of that profile is exercised, and
 * every answer names records that exist.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("core.json matches the vector format", () => {
  assert.ok(validFormat(core), ajv.errorsText(validFormat.errors));
});

test("core.json was written against the grammar version in the schema's $id", () => {
  assert.ok(schema.$id.includes(`/v${core.grammar}/`), `${core.grammar} is not the version in ${schema.$id}`);
});

test("every vector's filter is valid OpenPredicate", () => {
  const invalid = core.vectors.filter((v) => !validFilter(v.filter)).map((v) => v.id);
  assert.deepEqual(invalid, []);
});

test("every vector stays inside its profile, and every operator in the profile is exercised", () => {
  const profile = new Set(schema["x-profiles"][core.profile]);
  const used = new Set();
  for (const v of core.vectors) {
    for (const op of operatorsIn(v.filter)) {
      assert.ok(profile.has(op), `${v.id} uses ${op}, which is not in ${core.profile}`);
      used.add(op);
    }
  }
  assert.deepEqual([...profile].filter((op) => !used.has(op)), [], "operators no vector exercises");
});

test("ids are unique, and every expected id is a record", () => {
  const records = core.records.map((r) => r.id);
  assert.equal(new Set(records).size, records.length, "duplicate record id");
  const ids = core.vectors.map((v) => v.id);
  assert.equal(new Set(ids).size, ids.length, "duplicate vector id");
  for (const v of core.vectors) {
    for (const id of v.expect) assert.ok(records.includes(id), `${v.id} expects ${id}, which is not a record`);
  }
});

test("the vectors reach three-valued logic and missing-versus-null, and cite only real sections", () => {
  const cited = new Set(core.vectors.flatMap((v) => v.sections ?? []));
  for (const s of cited) assert.ok(sections.has(s), `a vector cites ${s}, which SPEC.md does not have`);
  for (const s of ["§4.1", "§4.2"]) assert.ok(cited.has(s), `no vector cites ${s}`);
});
