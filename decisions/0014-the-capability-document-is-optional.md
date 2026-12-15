# 0014 — The capability document is optional, and found at a known place when there is one

**Status:** accepted (proposed 2026-12-15; accepted 2026-12-15 by the specification editor) · **Supersedes:** 0010, before it was accepted · **Affects:** SPEC.md §2.1, §2.2, §7, §8 · **Grammar version:** unchanged

## Context

0.7.0's §2.2 said an implementation SHOULD publish which profiles and fields it accepts, and named
no location for it. [#2](https://github.com/OpenPredicate/open-predicate/issues/2) objected that a
client couldn't find a document with no known address.
[`decisions/0010`](./0010-the-capability-document-is-required.md) answered by making the document
required (MUST) and fixing its location: `GET {collection}/capabilities`, a `describedby` link, or
an MCP resource. Its text reached `main` while it was proposed, and
[`0011`](./0011-conformance-does-not-require-core.md) leaned on it.

The specification editor rejected the MUST. Adopters want to implement search, and a required
second endpoint works against that: "the capabilities document will always be optional". They kept
the location, as a SHOULD.

## Decision 1: the document is optional

§2.2 says an implementation MAY publish a capability document. It is OPTIONAL, and conformance
never depends on it. Nothing in the specification requires one: §2.1's third rule applies only
where there is a document, §7's advice to keep expensive operators off unindexed fields no longer
goes through the document, and §8 describes `unsupported-operator` by what is accepted rather than
by the document's members.

What a client loses without one, it gets back from the errors. `unknown-field` carries
`queryableFields`, `invalid-operand` carries `accepted`, and `unsupported-operator` carries
`acceptedOperators` (0011's Decision 3). A client converges in one round trip with or without the
document. A per-resource filter schema (§6) also carries the fields, operators and domains, and it
is what an OpenAPI document or an MCP tool already ships.

## Decision 2: where there is one, it is at a known place

An implementation that publishes the document SHOULD put it where a client finds it without being
told. These are 0010's places:

- over HTTP, `GET {collection}/capabilities`, or a URL named by a `describedby` link on the
  collection's and the search endpoint's responses, `400`s included;
- for a tool, as in MCP, a resource named in the tool's `_meta` under
  `tech.openpredicate/capabilities`.

The caching advice (an `ETag`, `304`, `notifications/resources/updated`) stays a SHOULD. That
answers #2 for an implementation that publishes the document, and costs nothing for one that doesn't.

## Migration

Against 0.7.0: an implementation that published a document somewhere else, such as a
`capabilities` member on the collection resource, SHOULD also serve it at one of the places above.
Nothing else changes. Against `main` before this record: an implementation that added a document
only because 0010 required it may drop it.

## Costs and risks

- **No document, no up-front answer.** A client finds out what an endpoint declines from the
  first rejection rather than before writing the filter. That is one round trip, which §8 was
  written to make enough.
- **"SHOULD put it there" can be ignored.** A document at an unusual address is still found
  through the `describedby` link, which is the reason that link is also a SHOULD.

## Results

SPEC.md §2.2's opening paragraph makes the document optional, and the location rules become
SHOULDs for an implementation that publishes one. §2.1's third rule is conditional. §7's advice on
expensive operators and §8's `unsupported-operator` row, recovery members and `describedby`
sentence no longer presuppose a document. README, COMPARISON.md, the OpenAPI examples, both example
servers' READMEs and the skill call the document optional. The example servers keep serving it, as
an implementation that chooses to.
