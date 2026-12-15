/**
 * evaluate.mjs — this compiler, in the shape the conformance runner calls.
 *
 *   npx @open-predicate/open-predicate conformance --module experiments/filter-to-sql/evaluate.mjs
 *
 * It is also the smallest worked example of an adapter: whatever an implementation's own API is,
 * `evaluate(records, filter)` returning the matching ids is all the runner needs.
 */

import { isDeepStrictEqual } from "node:util";

import { DOCUMENT_BINDING, RECORDS } from "./dataset.mjs";
import { openDatabase, search } from "./harness.mjs";

const db = openDatabase();

export function evaluate(records, filter) {
  // The table is loaded once, from dataset.mjs. The vectors' records have to be the same ones,
  // or the answers would be about different data.
  if (!isDeepStrictEqual(records, RECORDS)) throw new Error("the vectors' records are not dataset.mjs's RECORDS");
  const result = search(db, filter, DOCUMENT_BINDING);
  // The problem rides on the error, so the runner can read the §8 condition and the pointer: a
  // run with --capabilities accepts an unsupported-operator rejection of an operator the capability
  // document leaves out (SPEC.md §2.1).
  if (result.problem) {
    throw Object.assign(new Error(`rejected: ${result.problem.type} at ${result.problem.pointer}`), { problem: result.problem });
  }
  return result.ids;
}
