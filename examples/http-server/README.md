# Example: a search endpoint over HTTP

`POST /pets/search` as [`../openapi-3.1-post-search.yaml`](../openapi-3.1-post-search.yaml)
describes it, on `node:http` with no framework. Copy it for a new resource.

```bash
node examples/http-server/server.mjs          # http://localhost:3000, or $PORT

curl -s localhost:3000/pets/search -d '{"filter": {"status": "available", "species": "cat"}}'
curl -s localhost:3000/pets/search -d '{"filter": {"name": {"$regex": "^A"}}}'   # 400
```

Requires `npm ci` (ajv). The records are the MCP example's, in
[`../mcp-server/pets.mjs`](../mcp-server/pets.mjs), so both examples search the same awkward data:
a null microchip, an absent one, and an empty tags array.

## What it does with a request

1. **Parses the body, rejecting a repeated member name** (SPEC.md §2.3). `JSON.parse` keeps the
   last of `{"$gt": 1, "$gt": 9}` silently, so the filter that was validated would not be the one
   that ran.
2. **Validates against the published grammar.** A filter that fails is `malformed-query`: a
   misspelled operator, a wrong shape.
3. **Checks the §7 limits,** then **validates against the resource's generated schema**,
   [`../pet.filter.json`](../pet.filter.json). A disallowed `$` member is `unsupported-operator`,
   any other disallowed member is `unknown-field`, with the queryable fields listed, and the rest is
   `invalid-operand`, with the accepted values where the domain is closed. A malformed `$like`
   escape is `invalid-operand` too (§5.5). The schema cannot state that rule.
4. **Evaluates** with [`evaluate.mjs`](./evaluate.mjs), an in-memory evaluator for exactly the
   profiles the generated schema offers: `core`, `strings`, `ranges` and `collections`.

A rejection is a `400` `application/problem+json` naming one of the five §8 conditions, with a
JSON Pointer into the body:

```json
{
  "type": "https://openpredicate.tech/problems/unsupported-operator",
  "title": "Unsupported operator",
  "status": 400,
  "detail": "$regex is not available on this field here. This endpoint offers core, strings, ranges, collections.",
  "pointer": "/filter/name/$regex"
}
```

Validating in two stages is what tells a misspelled `$eqq` (`malformed-query`) apart from a real
operator this endpoint does not offer, such as `$regex` (`unsupported-operator`). The generated
schema rejects both the same way, and an agent repairs them differently.

## The capability document

SPEC.md §2.2 makes the document optional. This endpoint publishes it, at the place the spec says
a client SHOULD find one without being told:

```bash
curl -si localhost:3000/pets/capabilities                          # 200, with an ETag
curl -si localhost:3000/pets/capabilities -H 'If-None-Match: "…"'  # 304 when it hasn't changed
```

The body is [`../pet.capabilities.json`](../pet.capabilities.json), written by the generator
together with the filter schema. Every response from `/pets/search`, each `400` included, carries
`Link: </pets/capabilities>; rel="describedby"`, so a client that has just been told a value is
outside a field's domain knows where to read the domain.

## The evaluator

`evaluate.mjs` has no imports, so the conformance runner loads it as it is. It passes every
vector of the four profiles it implements:

```bash
for p in core strings ranges collections; do
  npx @open-predicate/open-predicate conformance --module examples/http-server/evaluate.mjs --profile $p
done
```

It is in memory because the example has no database. Over a database, step 4 compiles the filter
instead, with every operand bound as a parameter and every path resolved against the exposed
fields (§7). Whatever replaces it has to keep passing the same vectors.
[`experiments/filter-to-sql`](../../experiments/filter-to-sql) is a compiler to SQLite that does.

`tests/http-example.test.mjs` runs the vectors, each §8 condition with its pointer, and the
OpenAPI document's example requests over HTTP.
