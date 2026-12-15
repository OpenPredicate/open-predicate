# 0013 — Exposing an array exposes its elements' members

**Status:** accepted (proposed 2026-12-15; accepted 2026-12-15 by the specification editor) · **Supersedes:** 0008, before it was accepted · **Affects:** SPEC.md §2.2, §3.5, §8; `tools/generate-filter-schema.mjs` · **Grammar version:** unchanged

## Context

[#57](https://github.com/OpenPredicate/open-predicate/issues/57) asked how a path inside a quantifier
relates to the set of exposed paths. In `{"vaccinations": {"$some": {"vaccine": "rabies"}}}`,
`vaccine` resolves against each element (§3.4), and §3.5 said nothing about whether exposing
`vaccinations` exposes it. The issue set out two readings:

1. **Exposing an array exposes its elements' members.**
2. **Element members are exposed on their own,** under names of their own.

[`decisions/0008`](./0008-element-members-are-exposed-one-by-one.md) chose reading 2. It named
element members `vaccinations.vaccine`, and listed them in the capability document with a new
`within` member saying which array's quantifier to write them in. It then needed a third decision,
because equality on the whole array compares every member of every element (§5.1) and so reads a
"private" member without naming it. That rule had to be a SHOULD. Its text reached `main` while the
record was proposed. The specification editor chose reading 1 instead, and 0008 is withdrawn.

### What this record does not do

It does not change the grammar or any operator's semantics. It does not change how an indexed path
is exposed: `items[0].sku` is still a path of its own (§3.5).

## Decision 1: reading 1

§3.5 now says that exposing an array exposes its elements, members included, at every depth of
nested quantifiers. A path inside a quantifier over an exposed array needs no exposure of its own.
A member the elements don't hold at all is an unknown path, rejected with `unknown-field` as at the
record's level, and §8's `queryableFields` lists the members the elements do hold, written as they
are inside the quantifier.

**Why.** It is one rule with no names to invent. Equality already reaches every member of a value,
so reading 1 states what the language does anyway, rather than hiding members from paths while
equality goes on reading them. Clients already learn element members, with their types, from the
generated filter schema, which describes them inside `$some` and `$every`. Listing them again in the
capability document would repeat it under a naming convention of its own.

## Decision 2: an array with a private member offers nothing that reaches its elements

An implementation that keeps a member of an array's elements private accepts only `$size`, `$exists`
and `$isNull` on that array. It MUST NOT accept `$some`, `$every`, `$hasAll`, `$eq`, `$ne`, `$in` or
`$nin` there, and rejects them with `unsupported-operator`.

This is the only place a private member is mentioned, and it follows from Decision 1: since exposing
an array to those operators exposes every member of its elements, an array with a private member
cannot be exposed to them. An API that wants its elements filterable without the member exposes a
view of the resource that leaves it out.

## The generator

- The capability document lists the record's paths only. No entry carries `within`.
- An array whose elements hold a member marked `x-open-predicate: false`, or excluded with
  `--exclude`, at any depth, is offered only `$size`, `$exists` and `$isNull`, with a warning. Its
  element filter is not emitted.
- As before, whole-array equality on an array of objects is offered only when every member of its
  elements is described, and an object field gets no structural equality. These narrow what the
  spec allows, which a generated schema may always do.

`examples/pet.filter.json` is unchanged, since every member of a vaccination is exposed.
`examples/pet.capabilities.json` loses the three `within` entries 0008 had added.

## Migration

Against 0.7.0, where #57 was open:

- **An implementation that hid some element members while accepting `$some` on the array** must
  either expose them or stop offering the quantifiers and equality on that array.
- **An implementation that accepted every element member with the array** already conforms.

The grammar and its `$id` are unchanged.

## Costs and risks

- **Privacy is coarser.** One private member takes the quantifiers off the whole array, where 0008
  would have hidden just the member. The way around it is a view of the resource, which is also
  the only way that keeps the member out of equality.
- **The capability document doesn't describe element members.** A client that relies on it alone
  learns that `vaccinations` takes `$some`, not what to write inside. The filter schema does say
  it.

## Results

SPEC.md §3.5 replaces 0008's two paragraphs with two of its own. §2.2 drops the `within` row and
the note on `fields`. §8's `queryableFields` sentence now describes the members the elements hold.
The generator follows the rules above, and its tests cover the private-member rule.
`experiments/filter-to-sql` resolves element members against the array's binding, and
`examples/http-server` reads `queryableFields` inside a quantifier from the generated filter
schema, not the capability document. The conformance runner's `--capabilities` finds no entry for
an element member, so a rejection inside `$some` or `$every` fails rather than passing by
rejection.
