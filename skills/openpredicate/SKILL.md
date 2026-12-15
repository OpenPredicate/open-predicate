---
name: openpredicate
description: Add or change a search or filter endpoint (POST /…/search, or the HTTP QUERY method) or an MCP search tool using OpenPredicate, a JSON filter language described by one JSON Schema. Use when an API needs filtering or search, when an MCP tool should take a filter, when generating a filter schema from a resource's JSON Schema, or when implementing or testing an OpenPredicate evaluator.
license: MIT
metadata:
  grammar: "0.8.0"
  schema: https://openpredicate.tech/schema/v0.8.0/open-predicate-schema.json
  spec: https://openpredicate.tech/llms.txt
---

# OpenPredicate

OpenPredicate is the filter half of a search API: a JSON predicate such as
`{"status": "available", "weightKg": {"$lt": 20}}`, defined by one JSON Schema and a
specification. It covers the predicate and nothing else. Sorting, pagination and field selection
stay your API's own parameters, beside `filter`.

What it gives an API: one grammar across every search endpoint, requests that can be validated
before they reach a database, rejections that say exactly what was wrong, and a conformance suite
for the evaluator. Do not tell anyone it makes models write better queries. The project measured
that, and the evidence does not support it.

**The specification is the authority, not this file.** This skill was written against grammar
0.8.0. Read the section a step cites when you are unsure, from
https://openpredicate.tech/llms-full.txt or `SPEC.md` in the installed package, rather than working
from memory. If the project pins a newer grammar, follow that version's specification.

## Adding a search endpoint

1. **Find the resource's JSON Schema.** It is usually already in the OpenAPI document under
   `components.schemas`. The generator needs a standalone file, or `--pointer` to a subschema.
2. **Generate the filter schema and the capability document.**

   ```bash
   npx @open-predicate/open-predicate pet.schema.json \
     --id https://api.example.com/schemas/pet.filter.json \
     --capabilities pet.capabilities.json --out pet.filter.json
   ```

   `--profiles` defaults to `core,strings,ranges,collections`. Offer only operators your backend
   implements exactly, `core`'s included: every profile is optional, and a profile is listed in
   `profiles` only when you implement all of it (§2.1). Commit both outputs, and regenerate them
   whenever the resource schema changes. Don't edit them by hand.
3. **Put it in the API description.** OpenAPI 3.1: `POST /pets/search` with a request body whose
   `filter` property `$ref`s the generated schema. OpenAPI 3.2: the same body under the path item's
   `query` operation. Keep `limit`, `sort` and the cursor as siblings of `filter`, not inside it.
   Serve the capability document at `GET /pets/capabilities`, or at a URL of your choosing named
   by a `describedby` `Link` header, and send that link on search responses and on `400`s too.
   It is optional (§2.2), but where you publish it, put it there. In an MCP server, offer it as a resource and name its URI
   in the tool's `_meta` under `tech.openpredicate/capabilities`.
4. **Read the body with a parser that rejects duplicate member names** and answer
   `malformed-query` when it finds one (§2.3). `JSON.parse` keeps the last duplicate silently, so
   it cannot do this on its own.
5. **Validate in two stages, so each rejection gets the right condition** (§8):
   - invalid against the published grammar: `malformed-query` (an unknown operator, a wrong shape);
   - valid against the grammar but rejected by the generated schema because of a member it does
     not allow: `unsupported-operator` if the member starts with `$`, `unknown-field` if not;
   - any other rejection by the generated schema: `invalid-operand`, listing the accepted values
     when the field's domain is closed.

   Answer `400`, with a JSON Pointer to the offending clause. Use the API's own error format, or
   RFC 9457 Problem Details if it has none.
6. **Evaluate safely** (§7). Bind every operand as a parameter, and resolve every field path
   against the fields you expose rather than escaping it. Never drop a clause you cannot execute:
   that widens the result set. Reject it with `unsupported-operator` instead.
7. **Get three-valued logic right** (§4.1, §4.2). A comparison with a missing or null field is
   UNKNOWN, and UNKNOWN excludes the record. `$exists` and `$isNull` are how a filter asks about
   absence. If your store cannot tell an absent field from a null one, say which it reports.
8. **Run the conformance vectors**, and keep them passing in CI:

   ```bash
   npx @open-predicate/open-predicate conformance --module ./evaluate.mjs
   ```

   That runs `core`'s vectors. Add `--profile <name>` for each other profile you offer. If you
   decline an operator, pass `--capabilities <file>` declaring it, so its vectors pass by rejection.
   `evaluate.mjs` exports `evaluate(records, filter)` returning the ids, or the records, that match.
   Load the records it is given into your store, or wrap a store already holding them. Every
   failure names the section that decides it. A wrong answer is a bug in the evaluator, not in the
   vector. If you are sure a vector is wrong, report it upstream as a spec ambiguity.

## Adding an MCP search tool

Steps 1, 2, 5 to 8 above apply unchanged. Only the transport differs:

- **One tool per resource** (`search_pets`, `search_orders`), not a generic `search(resource,
  filter)`. `tools/list` is static, and the per-resource field list is most of what makes the tool
  usable.
- **Inline the generated schema** as `inputSchema.properties.filter`, and keep its `$id`: its
  internal references resolve against it. MCP clients do not fetch a remote `$ref`.
- **Return a rejection as a tool result with `isError: true`**, with the condition and the pointer
  in the content. A JSON-RPC error never reaches the model, so it cannot repair the filter.
- **Turn off the SDK's own argument validation** (`validateToolInputs` in Spring AI and the MCP
  Java SDK) and validate in the tool. The SDK's rejection has no condition and no pointer (§8).
- **Step 4 does not apply.** The JSON-RPC layer has parsed the message before the tool sees the
  filter, so the tool validates and evaluates that one parsed value (§2.3).
- **Check what your client and model provider receive.** The schema is recursive and uses `$defs`,
  and providers handle that differently. Inspect the tool definition the model is actually sent
  before you rely on it.

## Three rules that cause wrong answers

- `$ne` and `$not` exclude records where the field is null or missing, unless the constraint
  carries `"$unknownAs": true` (§4.1).
- `$in` compares the whole value. For "the array contains one of these", use
  `{"tags": {"$some": {"$in": ["urgent"]}}}` (§5.8).
- Sibling members are ANDed, and a field may appear only once per object. Two constraints on one
  field that cannot share an object go in an explicit `$and` (§4.4).

## Don't

- Don't add `?status=…&minWeight=…` query parameters or a `?filter=` string alongside the endpoint.
- Don't write the filter schema by hand, or edit the generated one.
- Don't concatenate an operand into SQL, a query string or a URL.
- Don't accept a filter and ignore a part of it you cannot execute.

## For the repository's instruction file

Put this in the project's `AGENTS.md` or `CLAUDE.md`, so later work on the API follows the same
rules without this skill loaded:

<!-- agents-md:start -->
````markdown
## Search and filtering

Every search endpoint (`POST /…/search` or `QUERY`) and every MCP search tool takes its filter as
an OpenPredicate filter (https://openpredicate.tech/llms.txt). Don't add filter query parameters
or invent a filter syntax.

- Generate each resource's filter schema from its JSON Schema with
  `npx @open-predicate/open-predicate <resource.schema.json> --id <uri> --out <resource>.filter.json`
  and validate every request against that file. Don't write a filter schema by hand.
- Check the evaluator with `npx @open-predicate/open-predicate conformance --module <evaluate.mjs>`,
  where the module exports `evaluate(records, filter)` returning the matching ids, and keep it
  passing.
- Bind every operand as a query parameter. Never concatenate one into a query. Resolve field paths
  against the fields the endpoint exposes, and reject any other with `unknown-field`
  (https://openpredicate.tech/spec/#7-safety-limits).
- Reject a request whose JSON repeats a member name, with `malformed-query`
  (https://openpredicate.tech/spec/#23-the-filter-document).
- Reject an invalid filter with `400`, naming one of `malformed-query`, `unknown-field`,
  `unsupported-operator`, `invalid-operand` or `query-too-complex`, with a JSON Pointer to the
  clause (https://openpredicate.tech/spec/#8-errors). In an MCP tool, return it as a tool result
  with `isError: true`, not as a protocol error.
- `$ne` and `$not` exclude nulls unless the constraint carries `"$unknownAs": true`
  (https://openpredicate.tech/spec/#41-three-valued-logic).
````
<!-- agents-md:end -->
