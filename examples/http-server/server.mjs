/**
 * server.mjs — `POST /pets/search` as `../openapi-3.1-post-search.yaml` describes it, on node:http.
 *
 *   node examples/http-server/server.mjs          # http://localhost:3000, or $PORT
 *
 * A search endpoint is four steps, and each one is here so it can be copied:
 *
 *   1. Parse the body, rejecting a repeated member name (SPEC.md §2.3).
 *   2. Validate against the published grammar: a failure is malformed-query.
 *   3. Validate against the resource's generated schema, `../pet.filter.json`: a disallowed `$`
 *      member is unsupported-operator, any other disallowed member is unknown-field, and the rest
 *      is invalid-operand. The §7 limits and the one rule the schema cannot state, a well-formed
 *      `$like` escape (§5.5), are checked in between.
 *   4. Evaluate, here in memory with `evaluate.mjs`. Over a database, this is where the filter is
 *      compiled, with every operand bound as a parameter (§7).
 *
 * A rejection is a 400 application/problem+json naming one of the five §8 conditions, with a
 * JSON Pointer into the request body.
 *
 * `GET /pets/capabilities` serves the capability document, `../pet.capabilities.json`, which §2.2
 * makes optional and this endpoint publishes, with an ETag so a client can revalidate it instead of fetching it again. Every response
 * from the collection, a 400 included, links to it with `Link: </pets/capabilities>; rel="describedby"`.
 * Requires `npm ci` (ajv).
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import _Ajv2020 from "ajv/dist/2020.js";
import _addFormats from "ajv-formats";

import { RECORDS } from "../mcp-server/pets.mjs";
import { evaluate, isFilterOperand } from "./evaluate.mjs";

const Ajv2020 = _Ajv2020.default ?? _Ajv2020;
const addFormats = _addFormats.default ?? _addFormats;

const here = dirname(fileURLToPath(import.meta.url));
const json = (path) => JSON.parse(readFileSync(join(here, path), "utf8"));

const GRAMMAR = json("../../open-predicate-schema.json");
const FILTER_SCHEMA = json("../pet.filter.json");
// The generated document, plus the collation of §5.5: $ilike matches under Unicode simple case
// folding, which is what a RegExp's `iu` flags do.
const CAPABILITIES = { ...json("../pet.capabilities.json"), collation: "unicode-simple-case-folding" };
const PET = json("../pet.schema.json");

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
const validGrammar = ajv.compile(GRAMMAR);
const validFilter = ajv.compile(FILTER_SCHEMA);

// ---------------------------------------------------------------------------
// Problems (SPEC.md §8)
// ---------------------------------------------------------------------------

const TITLES = {
  "malformed-query": "Malformed query",
  "unknown-field": "Unknown field",
  "unsupported-operator": "Unsupported operator",
  "invalid-operand": "Invalid operand",
  "query-too-complex": "Query too complex",
};

export const problem = (condition, detail, pointer, extra = {}) => ({
  type: `https://openpredicate.tech/problems/${condition}`,
  title: TITLES[condition],
  status: 400,
  detail,
  pointer,
  ...extra,
});

const escape = (token) => String(token).replace(/~/g, "~0").replace(/\//g, "~1");
const deepest = (errors) => errors.reduce((a, b) => (b.instancePath.length > a.instancePath.length ? b : a));

// ---------------------------------------------------------------------------
// 1. Parsing
// ---------------------------------------------------------------------------

/**
 * JSON.parse, except that a repeated member name is an error (§2.3). JSON.parse keeps the last
 * occurrence silently, so `{"$gt": 1, "$gt": 9}` would be validated as one filter and run as
 * another. The values still come from JSON.parse; this only scans the text for repeats.
 */
export function parseStrict(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw problem("malformed-query", `The body is not JSON: ${error.message}`, "");
  }
  let i = 0;
  const ws = () => {
    while (/\s/.test(text[i] ?? "")) i += 1;
  };
  const string = () => {
    const start = i;
    for (i += 1; text[i] !== '"'; i += text[i] === "\\" ? 2 : 1);
    i += 1;
    return JSON.parse(text.slice(start, i));
  };
  const walk = (pointer) => {
    ws();
    if (text[i] === "{") {
      i += 1;
      ws();
      if (text[i] === "}") return void (i += 1);
      const seen = new Set();
      for (;;) {
        ws();
        const key = string();
        const at = `${pointer}/${escape(key)}`;
        if (seen.has(key)) throw problem("malformed-query", `The member "${key}" appears twice.`, at);
        seen.add(key);
        ws();
        i += 1; // the colon
        walk(at);
        ws();
        if (text[i++] === "}") return;
      }
    } else if (text[i] === "[") {
      i += 1;
      ws();
      if (text[i] === "]") return void (i += 1);
      for (let n = 0; ; n += 1) {
        walk(`${pointer}/${n}`);
        ws();
        if (text[i++] === "]") return;
      }
    } else if (text[i] === '"') {
      string();
    } else {
      while (i < text.length && !/[\s,\]}]/.test(text[i])) i += 1;
    }
  };
  walk("");
  return value;
}

// ---------------------------------------------------------------------------
// 2 and 3. Validation
// ---------------------------------------------------------------------------

/**
 * Nesting depth and clause count, for the §7 limits. A quantifier counts like any other clause
 * (§7): its operand is one level deeper, and the clauses inside it count toward the total.
 */
function measure(filter, depth = 1) {
  let max = depth;
  let clauses = 0;
  const add = (m) => {
    max = Math.max(max, m.depth);
    clauses += m.clauses;
  };
  for (const [key, member] of Object.entries(filter)) {
    clauses += 1;
    const nested = key === "$and" || key === "$or" || key === "$nor" ? member : key === "$not" ? [member] : [];
    for (const inner of nested) add(measure(inner, depth + 1));
    if (!["$and", "$or", "$nor", "$not"].includes(key)) add(inConstraint(member, depth));
  }
  return { depth: max, clauses };
}

/** The quantifiers inside one field's constraint object, and what they hold. */
function inConstraint(constraint, depth) {
  let max = depth;
  let clauses = 0;
  if (constraint === null || typeof constraint !== "object" || Array.isArray(constraint)) return { depth: max, clauses };
  for (const [op, operand] of Object.entries(constraint)) {
    let m = null;
    if (op === "$not") m = inConstraint(operand, depth);
    else if ((op === "$some" || op === "$every") && operand !== null && typeof operand === "object") {
      m = isFilterOperand(operand) ? measure(operand, depth + 1) : inConstraint(operand, depth + 1);
      m = { depth: Math.max(m.depth, depth + 1), clauses: m.clauses };
    }
    if (m) {
      max = Math.max(max, m.depth);
      clauses += m.clauses;
    }
  }
  return { depth: max, clauses };
}

/** §5.5: a `\` escapes the next character, which must be `%`, `_` or `\`. */
function wellEscaped(pattern) {
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern[i] !== "\\") continue;
    if (i + 1 === pattern.length || !"%_\\".includes(pattern[i + 1])) return false;
    i += 1;
  }
  return true;
}

/** The one §5.5 rule the generated schema cannot state. */
function badLikeEscape(node, pointer) {
  if (Array.isArray(node)) {
    for (const [n, member] of node.entries()) {
      const found = badLikeEscape(member, `${pointer}/${n}`);
      if (found) return found;
    }
  } else if (node && typeof node === "object") {
    for (const [key, member] of Object.entries(node)) {
      const at = `${pointer}/${escape(key)}`;
      if (/^\$n?i?like$/.test(key) && typeof member === "string" && !wellEscaped(member)) {
        return problem("invalid-operand", `${key}: a \\ may only escape %, _ or \\.`, at);
      }
      const found = badLikeEscape(member, at);
      if (found) return found;
    }
  }
  return null;
}

/**
 * The paths exposed where an unknown one was written (SPEC §8): the record's, or, inside a
 * quantifier, the members of that array's elements as they are written there, which are exposed
 * with the array (§3.5). The generated filter schema lists both, so they are read from it.
 */
function queryableAt(instancePath) {
  const tokens = instancePath.split("/").slice(1).map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"));
  const deref = (node) => {
    const target = node.then ?? node;
    return target.$ref ? FILTER_SCHEMA.$defs[target.$ref.slice("#/$defs/".length)] : target;
  };
  let filter = FILTER_SCHEMA;
  let field = null;
  tokens.forEach((token, i) => {
    if ((token === "$some" || token === "$every") && field !== null) {
      filter = deref(deref(filter.properties[field]).properties[token]);
      field = null;
    } else if (!token.startsWith("$") && !["$and", "$or", "$nor"].includes(tokens[i - 1])) {
      field = token;
    }
  });
  return Object.keys(filter.properties).filter((name) => !name.startsWith("$"));
}

export function validate(filter, pointer = "/filter") {
  if (!validGrammar(filter)) {
    const errors = validGrammar.errors;
    const extra = errors.find((e) => e.keyword === "additionalProperties");
    const at = extra ? `${extra.instancePath}/${escape(extra.params.additionalProperty)}` : deepest(errors).instancePath;
    const detail = extra
      ? `${extra.params.additionalProperty} is not an OpenPredicate operator.`
      : `${at || "The filter"} is not a well-formed OpenPredicate filter.`;
    return problem("malformed-query", detail, `${pointer}${at}`);
  }

  const { maxDepth, maxClauses } = CAPABILITIES.limits;
  const size = measure(filter);
  if (size.depth > maxDepth || size.clauses > maxClauses) {
    return problem(
      "query-too-complex",
      `The filter is ${size.depth} deep with ${size.clauses} clauses; the limits are ${maxDepth} and ${maxClauses}.`,
      pointer,
    );
  }

  if (!validFilter(filter)) {
    const errors = validFilter.errors;
    const rejected = errors.find((e) => e.keyword === "additionalProperties");
    if (rejected) {
      const name = rejected.params.additionalProperty;
      const at = `${pointer}${rejected.instancePath}/${escape(name)}`;
      return name.startsWith("$")
        ? problem("unsupported-operator", `${name} is not available on this field here. This endpoint offers ${CAPABILITIES.profiles.join(", ")}.`, at)
        : problem("unknown-field", `"${name}" is not a queryable path on pets.`, at, { queryableFields: queryableAt(rejected.instancePath) });
    }
    const at = deepest(errors).instancePath;
    const accepted = [
      ...new Set(
        errors
          .filter((e) => e.instancePath === at)
          .flatMap((e) => (e.keyword === "const" ? [e.params.allowedValue] : e.keyword === "enum" ? e.params.allowedValues : [])),
      ),
    ];
    const reason = errors.find((e) => e.instancePath === at && e.keyword !== "anyOf" && e.keyword !== "if") ?? deepest(errors);
    return problem(
      "invalid-operand",
      accepted.length ? `${at} must be one of: ${accepted.map((v) => JSON.stringify(v)).join(", ")}.` : `${at} ${reason.message}.`,
      `${pointer}${at}`,
      accepted.length ? { accepted } : {},
    );
  }

  return badLikeEscape(filter, pointer);
}

// ---------------------------------------------------------------------------
// 4. Search, and the HTTP around it
// ---------------------------------------------------------------------------

/**
 * A pet as search shows it. pet.schema.json marks `internalNotes` staff-only with
 * `"x-open-predicate": false`, so it can be neither queried nor returned here. In a real API,
 * what a response shows is decided apart from what a filter may name.
 */
const PUBLIC = Object.keys(PET.properties).filter((k) => PET.properties[k]["x-open-predicate"] !== false);
const present = (record) => Object.fromEntries(PUBLIC.filter((k) => k in record).map((k) => [k, record[k]]));

export function search(text) {
  let body;
  try {
    body = parseStrict(text);
  } catch (rejection) {
    if (rejection?.status === 400) return { status: 400, problem: rejection };
    throw rejection;
  }
  if (!body || typeof body !== "object" || Array.isArray(body) || !("filter" in body)) {
    return { status: 400, problem: problem("malformed-query", "The body must be an object with a filter member.", "") };
  }
  const rejected = validate(body.filter);
  if (rejected) return { status: 400, problem: rejected };
  return { status: 200, page: { data: evaluate(RECORDS, body.filter).map(present) } };
}

/**
 * The capability document (§2.2), served at the collection's path with `/capabilities` appended.
 * Its bytes never change while the server runs, so one strong ETag computed at startup is enough.
 */
export const CAPABILITIES_PATH = "/pets/capabilities";
const CAPABILITIES_BODY = JSON.stringify(CAPABILITIES);
export const CAPABILITIES_ETAG = `"${createHash("sha256").update(CAPABILITIES_BODY).digest("base64url").slice(0, 27)}"`;
const DESCRIBEDBY = `<${CAPABILITIES_PATH}>; rel="describedby"`;

/** Whether an If-None-Match header names the document's current ETag (RFC 9110 §13.1.2). */
const matches = (header) =>
  typeof header === "string" &&
  (header.trim() === "*" || header.split(",").some((tag) => tag.trim().replace(/^W\//, "") === CAPABILITIES_ETAG));

export function createSearchServer() {
  return createServer((request, response) => {
    const reply = (status, type, payload) => {
      response.writeHead(status, { "content-type": type });
      response.end(JSON.stringify(payload));
    };
    const path = request.url.split("?")[0];
    if (path === CAPABILITIES_PATH) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.setHeader("allow", "GET, HEAD");
        return reply(405, "application/json", { error: "Use GET." });
      }
      response.setHeader("etag", CAPABILITIES_ETAG);
      response.setHeader("cache-control", "no-cache");
      if (matches(request.headers["if-none-match"])) {
        response.writeHead(304);
        return response.end();
      }
      response.writeHead(200, { "content-type": "application/json" });
      return response.end(request.method === "HEAD" ? undefined : CAPABILITIES_BODY);
    }
    if (path !== "/pets/search") {
      return reply(404, "application/json", { error: "Only POST /pets/search and GET /pets/capabilities are served here." });
    }
    // §2.2: the link to the capability document goes on the 400s too, where a client needs it most.
    response.setHeader("link", DESCRIBEDBY);
    if (request.method !== "POST") {
      response.setHeader("allow", "POST");
      return reply(405, "application/json", { error: "Use POST." });
    }
    let text = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      const result = search(text);
      if (result.problem) reply(400, "application/problem+json", result.problem);
      else reply(200, "application/json", result.page);
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  createSearchServer().listen(port, () => {
    process.stdout.write(`POST http://localhost:${port}/pets/search\nGET  http://localhost:${port}${CAPABILITIES_PATH}\n`);
  });
}
