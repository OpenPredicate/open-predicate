// In-memory evaluator for the OpenPredicate filter language (SPEC.md v0.4.0).
// Implements the `core` profile (§2.1) and the `ranges` operators of §5.3,
// plus `$field` / `$literal` in operand position (see READINGS, §5.4).
// Any other operator throws an Error.

const T = "T";
const F = "F";
const U = "U";

const MISSING = Symbol("missing");

// ---------------------------------------------------------------------------
// Three-valued logic (§4.1)

function and3(a, b) {
  if (a === F || b === F) return F;
  if (a === U || b === U) return U;
  return T;
}

function or3(a, b) {
  if (a === T || b === T) return T;
  if (a === U || b === U) return U;
  return F;
}

function not3(a) {
  if (a === T) return F;
  if (a === F) return T;
  return U;
}

// ---------------------------------------------------------------------------
// JSON helpers

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function hasOwn(o, k) {
  return Object.prototype.hasOwnProperty.call(o, k);
}

function jsonType(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v; // "object" | "string" | "number" | "boolean"
}

// Structural equality (§5.1).
function jsonEqual(a, b) {
  const ta = jsonType(a);
  const tb = jsonType(b);
  if (ta !== tb) return false;
  switch (ta) {
    case "null":
      return true;
    case "number":
      return a === b; // mathematical value; 0 === -0
    case "string":
    case "boolean":
      return a === b;
    case "array":
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!jsonEqual(a[i], b[i])) return false;
      return true;
    case "object": {
      const ka = Object.keys(a);
      const kb = Object.keys(b);
      if (ka.length !== kb.length) return false;
      for (const k of ka) {
        if (!hasOwn(b, k)) return false;
        if (!jsonEqual(a[k], b[k])) return false;
      }
      return true;
    }
    default:
      return false;
  }
}

// Unicode code point comparison (§5.2). Returns <0, 0, >0.
function compareCodePoints(a, b) {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.codePointAt(i);
    const cb = b.codePointAt(j);
    if (ca !== cb) return ca < cb ? -1 : 1;
    i += ca > 0xffff ? 2 : 1;
    j += cb > 0xffff ? 2 : 1;
  }
  const ra = i < a.length;
  const rb = j < b.length;
  if (ra === rb) return 0;
  return ra ? 1 : -1;
}

// Returns a comparison result, or null when no ordering is defined.
function orderCompare(v, o) {
  if (typeof v === "number" && typeof o === "number") return v < o ? -1 : v > o ? 1 : 0;
  if (typeof v === "string" && typeof o === "string") return compareCodePoints(v, o);
  return null;
}

// ---------------------------------------------------------------------------
// Field paths (§3.2, §3.4)

const pathCache = new Map();

function parsePath(p) {
  if (pathCache.has(p)) return pathCache.get(p);
  if (typeof p !== "string") throw new Error(`Field path must be a string: ${JSON.stringify(p)}`);
  const segs = [];
  const n = p.length;
  let i = 0;
  let first = true;
  for (;;) {
    let key = "";
    if (first && p.startsWith("$$")) {
      key = "$";
      i = 2;
    }
    first = false;
    while (i < n) {
      const c = p[i];
      if (c === "\\") {
        const d = p[i + 1];
        if (d === "." || d === "[" || d === "]" || d === "\\") {
          key += d;
          i += 2;
          continue;
        }
        throw new Error(`Malformed field path (bad escape): ${p}`);
      }
      if (c === "." || c === "[") break;
      if (c === "]") throw new Error(`Malformed field path (unescaped "]"): ${p}`);
      key += c;
      i++;
    }
    segs.push({ key });
    while (i < n && p[i] === "[") {
      let j = i + 1;
      let digits = "";
      while (j < n && p[j] >= "0" && p[j] <= "9") digits += p[j++];
      if (digits === "" || p[j] !== "]") throw new Error(`Malformed field path (bad index): ${p}`);
      segs.push({ index: Number(digits) });
      i = j + 1;
    }
    if (i >= n) break;
    if (p[i] === ".") {
      i++;
      continue;
    }
    throw new Error(`Malformed field path: ${p}`);
  }
  pathCache.set(p, segs);
  return segs;
}

// Resolves to the value, or MISSING when the path yields zero values.
function resolvePath(record, path) {
  const segs = parsePath(path);
  let cur = record;
  for (const seg of segs) {
    if (hasOwn(seg, "index")) {
      if (!Array.isArray(cur) || seg.index >= cur.length) return MISSING;
      cur = cur[seg.index];
    } else {
      if (!isPlainObject(cur) || !hasOwn(cur, seg.key)) return MISSING;
      cur = cur[seg.key];
    }
  }
  return cur;
}

// ---------------------------------------------------------------------------
// Operands (§5.4, §5.11)

// Compiles an operand into (record) => value | MISSING.
function compileOperand(op) {
  if (isPlainObject(op)) {
    const keys = Object.keys(op);
    if (keys.length === 1 && keys[0] === "$literal") {
      const v = op.$literal;
      return () => v;
    }
    if (keys.length === 1 && keys[0] === "$field") {
      const path = op.$field;
      parsePath(path);
      return (record) => resolvePath(record, path);
    }
  }
  return () => op;
}

// ---------------------------------------------------------------------------
// Operator semantics (§5)

function eq3(v, o) {
  if (v === MISSING || o === MISSING) return U;
  if (v === null) return o === null ? T : U;
  return jsonEqual(v, o) ? T : F;
}

function in3(v, members) {
  if (v === MISSING) return U;
  if (members.length === 0) return v === null ? U : F;
  let r = F;
  for (const m of members) {
    r = or3(r, eq3(v, m));
    if (r === T) return T;
  }
  return r;
}

function ord3(v, o, test) {
  if (v === MISSING || o === MISSING) return U;
  const c = orderCompare(v, o);
  if (c === null) return U;
  return test(c) ? T : F;
}

function between3(v, lo, hi) {
  if (v === MISSING || lo === MISSING || hi === MISSING) return U;
  const tlo = jsonType(lo);
  const thi = jsonType(hi);
  if (tlo !== thi) return U;
  if (tlo !== "number" && tlo !== "string") return U;
  if (jsonType(v) !== tlo) return U;
  // Same-typed, orderable operands: value >= lo AND value <= hi. An empty
  // range (lo > hi) falls out as FALSE.
  const a = orderCompare(v, lo);
  const b = orderCompare(v, hi);
  return a >= 0 && b <= 0 ? T : F;
}

const NON_CORE_OPERATORS = new Set([
  "$like", "$nlike", "$ilike", "$nilike", "$startsWith", "$endsWith", "$contains",
  "$regex", "$flags",
  "$type",
  "$some", "$every", "$hasAll", "$size",
  "$search",
]);

function unsupported(op) {
  if (NON_CORE_OPERATORS.has(op)) return new Error(`Unsupported operator: ${op}`);
  return new Error(`Unknown or misplaced operator: ${op}`);
}

// Compiles a constraint (shorthand scalar or constraint object) into
// (value, record) => T | F | U.
function compileConstraint(c) {
  if (c === null || typeof c === "string" || typeof c === "number" || typeof c === "boolean") {
    // Scalar shorthand (§5.1).
    return (v) => eq3(v, c);
  }
  if (!isPlainObject(c)) throw new Error(`Malformed constraint: ${JSON.stringify(c)}`);

  const parts = [];
  let unknownAs;
  for (const op of Object.keys(c)) {
    const arg = c[op];
    switch (op) {
      case "$eq": {
        const o = compileOperand(arg);
        parts.push((v, r) => eq3(v, o(r)));
        break;
      }
      case "$ne": {
        const o = compileOperand(arg);
        parts.push((v, r) => not3(eq3(v, o(r))));
        break;
      }
      case "$in":
      case "$nin": {
        if (!Array.isArray(arg)) throw new Error(`${op} requires an array`);
        const ms = arg.map(compileOperand);
        const neg = op === "$nin";
        parts.push((v, r) => {
          const res = in3(v, ms.map((m) => m(r)));
          return neg ? not3(res) : res;
        });
        break;
      }
      case "$gt": {
        const o = compileOperand(arg);
        parts.push((v, r) => ord3(v, o(r), (x) => x > 0));
        break;
      }
      case "$gte": {
        const o = compileOperand(arg);
        parts.push((v, r) => ord3(v, o(r), (x) => x >= 0));
        break;
      }
      case "$lt": {
        const o = compileOperand(arg);
        parts.push((v, r) => ord3(v, o(r), (x) => x < 0));
        break;
      }
      case "$lte": {
        const o = compileOperand(arg);
        parts.push((v, r) => ord3(v, o(r), (x) => x <= 0));
        break;
      }
      case "$between":
      case "$nbetween": {
        if (!Array.isArray(arg) || arg.length !== 2) throw new Error(`${op} requires [lo, hi]`);
        const lo = compileOperand(arg[0]);
        const hi = compileOperand(arg[1]);
        const neg = op === "$nbetween";
        parts.push((v, r) => {
          const res = between3(v, lo(r), hi(r));
          return neg ? not3(res) : res;
        });
        break;
      }
      case "$exists": {
        const want = arg === true;
        parts.push((v) => ((v !== MISSING) === want ? T : F));
        break;
      }
      case "$isNull": {
        const want = arg === true;
        parts.push((v) => {
          if (v === MISSING) return U;
          return (v === null) === want ? T : F;
        });
        break;
      }
      case "$not": {
        const inner = compileConstraint(arg);
        parts.push((v, r) => not3(inner(v, r)));
        break;
      }
      case "$unknownAs": {
        if (typeof arg !== "boolean") throw new Error("$unknownAs requires a boolean");
        unknownAs = arg;
        break;
      }
      default:
        throw unsupported(op);
    }
  }
  if (parts.length === 0 && unknownAs !== undefined) {
    throw new Error("$unknownAs must be accompanied by at least one operator");
  }

  return (v, r) => {
    let res = T;
    for (const p of parts) res = and3(res, p(v, r));
    if (res === U && unknownAs !== undefined) res = unknownAs ? T : F;
    return res;
  };
}

// Compiles a Filter object into (record) => T | F | U.
function compileFilter(f) {
  if (!isPlainObject(f)) throw new Error(`Malformed filter: ${JSON.stringify(f)}`);
  const parts = [];
  for (const key of Object.keys(f)) {
    const arg = f[key];
    if (key.startsWith("$") && !key.startsWith("$$")) {
      switch (key) {
        case "$and":
        case "$or":
        case "$nor": {
          if (!Array.isArray(arg)) throw new Error(`${key} requires an array`);
          const subs = arg.map(compileFilter);
          if (key === "$and") {
            parts.push((r) => subs.reduce((acc, s) => and3(acc, s(r)), T));
          } else if (key === "$or") {
            parts.push((r) => subs.reduce((acc, s) => or3(acc, s(r)), F));
          } else {
            parts.push((r) => not3(subs.reduce((acc, s) => or3(acc, s(r)), F)));
          }
          break;
        }
        case "$not": {
          const sub = compileFilter(arg);
          parts.push((r) => not3(sub(r)));
          break;
        }
        default:
          throw unsupported(key);
      }
    } else {
      parsePath(key);
      const c = compileConstraint(arg);
      parts.push((r) => c(resolvePath(r, key), r));
    }
  }
  return (r) => {
    let res = T;
    for (const p of parts) res = and3(res, p(r));
    return res;
  };
}

// ---------------------------------------------------------------------------

export function evaluate(records, filter) {
  const fn = compileFilter(filter);
  const out = [];
  for (const record of records) {
    if (fn(record) === T) out.push(record.id);
  }
  return out;
}

export const READINGS = [
  {
    section: "1",
    quote: "The schema validates the value of `filter`, not the envelope.",
    reading: "The `filter` argument is the Filter value itself, not a request body; a top-level member named `filter` is treated as a field path like any other.",
  },
  {
    section: "2.1",
    quote: "An implementation MUST reject an operator it does not support with an `unsupported-operator` error (§8). It MUST NOT silently ignore the clause",
    reading: "The whole filter is compiled before any record is looked at, so an unsupported or unknown operator throws an Error even when no record would reach it, including when `records` is empty.",
  },
  {
    section: "3.2",
    quote: "head-key       = ( head-char / \"$$\" ) *key-char *index",
    reading: "The `$$` escape is honoured only at the start of the first key (`$$price` addresses `$price`). In later keys `$` is an ordinary key-char, so `a.$$b` addresses the key `$$b` unchanged.",
  },
  {
    section: "3.2",
    quote: "index          = \"[\" 1*DIGIT \"]\"",
    reading: "An index is read as a decimal integer, so leading zeros are accepted (`[01]` is element 1).",
  },
  {
    section: "3.4",
    quote: "Zero, when the path does not exist — including when traversing *into* a non-object or non-array.",
    reading: "A named key resolves only against an own member of a JSON object (never against an array, so `items.0` and `items.length` resolve to nothing). An index resolves only against an array and only within bounds; an index into an object resolves to nothing. A record that is not an object resolves every path to nothing.",
  },
  {
    section: "3.5",
    quote: "An implementation MUST reject a path it does not expose with an `unknown-field` error (§8)",
    reading: "There is no exposed field set in this evaluator, so every well-formed path, including `$field` reference paths, is treated as queryable.",
  },
  {
    section: "4.4",
    quote: "Sibling members of a `Filter` object are combined with AND",
    reading: "An empty Filter `{}` is the AND of no clauses and is TRUE for every record. Likewise an empty constraint object is TRUE. If the grammar allows empty arrays, `$and: []` is TRUE, `$or: []` is FALSE and `$nor: []` is TRUE.",
  },
  {
    section: "4.1",
    quote: "`$nor [a, b, …]` is `NOT (a OR b OR …)`",
    reading: "Implemented literally as NOT of the three-valued OR of its members.",
  },
  {
    section: "4.2",
    quote: "`$isNull` is UNKNOWN only when the path resolves to nothing.",
    reading: "`$isNull: false` is the complement on present values: FALSE for null, TRUE for any non-null value, and UNKNOWN when the path resolves to nothing. `$exists: false` is the exact complement of `$exists: true` and is never UNKNOWN.",
  },
  {
    section: "4.6",
    quote: "It resolves that constraint's UNKNOWN to the value given",
    reading: "`$unknownAs` accepts either boolean: `true` maps UNKNOWN to TRUE and `false` maps it to FALSE (observable under an enclosing `$not`). It applies once to the AND of all sibling operators of its own constraint object, including a field-level `$not`, and never to anything outside that object. It is recognised only inside a constraint object; in a Filter object it is a misplaced operator and throws.",
  },
  {
    section: "5.1",
    quote: "`$eq: null` is TRUE when the value is `null` — it is the one comparison for which `null` is an operand rather than a cause of UNKNOWN.",
    reading: "With a `null` operand and a present non-null value, `$eq` is FALSE (a type mismatch, so unequal) and `$ne` is TRUE. A missing value is still UNKNOWN for `$eq: null`, matching the §4.2 table for `$isNull`.",
  },
  {
    section: "5.1",
    quote: "A value of a **different JSON type is unequal, not unknown** … Only absence and `null` produce UNKNOWN here.",
    reading: "When the resolved value is `null` and the operand is anything other than `null` (a string, number, array, object…), the result is UNKNOWN, not FALSE: the null rule wins over the type-mismatch rule. So `$ne: \"x\"` is UNKNOWN on a null value.",
  },
  {
    section: "5.1",
    quote: "Structural equality over JSON values. Objects compare irrespective of member order; arrays compare element-wise and are order-**sensitive**.",
    reading: "Only a top-level null value produces UNKNOWN. Nulls nested inside arrays or objects are ordinary JSON values compared structurally, so `[null]` equals `[null]` and `{\"a\": null}` does not equal `{}`.",
  },
  {
    section: "5.1",
    quote: "Numbers compare by mathematical value, so `1`, `1.0` and `1e0` are equal.",
    reading: "Numbers are compared as the IEEE doubles JSON.parse produces; `0` and `-0` are equal. Distinctions beyond double precision (very large integers, long decimals) are lost before evaluation.",
  },
  {
    section: "5.1",
    quote: "The scalar shorthand `{\"status\": \"open\"}` is exactly `{\"status\": {\"$eq\": \"open\"}}`. It is available for strings, numbers, booleans and `null`.",
    reading: "A field value that is a string, number, boolean or null is shorthand for `$eq`. A field value that is an object is always a constraint object; an array (or an object with non-operator members) throws. The same shorthand is accepted as the operand of a field-level `$not` (`{\"$not\": 5}` is `{\"$not\": {\"$eq\": 5}}`).",
  },
  {
    section: "5.11",
    quote: "`{\"$literal\": v}` forces `v` to be treated as data. It is needed only when an object operand would otherwise be read as a reference",
    reading: "An object operand is a reference only when its sole member is `$field`, and a literal wrapper only when its sole member is `$literal`. Any other object operand (including one with `$field` alongside other members, or nested deeper) is plain data compared structurally.",
  },
  {
    section: "5.4",
    quote: "Members are drawn from the same operand grammar as every other operator, so a `$field` reference or a `$literal` may appear among them.",
    reading: "Although `$field`/`$literal` belong to the `refs` profile, §5.4 makes them part of `$in`'s operand, so they are implemented in every operand position of the implemented operators rather than thrown. `$field` resolves against the same record; a reference that resolves to nothing makes that comparison UNKNOWN; a reference that resolves to null behaves exactly like a literal `null` operand.",
  },
  {
    section: "5.4",
    quote: "`$in` is TRUE when the value is `$eq` to at least one member of the list. `$nin` is its negation.",
    reading: "`$in` is the three-valued OR of `$eq` against each member. Hence: missing value is UNKNOWN; a null value is TRUE if the list contains null and otherwise UNKNOWN; a present non-null value is TRUE or FALSE (a member that is a `$field` resolving to nothing can make it UNKNOWN when nothing else matches). `$nin` is NOT of that, so it is UNKNOWN on missing values and on null values when null is not listed, and FALSE on null when null is listed.",
  },
  {
    section: "5.4",
    quote: "The list is a set: duplicate members are rejected by the schema",
    reading: "If an empty list reaches the evaluator, `$in: []` is FALSE for a present non-null value and UNKNOWN for a null or missing one; `$nin: []` is the negation.",
  },
  {
    section: "5.4",
    quote: "**`$in` compares the value as a whole.**",
    reading: "An array-valued (or object-valued) field is compared structurally against each member as a whole; members may themselves be arrays or objects and are then compared structurally. No element membership is implied.",
  },
  {
    section: "5.2",
    quote: "Strings compare by Unicode code point",
    reading: "Strings are compared code point by code point (not by UTF-16 code unit, which differs for characters above U+FFFF versus U+E000–U+FFFF); a proper prefix is less than the longer string. No normalisation (Unicode or timestamp offset) is applied: the SHOULD about normalising timestamps to UTC is left to servers that store timestamps, and strings are compared as given.",
  },
  {
    section: "5.2",
    quote: "Defined for two numbers or two strings. … Any other operand type, or a type mismatch between operand and value, yields UNKNOWN.",
    reading: "Ordering is UNKNOWN whenever either side is not a number or a string, even if both sides share a type (two booleans, two arrays, two objects) and even for a null operand. Integers and fractional numbers are both `number` and compare numerically.",
  },
  {
    section: "5.3",
    quote: "Both bounds SHOULD be of the same type; if they are not, the result is UNKNOWN.",
    reading: "If the two bounds differ in JSON type the result is UNKNOWN, even where one half of the conjunction would on its own be FALSE (e.g. value 5 with bounds [10, \"z\"]). Bounds that share a type but are not orderable (booleans, null, arrays, objects) also give UNKNOWN. A value whose type differs from the bounds' type is UNKNOWN.",
  },
  {
    section: "5.3",
    quote: "If `lo > hi` the range is empty and the result is FALSE, not an error.",
    reading: "The FALSE applies only when the value is present and of the bounds' orderable type; it is what `value >= lo AND value <= hi` gives anyway. A missing value, a null value, or a value of another type is still UNKNOWN on an empty range (the §5 default for absence wins), so `$nbetween` over an empty range is TRUE for comparable values and UNKNOWN for the rest.",
  },
  {
    section: "5.3",
    quote: "`$nbetween` is its negation under three-valued logic.",
    reading: "`$nbetween` is NOT `$between`: TRUE outside the inclusive range, FALSE inside it, UNKNOWN wherever `$between` is UNKNOWN. A bound given as a `$field` reference that resolves to nothing makes the result UNKNOWN.",
  },
];
