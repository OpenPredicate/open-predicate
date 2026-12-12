/**
 * delivery.test.mjs — the flattenings deliver what they claim to.
 *
 * `dereference` is kept as it was, because the September run sent it, and this pins its defect so
 * the README's account of it stays true. `flattenAtRecursion` is the one to use: it may stub only
 * where a filter re-enters itself.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { delivered } from "./subagent.mjs";

const STUB = /same shape as the (parent|whole filter)/;

/** JSON Pointer-ish paths to every stubbed node. */
function stubs(schema) {
  const found = [];
  const walk = (node, path) => {
    if (!node || typeof node !== "object") return;
    if (typeof node.description === "string" && STUB.test(node.description) && Object.keys(node).length <= 3) found.push(path);
    for (const [key, value] of Object.entries(node)) walk(value, `${path}/${key}`);
  };
  walk(schema, "");
  return found;
}

const filterOf = (shape) => delivered(shape).input_schema.properties.filter;

test("neither flattening leaves a $ref", () => {
  for (const shape of ["jql-generated", "jql-recursion"]) {
    assert.doesNotMatch(JSON.stringify(filterOf(shape)), /"\$ref"/, shape);
  }
});

test("flattenAtRecursion stubs only the operands of $and, $or and $nor", () => {
  const paths = stubs(filterOf("jql-recursion"));
  assert.ok(paths.length > 0);
  for (const p of paths) assert.match(p, /\/\$(and|or|nor)\/items$/, p);
});

test("flattenAtRecursion keeps every field's operand and a vaccination's fields", () => {
  const filter = filterOf("jql-recursion");
  assert.doesNotMatch(JSON.stringify(filter.properties.status), STUB);
  const some = JSON.stringify(filter.properties.vaccinations);
  for (const field of ["vaccine", "administeredAt", "boosterDue"]) assert.ok(some.includes(`"${field}"`), field);
});

test("dereference, as the September run sent it, stubs non-recursive operands", () => {
  const paths = stubs(filterOf("jql-generated"));
  assert.ok(paths.some((p) => /\/status\/.*\$eq$/.test(p)), "the $eq operand on status is a stub");
  assert.ok(paths.length > 100, `${paths.length} stubs`);
});
