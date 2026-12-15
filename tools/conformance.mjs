/**
 * conformance.mjs — run the conformance vectors against an implementation.
 *
 * Usage:
 *   open-predicate-generate conformance --module <file.mjs> [--profile <name> | --vectors <file.json>] [--capabilities <file|url>] [--json]
 *   open-predicate-generate conformance --url <endpoint>    [--profile <name> | --vectors <file.json>] [--capabilities <file|url>] [--json]
 *
 * From the registry: `npx @open-predicate/open-predicate conformance …`.
 *
 * --module  An ES module exporting `evaluate(records, filter)` (or a default export of that
 *           function). It returns, or resolves to, the matching records or their ids.
 * --url     An endpoint that answers `POST { "filter": … }` with the matching records or ids:
 *           a JSON array, or an object holding one under `items`, `data` or `results`. The
 *           service must be serving exactly the vector file's `records`; this command cannot
 *           load them for you.
 * --profile The package's vectors for one SPEC.md §2.1 profile: core (the default), strings, regex,
 *           ranges, types, collections or refs. A profile's vectors use core operators too. text
 *           has none, because §5.12 leaves free-text matching to the server.
 * --vectors A vector file of your own, in conformance/vectors.schema.json's format.
 * --capabilities <file|url>
 *           The capability document (SPEC.md §2.2) of the implementation under test, as a file or
 *           a URL, published or not: here it declares what the implementation declines. SPEC.md
 *           §2.1 lets an implementation decline any operator, provided it rejects it with
 *           unsupported-operator. With this flag, a vector also passes when the filter is rejected with unsupported-operator and a
 *           pointer to a clause the document declines: an operator missing from that path's
 *           `operators`, a logical operator missing from `logicalOperators`, or a scalar
 *           shorthand, as $eq. A member of an array's elements has no entry of its own (§3.5),
 *           so a rejection inside $some or $every can't be matched and fails.
 *           Without it, every rejection fails. An answer is always checked against `expect`.
 *           The runner reads a rejection from what the module throws, or from the body of a
 *           non-2xx response: an object with a `type` (a problem type URI or the bare condition)
 *           and a `pointer`, at the top level or under `problem`. The pointer may be into the
 *           request body (/filter/microchip/$exists) or into the filter (/microchip/$exists).
 * --canonical
 *           Send every filter in its canonical form (SPEC.md §4.7): each scalar shorthand becomes
 *           {"$eq": …}. For an implementation that declines the shorthand while accepting $eq,
 *           which §4.7 allows. The answers are the same either way.
 * --json    One JSON object on stdout instead of the report.
 *
 * Exits 0 when every vector passes, 1 when any fails, 2 on a usage error. The report also says
 * whether the profile can be listed in the capability document's `profiles`: only when every
 * vector passed by answer, none by rejection.
 *
 * After the vectors it runs the first one again. A vector that damaged the store, as an
 * interpolated `DROP TABLE` would, then shows up as a failure of its own rather than as a run of
 * unrelated ones.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
export const VECTORS_DIR = join(here, "..", "conformance");
export const DEFAULT_VECTORS = join(VECTORS_DIR, "core.json");
export const PROFILES = ["core", "strings", "regex", "ranges", "types", "collections", "refs"];

/** The ids in an answer, which may be records or ids. */
function idsOf(answer) {
  const list = Array.isArray(answer)
    ? answer
    : answer && typeof answer === "object"
      ? (answer.items ?? answer.data ?? answer.results)
      : undefined;
  if (!Array.isArray(list)) {
    throw new Error("expected an array of records or ids, or an object with items, data or results");
  }
  return list.map((item) => (item && typeof item === "object" ? item.id : item));
}

const sameSet = (a, b) => a.length === b.length && new Set(a).size === a.length && a.every((x) => b.includes(x));

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isPath = (key) => !key.startsWith("$") || key.startsWith("$$");
const pointerTo = (segments) => segments.map((s) => `/${String(s).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");

const LOGICAL = ["$and", "$or", "$nor", "$not"];

/** Whether a quantifier's operand is a Filter over the element's members rather than a constraint on it. */
const isFilterShaped = (node) =>
  Object.entries(node).some(([key, value]) => isPath(key) || key === "$and" || key === "$or" || key === "$nor" || (key === "$not" && isObject(value) && isFilterShaped(value)));
const REFS = ["$field", "$literal"];

/**
 * A filter in its canonical form (SPEC.md §4.7): every scalar shorthand replaced by a constraint
 * object holding `$eq`, at the record's level, inside the logical operators, and inside the filter
 * of a `$some` or `$every`. A `$literal` operand is data and is left alone.
 */
export function canonicalFilter(filter) {
  const inFilter = (node) => {
    if (!isObject(node)) return node;
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === "$and" || key === "$or" || key === "$nor") out[key] = Array.isArray(value) ? value.map(inFilter) : value;
      else if (key === "$not") out[key] = inFilter(value);
      else if (isPath(key)) out[key] = isObject(value) ? inConstraint(value) : { $eq: value };
      else out[key] = value;
    }
    return out;
  };
  const inConstraint = (node) => {
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === "$not" && isObject(value)) out[key] = inConstraint(value);
      else if ((key === "$some" || key === "$every") && isObject(value)) out[key] = isFilterShaped(value) ? inFilter(value) : inConstraint(value);
      else out[key] = value;
    }
    return out;
  };
  return inFilter(filter);
}

/**
 * Every clause in a filter that an implementation could decline (SPEC.md §2.1): each operator,
 * logical operator, scalar shorthand (as `$eq`, §4.7) and `$field` or `$literal` operand, with a
 * JSON Pointer to it from the filter's root and the path it is on. A member of an array's elements
 * is named by the array's path, a dot, and its path within the element, for the report: the
 * capability document lists no such entry, because the member is exposed with the array (§3.5). It is null for a logical operator, which
 * is on no path. Only members that hold filters, constraints or operands are walked. A key inside a
 * `$literal` object is data, not a path.
 */
export function clausesOf(filter) {
  const found = [];
  const named = (within, key) => (within === null ? key : `${within}.${key}`);
  const inFilter = (node, at, within) => {
    if (!isObject(node)) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "$and" || key === "$or" || key === "$nor") {
        found.push({ operator: key, path: null, pointer: pointerTo([...at, key]) });
        if (Array.isArray(value)) value.forEach((member, i) => inFilter(member, [...at, key, i], within));
      } else if (key === "$not") {
        found.push({ operator: key, path: null, pointer: pointerTo([...at, key]) });
        inFilter(value, [...at, key], within);
      } else if (isPath(key)) {
        const path = named(within, key);
        if (isObject(value)) inConstraint(value, [...at, key], path);
        else found.push({ operator: "$eq", path, pointer: pointerTo([...at, key]), shorthand: true });
      }
    }
  };
  const inOperand = (node, at, path) => {
    if (Array.isArray(node)) node.forEach((member, i) => inOperand(member, [...at, i], path));
    else if (isObject(node)) {
      for (const key of REFS) if (Object.hasOwn(node, key)) found.push({ operator: key, path, pointer: pointerTo([...at, key]) });
    }
  };
  const inConstraint = (node, at, path) => {
    for (const [key, value] of Object.entries(node)) {
      if (!key.startsWith("$")) continue;
      found.push({ operator: key, path, pointer: pointerTo([...at, key]) });
      if (key === "$not") {
        if (isObject(value)) inConstraint(value, [...at, key], path);
      } else if (key === "$some" || key === "$every") {
        // The operand is a Filter over the element's members or a constraint on the element
        // itself, which the capability document describes under the array's own path.
        if (isObject(value)) {
          if (isFilterShaped(value)) inFilter(value, [...at, key], path);
          else inConstraint(value, [...at, key], path);
        }
      } else inOperand(value, [...at, key], path);
    }
  };
  inFilter(filter, [], null);
  return found;
}

/**
 * Whether a capability document declines `clause`, or a reason it can't tell. A path the
 * document doesn't list would be an unknown-field, not an unsupported-operator.
 */
function declines(capabilities, clause) {
  if (clause.path === null) {
    const accepted = capabilities.logicalOperators ?? LOGICAL;
    return accepted.includes(clause.operator) ? `the capability document lists ${clause.operator} in logicalOperators` : true;
  }
  const entry = capabilities.fields?.[clause.path];
  if (!isObject(entry) || !Array.isArray(entry.operators)) return `the capability document has no field "${clause.path}"`;
  return entry.operators.includes(clause.operator) ? `the capability document lists ${clause.operator} for "${clause.path}"` : true;
}

/** The §8 condition and pointer a rejection carries, or null when it carries no condition. */
function rejectionOf(error) {
  for (const candidate of [error, error?.problem, error?.cause]) {
    if (!isObject(candidate)) continue;
    const type = candidate.type ?? candidate.condition;
    if (typeof type === "string") return { condition: type.split("/").at(-1), pointer: candidate.pointer };
  }
  return null;
}

const messageOf = (error) => (error instanceof Error ? error.message : isObject(error) ? JSON.stringify(error) : String(error));

/**
 * Runs every vector through `evaluate` and reports each one. Never throws for a failing
 * implementation: a throw, a rejection or a malformed answer is that vector's failure.
 *
 * `capabilities` declares what the implementation declines, in the capability document's format
 * (SPEC.md §2.2), whether or not it publishes one. With it, a vector
 * also passes when the filter is rejected with `unsupported-operator` at a clause the document
 * declines (§2.1). Any other rejection fails, and without the document every rejection does.
 *
 * `canonical` sends each filter in its canonical form (§4.7), for an implementation that declines
 * the scalar shorthand while accepting `$eq`.
 */
export async function runConformance(evaluate, suite, { capabilities, canonical = false } = {}) {
  const results = [];
  const once = async (vector, label = vector.id) => {
    const result = { id: label, title: vector.title, sections: vector.sections ?? [], expected: [...vector.expect].sort() };
    const filter = canonical ? canonicalFilter(vector.filter) : vector.filter;
    try {
      // A fresh copy each time, so an implementation that mutates its input cannot leak state
      // from one vector into the next.
      result.actual = idsOf(await evaluate(structuredClone(suite.records), structuredClone(filter))).sort();
      result.pass = sameSet(result.actual, result.expected);
    } catch (error) {
      result.pass = false;
      result.error = messageOf(error);
      const rejection = rejectionOf(error);
      if (rejection) {
        const why = excuse(rejection, filter, capabilities);
        if (why === true) {
          const at = clauseAt(filter, rejection.pointer);
          result.pass = true;
          result.rejected = { condition: rejection.condition, pointer: rejection.pointer, operator: at.operator, path: at.path };
          delete result.error;
        } else result.error += ` (${why})`;
      }
    }
    return result;
  };
  for (const vector of suite.vectors) results.push(await once(vector));
  const recheck = await once(suite.vectors[0], `${suite.vectors[0].id} (again, after every other vector)`);
  results.push(recheck);
  const failed = results.filter((r) => !r.pass).length;
  const rejected = results.filter((r) => r.rejected).length;
  return {
    profile: suite.profile,
    grammar: suite.grammar,
    capabilities: capabilities !== undefined,
    passed: results.length - failed,
    rejected,
    failed,
    claimable: failed === 0 && rejected === 0,
    results,
  };
}

const clauseAt = (filter, pointer) =>
  typeof pointer === "string" ? clausesOf(filter).find((c) => pointer === c.pointer || pointer === `/filter${c.pointer}`) : undefined;

/** True when a rejection passes the vector, or why it doesn't. */
function excuse(rejection, filter, capabilities) {
  if (rejection.condition !== "unsupported-operator") return `only an unsupported-operator rejection can pass a vector; this was ${rejection.condition}`;
  const at = clauseAt(filter, rejection.pointer);
  if (!at) return `the pointer ${rejection.pointer ?? "(none)"} is not at an operator of this filter`;
  if (capabilities === undefined) return `declining ${at.operator} conforms only where the capability document leaves it out; pass --capabilities to check`;
  return declines(capabilities, at);
}

/** An `evaluate` that asks an HTTP endpoint. */
export function httpEvaluator(url) {
  return async (_records, filter) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ filter }),
    });
    const text = await response.text();
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
      try {
        error.problem = JSON.parse(text);
      } catch {
        // Not JSON, so it carries no condition the runner can read.
      }
      throw error;
    }
    return JSON.parse(text);
  };
}

export async function moduleEvaluator(path) {
  const mod = await import(pathToFileURL(resolve(path)).href);
  const evaluate = mod.evaluate ?? mod.default;
  if (typeof evaluate !== "function") throw new Error(`${path} exports neither evaluate nor a default function`);
  return evaluate;
}

function report({ profile, grammar, capabilities, passed, rejected, failed, claimable, results }, source) {
  const lines = [`OpenPredicate conformance: profile ${profile}, grammar ${grammar}`];
  if (capabilities) lines.push(`Rejections checked against the capability document ${source}`);
  lines.push("");
  for (const r of results) {
    if (r.pass) {
      lines.push(`ok    ${r.id}  ${r.title}${r.rejected ? `  (declined ${r.rejected.operator}${r.rejected.path === null ? "" : ` on ${r.rejected.path}`}: ${r.rejected.condition} at ${r.rejected.pointer})` : ""}`);
      continue;
    }
    lines.push(`FAIL  ${r.id}  ${r.title}${r.sections.length ? `  (SPEC.md ${r.sections.join(", ")})` : ""}`);
    if (r.error) lines.push(`        error:    ${r.error}`);
    else {
      lines.push(`        expected: ${JSON.stringify(r.expected)}`);
      lines.push(`        actual:   ${JSON.stringify(r.actual)}`);
    }
  }
  lines.push("", `${passed} passed${rejected ? ` (${rejected} by rejection)` : ""}, ${failed} failed`);
  lines.push(
    claimable
      ? `"${profile}" can be listed in the capability document's profiles.`
      : `"${profile}" can't be listed in profiles (SPEC.md §2.1): ${failed ? "a vector failed" : "a vector passed only by declining an operator"}.`,
  );
  return `${lines.join("\n")}\n`;
}

/** A capability document from a file or an http(s) URL. */
export async function loadCapabilities(source) {
  if (/^https?:\/\//.test(source)) {
    const response = await fetch(source, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${source}`);
    return response.json();
  }
  return JSON.parse(readFileSync(source, "utf8"));
}

/** The CLI. Returns the exit code rather than exiting, so it can be tested in-process. */
export async function conformanceMain(argv, { stdout = process.stdout, stderr = process.stderr } = {}) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { module: { type: "string" }, url: { type: "string" }, vectors: { type: "string" }, profile: { type: "string" }, capabilities: { type: "string" }, canonical: { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } },
    }));
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
  if (values.help) {
    stdout.write(`${readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0].replace(/^\/\*\*\n/, "").replace(/^ \* ?/gm, "").trimEnd()}\n`);
    return 0;
  }
  if (Boolean(values.module) === Boolean(values.url)) {
    stderr.write("conformance: give exactly one of --module <file.mjs> or --url <endpoint>\n");
    return 2;
  }
  if (values.profile && values.vectors) {
    stderr.write("conformance: give --profile or --vectors, not both\n");
    return 2;
  }
  if (values.profile && !PROFILES.includes(values.profile)) {
    stderr.write(`conformance: no vectors for profile "${values.profile}"; there are ${PROFILES.join(", ")}\n`);
    return 2;
  }
  const suite = JSON.parse(readFileSync(values.vectors ?? join(VECTORS_DIR, `${values.profile ?? "core"}.json`), "utf8"));
  let evaluate;
  let capabilities;
  try {
    evaluate = values.module ? await moduleEvaluator(values.module) : httpEvaluator(values.url);
    if (values.capabilities) capabilities = await loadCapabilities(values.capabilities);
  } catch (error) {
    stderr.write(`conformance: ${error.message}\n`);
    return 2;
  }
  const outcome = await runConformance(evaluate, suite, { capabilities, canonical: Boolean(values.canonical) });
  stdout.write(values.json ? `${JSON.stringify(outcome)}\n` : report(outcome, values.capabilities));
  return outcome.failed === 0 ? 0 : 1;
}
