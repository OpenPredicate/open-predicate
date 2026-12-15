/**
 * evaluate.mjs — an in-memory evaluator for the profiles `../pet.filter.json` offers:
 * `core`, `strings`, `ranges` and `collections` (SPEC.md §2.1).
 *
 * It decides which records a filter matches. It does not validate the filter: server.mjs does
 * that first, so this file can assume a filter the generated schema accepted. Anything outside
 * those four profiles throws rather than being skipped, because dropping a clause widens the
 * result set (§2.1).
 *
 * It has no imports, so the conformance runner can load it as it is:
 *
 *   npx @open-predicate/open-predicate conformance --module examples/http-server/evaluate.mjs --profile strings
 *
 * TRUE, FALSE and UNKNOWN are `true`, `false` and `null` (§4.1). A record matches only on TRUE.
 */

const MISSING = Symbol("missing");

const and3 = (values) => (values.includes(false) ? false : values.includes(null) ? null : true);
const or3 = (values) => (values.includes(true) ? true : values.includes(null) ? null : false);
const not3 = (value) => (value === null ? null : !value);

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isFieldKey = (key) => !key.startsWith("$") || key.startsWith("$$");

/** §3.2: keys split on `.`, `\.` is a literal dot, a leading `$$` a literal `$`, `[n]` an index. */
export function parsePath(path) {
  const segments = [];
  let key = "";
  const flush = () => {
    if (key !== "") segments.push(key);
    key = "";
  };
  for (let i = path.startsWith("$$") ? 1 : 0; i < path.length; i += 1) {
    const ch = path[i];
    if (ch === "\\" && path[i + 1] === ".") {
      key += ".";
      i += 1;
    } else if (ch === ".") {
      flush();
    } else if (ch === "[") {
      flush();
      const end = path.indexOf("]", i);
      segments.push(Number(path.slice(i + 1, end)));
      i = end;
    } else {
      key += ch;
    }
  }
  flush();
  return segments;
}

/** §3.4: a path that does not exist, or runs into a value it cannot traverse, resolves to nothing. */
function resolve(record, path) {
  let node = record;
  for (const segment of parsePath(path)) {
    if (typeof segment === "number") {
      if (!Array.isArray(node) || segment >= node.length) return MISSING;
    } else if (!isObject(node) || !Object.hasOwn(node, segment)) {
      return MISSING;
    }
    node = node[segment];
  }
  return node;
}

/** §5.1: structural equality. Member order is ignored; array order is not. */
function same(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  }
  if (isObject(a) || isObject(b)) {
    if (!isObject(a) || !isObject(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
  }
  return a === b;
}

/** §5.1, §4.2: absence is UNKNOWN; a null value is UNKNOWN unless the operand is null too. */
function eq(value, operand) {
  if (value === MISSING) return null;
  if (value === null) return operand === null ? true : null;
  return same(value, operand);
}

/** §5.2: strings order by Unicode code point, which is not JavaScript's UTF-16 `<`. */
function compareStrings(a, b) {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i += 1) {
    const d = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/** §5.2: defined for two numbers or two strings; anything else is UNKNOWN. */
function order(value, operand, test) {
  if (typeof value === "number" && typeof operand === "number") return test(value - operand);
  if (typeof value === "string" && typeof operand === "string") return test(compareStrings(value, operand));
  return null;
}

/** §5.5: a `$like` pattern as an anchored regular expression. server.mjs has rejected bad escapes. */
function likeToRegExp(pattern, caseInsensitive) {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "\\") source += pattern[++i].replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
    else if (ch === "%") source += "[\\s\\S]*";
    else if (ch === "_") source += "[\\s\\S]";
    else source += ch.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, caseInsensitive ? "iu" : "u");
}

const onString = (value, test) => (typeof value === "string" ? test(value) : null);
const like = (caseInsensitive) => (v, o) => onString(v, (s) => likeToRegExp(o, caseInsensitive).test(s));

/**
 * §5.3: `$between` is `value >= lo AND value <= hi`, and mixed-type bounds are UNKNOWN. An empty
 * range (`lo > hi`) is FALSE for every value, a missing, null or mistyped one included.
 */
function between(value, [lo, hi]) {
  if (typeof lo !== typeof hi) return null;
  if (order(lo, hi, (d) => d > 0)) return false;
  return and3([order(value, lo, (d) => d >= 0), order(value, hi, (d) => d <= 0)]);
}

/**
 * §5.8: a quantifier's operand is a Filter or a constraint object. The first member that can only
 * be one of them decides, looking through `$not`; with no such member it is a constraint.
 */
export const isFilterOperand = (node) => classify(node) ?? false;

/** true for a Filter, false for a constraint object, undefined while nothing has decided. */
function classify(node) {
  for (const [key, member] of Object.entries(node)) {
    if (isFieldKey(key) || key === "$and" || key === "$or" || key === "$nor") return true;
    if (key === "$not" && isObject(member)) {
      const inner = classify(member);
      if (inner !== undefined) return inner;
      continue;
    }
    return false;
  }
  return undefined;
}

/** §5.8: the quantifiers are two-valued over elements: an UNKNOWN element does not satisfy. */
function elementTest(operand) {
  return isObject(operand) && isFilterOperand(operand)
    ? (element) => filter(element, operand) === true
    : (element) => constraint(element, operand) === true;
}

const onArray = (value, test) => (Array.isArray(value) ? test(value) : null);

const OPERATORS = {
  // core
  $eq: eq,
  $ne: (v, o) => not3(eq(v, o)),
  $in: (v, o) => or3(o.map((m) => eq(v, m))),
  $nin: (v, o) => not3(or3(o.map((m) => eq(v, m)))),
  $gt: (v, o) => order(v, o, (d) => d > 0),
  $gte: (v, o) => order(v, o, (d) => d >= 0),
  $lt: (v, o) => order(v, o, (d) => d < 0),
  $lte: (v, o) => order(v, o, (d) => d <= 0),
  $exists: (v, o) => (v !== MISSING) === o, // §4.2: total, never UNKNOWN
  $isNull: (v, o) => (v === MISSING ? null : (v === null) === o),
  // strings (§5.5, §5.6)
  $like: like(false),
  $nlike: (v, o) => not3(like(false)(v, o)),
  $ilike: like(true),
  $nilike: (v, o) => not3(like(true)(v, o)),
  $startsWith: (v, o) => onString(v, (s) => s.startsWith(o)),
  $endsWith: (v, o) => onString(v, (s) => s.endsWith(o)),
  $contains: (v, o) => onString(v, (s) => s.includes(o)),
  // ranges (§5.3)
  $between: between,
  $nbetween: (v, o) => not3(between(v, o)),
  // collections (§5.8)
  $some: (v, o) => onArray(v, (a) => a.some(elementTest(o))),
  $every: (v, o) => onArray(v, (a) => a.every(elementTest(o))),
  $hasAll: (v, o) => onArray(v, (a) => o.every((m) => a.some((e) => same(e, m)))),
  $size: (v, o) => onArray(v, (a) => constraint(a.length, o)),
};

/** A constraint on one value. A bare scalar is `$eq` (§5.1); siblings are ANDed (§4.4). */
function constraint(value, c) {
  if (!isObject(c)) return eq(value, c);
  const parts = [];
  for (const [op, operand] of Object.entries(c)) {
    if (op === "$unknownAs") continue;
    if (op === "$not") parts.push(not3(constraint(value, operand))); // §5.13
    else if (OPERATORS[op]) parts.push(OPERATORS[op](value, operand));
    else throw new Error(`${op} is not implemented by this evaluator`);
  }
  const result = and3(parts);
  // §4.6: $unknownAs resolves the UNKNOWN of its own constraint object, after any $not.
  return result === null && typeof c.$unknownAs === "boolean" ? c.$unknownAs : result;
}

/** A filter over a record, or over one element inside a quantifier (§3.4, §5.9). */
function filter(record, f) {
  const parts = [];
  for (const [key, member] of Object.entries(f)) {
    if (key === "$and") parts.push(and3(member.map((g) => filter(record, g))));
    else if (key === "$or") parts.push(or3(member.map((g) => filter(record, g))));
    else if (key === "$nor") parts.push(not3(or3(member.map((g) => filter(record, g)))));
    else if (key === "$not") parts.push(not3(filter(record, member)));
    else if (isFieldKey(key)) parts.push(constraint(resolve(record, key), member));
    else throw new Error(`${key} is not implemented by this evaluator`);
  }
  return and3(parts);
}

/** The records the filter matches. */
export function evaluate(records, f) {
  return records.filter((record) => filter(record, f) === true);
}
