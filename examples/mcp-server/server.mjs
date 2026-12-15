#!/usr/bin/env node
/**
 * server.mjs — an MCP server whose search tool takes an OpenPredicate
 * filter as its input schema.
 *
 * The point of the example is one line of the tool definition:
 *
 *     inputSchema.properties.filter = <the filter schema, inlined>
 *
 * Everything the model needs in order to write a correct filter is in that
 * subschema: the operators, their semantics, the queryable paths, and each
 * path's value domain. Nothing in the prompt has to teach the query language
 * and nothing in the tool description has to hint at it. The grammar is the
 * contract, and the model reads it the same way it reads any other argument.
 *
 * The rest of this file is an ordinary server: validate, compile, execute.
 *
 *   tool definition   pet.filter.json, generated from pet.schema.json
 *   validation        ajv, against that same file
 *   execution         the SQL compiler from experiments/filter-to-sql
 *   data              pets.mjs, an in-memory SQLite table
 *
 * Transport is stdio JSON-RPC, written out by hand so the example has no
 * dependencies beyond what the repository already installs for its tests. A
 * real server would use an MCP SDK; the tool definition would be identical.
 *
 * Requires Node 22.5+ (node:sqlite).  Run: node examples/mcp-server/server.mjs
 */

import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import _Ajv2020 from "ajv/dist/2020.js";
import _addFormats from "ajv-formats";

import { compile, QueryProblem } from "../../experiments/filter-to-sql/compile.mjs";
import { BINDING, DDL, INSERT, rows } from "./pets.mjs";

const Ajv2020 = _Ajv2020.default ?? _Ajv2020;
const addFormats = _addFormats.default ?? _addFormats;
const here = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// The tool definition
// ---------------------------------------------------------------------------

/**
 * The filter schema is read from disk and inlined. It has to be inlined: a
 * server ships `inputSchema` inside its tools/list response, and nothing on
 * that path fetches a remote $ref — an absolute URL would reach the model as
 * a string it cannot dereference.
 *
 * Its `$id` is kept. The schema refers to itself (`{"$ref": "#"}` for nested
 * filters, `#/$defs/...` for each field's operand domain) and those fragments
 * resolve against the nearest `$id`. Strip it and they would resolve against
 * the tool schema's root instead, which is a different document.
 */
const FILTER_SCHEMA = JSON.parse(
  readFileSync(join(here, "..", "pet.filter.json"), "utf8"),
);

/**
 * The capability document (SPEC.md §2.2), which is optional and which this server publishes. A tool call has
 * no collection URL to append `/capabilities` to, so the document is an MCP resource instead, and
 * the tool names its URI in `_meta`. A client goes from the tool to the document with one
 * `resources/read`, without listing resources.
 */
const CAPABILITIES_URI = "openpredicate://pets/capabilities";
// The generated document, plus the collation of §5.5. The compiler folds case for $ilike with
// SQLite's lower(), which folds ASCII letters only.
const CAPABILITIES_TEXT = `${JSON.stringify({ ...JSON.parse(readFileSync(join(here, "..", "pet.capabilities.json"), "utf8")), collation: "ascii-case-insensitive" }, null, 2)}\n`;
const CAPABILITIES_RESOURCE = {
  uri: CAPABILITIES_URI,
  name: "pets-capabilities",
  title: "What a pet filter may say",
  description: "The OpenPredicate capability document for search_pets: profiles, queryable paths with their operators and value domains, and limits.",
  mimeType: "application/json",
};

const SEARCH_PETS = {
  name: "search_pets",
  title: "Search pets",
  _meta: { "tech.openpredicate/capabilities": CAPABILITIES_URI },
  description:
    "Search the pet collection. The `filter` argument is a predicate over a " +
    "pet record; its schema describes every operator and every queryable " +
    "field, including which values each field accepts. Returns the matching " +
    "records. An invalid filter comes back as an error naming the offending " +
    "clause, which is enough to correct it and retry.",
  inputSchema: {
    type: "object",
    properties: {
      filter: FILTER_SCHEMA,
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 50,
        default: 20,
        description: "Maximum number of records to return.",
      },
    },
    required: ["filter"],
    additionalProperties: false,
  },
};

// ---------------------------------------------------------------------------
// Validate, compile, execute
// ---------------------------------------------------------------------------

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
const validateFilter = ajv.compile(FILTER_SCHEMA);

/**
 * The published grammar, checked first. The generated schema cannot tell a
 * misspelled operator from a real one this endpoint does not offer: both are
 * a `$` member it does not allow. SPEC.md §8 calls the first malformed-query
 * and the second unsupported-operator, and an agent repairs them differently,
 * by fixing the spelling or by choosing another operator. The grammar knows
 * every operator the language has, so whatever fails it is malformed.
 */
const validateGrammar = ajv.compile(
  JSON.parse(readFileSync(join(here, "..", "..", "open-predicate-schema.json"), "utf8")),
);

/**
 * ajv reports where a filter stopped matching; SPEC.md §8 asks which of five
 * things went wrong. The mapping is coarse on purpose — what an agent needs is
 * a distinguishable condition and a pointer at the clause, not a taxonomy.
 */
function pointerEscape(token) {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

function problemFromAjv(errors) {
  // A property the schema does not allow is either a path that is not
  // queryable or an operator this endpoint does not implement. The leading
  // "$" is what tells them apart.
  const rejected = errors.find((e) => e.keyword === "additionalProperties");
  if (rejected) {
    const name = rejected.params.additionalProperty;
    const pointer = `/filter${rejected.instancePath}/${pointerEscape(name)}`;
    return name.startsWith("$")
      ? {
          type: "unsupported-operator",
          title: "Unsupported operator",
          detail: `${name} is not available here. The operators this field accepts are listed under it in the filter schema.`,
          pointer,
        }
      : {
          type: "unknown-field",
          title: "Unknown field",
          detail: `"${name}" is not a queryable path on this resource. The queryable paths are the properties of the filter schema.`,
          pointer,
        };
  }

  // Everything else is an operand the field's domain does not admit. The outer
  // anyOf/if/type errors only restate a failure that happened further in, so the
  // deepest location is the one worth reporting — and where the domain is
  // closed, ajv has already listed the values it would have accepted.
  const deepest = errors.reduce((a, b) => (b.instancePath.length > a.instancePath.length ? b : a));
  const at = deepest.instancePath;
  const here_ = errors.filter((e) => e.instancePath === at);
  const allowed = [
    ...new Set(
      here_.flatMap((e) =>
        e.keyword === "const" ? [e.params.allowedValue]
        : e.keyword === "enum" ? e.params.allowedValues
        : [],
      ),
    ),
  ];
  const detail = allowed.length
    ? `${at || "the filter"} must be one of: ${allowed.map((v) => JSON.stringify(v)).join(", ")}.`
    : `${at || "the filter"} ${(here_.find((e) => e.keyword !== "anyOf" && e.keyword !== "if") ?? deepest).message}.`;
  return { type: "invalid-operand", title: "Invalid operand", detail, pointer: `/filter${at}` };
}

const db = new DatabaseSync(":memory:");
db.exec("PRAGMA case_sensitive_like = ON");
db.exec(DDL);
{
  const insert = db.prepare(INSERT);
  for (const row of rows()) insert.run(...row);
}

/** A filter the language itself rejects: report where, and nothing more. */
function malformed(errors) {
  const extra = errors.find((e) => e.keyword === "additionalProperties");
  const at = extra
    ? `${extra.instancePath}/${pointerEscape(extra.params.additionalProperty)}`
    : errors.reduce((a, b) => (b.instancePath.length > a.instancePath.length ? b : a)).instancePath;
  const detail = extra
    ? `${extra.params.additionalProperty} is not an OpenPredicate operator.`
    : `${at || "the filter"} is not a well-formed OpenPredicate filter.`;
  return { type: "malformed-query", title: "Malformed query", detail, pointer: `/filter${at}` };
}

function searchPets({ filter, limit = 20 }) {
  if (!validateGrammar(filter)) {
    return { problem: malformed(validateGrammar.errors) };
  }
  if (!validateFilter(filter)) {
    return { problem: problemFromAjv(validateFilter.errors) };
  }
  let compiled;
  try {
    compiled = compile(filter, BINDING);
  } catch (error) {
    if (error instanceof QueryProblem) {
      const p = error.toProblem();
      return { problem: { type: p.type?.split("/").pop() ?? "malformed-query", title: p.title, detail: p.detail, pointer: p.pointer } };
    }
    throw error;
  }
  const found = db
    .prepare(compiled.sql)
    .all(...compiled.params)
    .map((row) => JSON.parse(row.doc))
    // `internalNotes` is not queryable and is not returned either.
    .map(({ internalNotes, ...pet }) => pet);
  return { total: found.length, pets: found.slice(0, limit), sql: compiled.sql };
}

// ---------------------------------------------------------------------------
// JSON-RPC over stdio
// ---------------------------------------------------------------------------

const PROTOCOL_VERSION = "2025-06-18";

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function handle(request) {
  switch (request.method) {
    case "initialize":
      return {
        protocolVersion: request.params?.protocolVersion ?? PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
        serverInfo: { name: "pet-store-search", version: "0.4.0" },
      };

    case "ping":
      return {};

    case "tools/list":
      return { tools: [SEARCH_PETS] };

    case "resources/list":
      return { resources: [CAPABILITIES_RESOURCE] };

    case "resources/read": {
      if (request.params?.uri !== CAPABILITIES_URI) {
        throw Object.assign(new Error(`unknown resource: ${request.params?.uri}`), { code: -32002 });
      }
      return { contents: [{ uri: CAPABILITIES_URI, mimeType: "application/json", text: CAPABILITIES_TEXT }] };
    }

    case "tools/call": {
      if (request.params?.name !== SEARCH_PETS.name) {
        throw Object.assign(new Error(`unknown tool: ${request.params?.name}`), { code: -32602 });
      }
      const result = searchPets(request.params.arguments ?? {});
      // A rejected filter is a tool error, not a protocol error: the model
      // should see it, and it carries everything needed to fix the clause.
      return {
        content: [{ type: "text", text: JSON.stringify(result.problem ?? result, null, 2) }],
        structuredContent: result,
        isError: Boolean(result.problem),
      };
    }

    default:
      throw Object.assign(new Error(`unknown method: ${request.method}`), { code: -32601 });
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let request;
  try {
    // JSON.parse keeps the last of a repeated member name, so a filter of
    // {"$gt": 9, "$gt": 1} reaches the tool as {"$gt": 1}. That conforms: SPEC.md
    // §2.3 binds the component that parses the filter from its bytes, and here
    // validation and evaluation both read this one parsed value.
    request = JSON.parse(line);
  } catch {
    return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
  }
  // Notifications carry no id and take no response.
  if (request.id === undefined) return;
  try {
    send({ jsonrpc: "2.0", id: request.id, result: handle(request) });
  } catch (error) {
    send({
      jsonrpc: "2.0",
      id: request.id,
      error: { code: error.code ?? -32603, message: error.message },
    });
  }
});
