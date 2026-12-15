# 0010 — The capability document is required, and found at a known place

**Status:** withdrawn (proposed 2026-12-14; superseded before acceptance by [`0014`](./0014-the-capability-document-is-optional.md), at the specification editor's request) · **Affects:** SPEC.md §2.1, §2.2, §8, §10 · **Grammar version:** unchanged

## Context

[#2](https://github.com/OpenPredicate/open-predicate/issues/2) pointed out that the language's answer
to its worst failure mode depends on a document a client can't rely on. Nothing in the grammar
connects a path to its operand domain, so a filter that names a real field with a value outside its
domain is well-formed and matches nothing. A client, an agent in particular, then reports a false
negative with confidence. §2.2 said the capability document is "the only place the domain can be
stated". But it said an implementation SHOULD publish the document, and that "this specification
does not mandate a location". A client couldn't count on the document existing, and couldn't find
one that did exist without being told where.

The document is also where §7's limits are stated, along with §5.5's collation and which operators
a field offers when a profile is only partly implemented. All of that had the same problem.
[COMPARISON.md](../COMPARISON.md) listed it as the gap against GraphQL's mandatory introspection.

## Decision 1: a conforming implementation MUST publish the document

§2.2 now says MUST. The members the table marks *yes* (`profiles`, `fields`, and `operators` on each
field) are now what a client can depend on. The SHOULD members stay SHOULD.

The cost falls on an implementation that writes the document by hand. For the four-field adopter
the issue had in mind, that is a JSON object of about ten lines. An implementation that uses
`tools/generate-filter-schema.mjs` already gets the document from the same resource schema as its
filter schema, so for it the cost is nothing, and the two can't drift apart.

## Decision 2: where the document is

Over HTTP, an implementation serves the document in at least one of two places:

- **`GET {collection}/capabilities`.** The collection is the resource whose filter is evaluated:
  `/pets`, for `POST /pets/search` or for `QUERY /pets`. A client that knows the search URL knows
  this one, with no configuration.
- **A `describedby` link** (RFC 8288) in a `Link` header, to a URL of the implementation's
  choosing. It goes on the responses of the collection and of its search endpoint, `400`s
  included, because a search-only API may not answer `GET /pets` at all. This is for an API that can't add a sub-resource, for example one
  whose `/pets/{id}` already matches `capabilities`.

An implementation SHOULD send the link on those same responses even when it serves the default
path. The `400` responses of §8 are where a client most needs the document. A client tries the link first,
and the default path when there is no link.

Through a tool protocol there is no collection URL. An MCP server MUST offer the document as a
resource (`application/json`, read with `resources/read`). Its tool definition SHOULD name the
resource's URI under the `_meta` key `tech.openpredicate/capabilities`. MCP reserves `_meta` for
this kind of metadata, and a reverse-DNS key prefix keeps it out of the protocol's own namespace.
That was chosen over prose in the tool description, which a client can't parse reliably. It was
also chosen over a resource with a fixed URI, which can't tell two tools on one server apart.

## Decision 3: caching

An agent client fetches the document on every cold start. So an HTTP implementation SHOULD send an
`ETag` and answer `If-None-Match` with `304`. An MCP server SHOULD send
`notifications/resources/updated` to clients subscribed to the document.

## What stays the same

§8's recovery members stay as they are: `queryableFields` on `unknown-field`, and `accepted` on
`invalid-operand`. They let a client that never fetched the document converge in one round trip.
The document and the members complement each other.

§2.1's exception for `$exists` on stores that conflate absent and null
([0006](./0006-exists-on-stores-that-conflate-absent-and-null.md)) required the capability document
to leave `$exists` out of those paths "if it publishes one". The condition is gone, because every
implementation publishes one now. [0011](./0011-conformance-does-not-require-core.md) later replaced
the exception with a general rule, which depends on this record.

## Not addressed

Two questions from #2 are left open. One is how to state a field's domain when it is too large or
changes too often for `values`. The other is whether `values` should become a MUST where a domain is
closed, which the server side can't check.

## Migration

- **An implementation that published no document** must publish one, at `GET
  {collection}/capabilities` or behind a `describedby` link. The generator writes it with
  `--capabilities`.
- **An implementation that published one somewhere else**, such as a `capabilities` member on the
  collection resource, which §2.2 used to suggest, adds a `describedby` link to it or serves it at
  the default path as well.
- **An MCP server** exposes the document as a resource, and names it in each tool's `_meta`.

The grammar and its `$id` are unchanged. No filter changes meaning.

## Costs and risks

- An implementation that conformed yesterday doesn't conform today until it publishes the document.
  Before 1.0, §9 allows that in a minor release, and the changelog records it.
- `/capabilities` can collide with an item route. The `describedby` alternative exists for that
  case.
- The MCP `_meta` key is this specification's convention, not MCP's. A client that doesn't know it
  can still find the resource by listing resources.
