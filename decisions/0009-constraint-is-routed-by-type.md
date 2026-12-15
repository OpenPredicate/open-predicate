# 0009 — A constraint is routed by type, and its object form is canonical

**Status:** accepted (proposed 2026-12-14; accepted 2026-12-15 by the specification editor, Decisions 1 and 2, with the shorthand kept) · **Affects:** `open-predicate-schema.json` `Constraint`; SPEC.md §4.4, §4.7, §5.1; `tools/generate-filter-schema.mjs` · **Grammar version:** `v0.4.0` → `v0.8.0`, accepting the same filters

## Context

[#1](https://github.com/OpenPredicate/open-predicate/issues/1) raised the cost of the scalar
shorthand, `{"status": "open"}` for `{"status": {"$eq": "open"}}`. A constraint is either a scalar or
a constraint object, and the grammar said so with

```json
"Constraint": { "anyOf": [ { "$ref": "#/$defs/ScalarOrNull" }, { "$ref": "#/$defs/ConstraintObject" } ] }
```

A validator reports every branch of a failed `anyOf`. A wrong constraint object was therefore also
reported as a scalar of the wrong type, and a wrong scalar as something that isn't an object. For
`{"address": {"city": "Athens"}}`, ajv said `must be string,number,boolean,null`, then
`must NOT have additional properties`, then `must match a schema in anyOf`. Only the second is the
problem. That matters most to a client that repairs a filter from the error, such as a model calling
a tool.

The issue had two proposals and an open question:

1. Replace `anyOf` with `if`/`then`/`else` on `Constraint`.
2. Demote the shorthand in the prose: define it as a normalisation step, make the explicit form
   canonical, and promote the rule that a field appears once per object out of the end of §4.4.

The open question was whether to drop the shorthand altogether.

## Measurement

The proposal was measured as it stands now, with ajv (strict, `allErrors`). Each fixture under
`tests/fixtures/` was run against the published grammar and against the grammar with `Constraint`
routed by `if: {type: object}`:

- **No verdict changes.** All 32 valid fixtures are still accepted and all 28 invalid ones still
  rejected. The `expectKeyword` each fixture asserts is still reported.
- **21 of the 28 invalid fixtures lose an error from the branch their value's type rules out.** 20
  lose `must be string,number,boolean,null` reported against an object. Fixture 13
  (`{"tags": ["a", "b"]}`) loses `must be object`, and keeps the scalar `type` error, which is the
  right one. The other 7 fail somewhere a `Constraint` doesn't reach, and are unchanged.

The two branches are disjoint by type: `ScalarOrNull` is `type: [string, number, boolean, null]`,
and `ConstraintObject` is `type: object`. So `anyOf` and `if: {type: object}` select the same branch
for every value, and the accepted set can't differ.

## Decision 1: `Constraint` is routed by type

The spec editor chose proposal 1:

```json
"Constraint": {
  "if": { "type": "object" },
  "then": { "$ref": "#/$defs/ConstraintObject" },
  "else": { "$ref": "#/$defs/ScalarOrNull" }
}
```

§9 makes a published schema immutable at its `$id`, so the change ships under a new one. It follows
the existing convention that the `$id` names the release that last moved the grammar:
`https://openpredicate.tech/schema/v0.8.0/open-predicate-schema.json`. `v0.4.0` stays published and
unchanged. Every filter valid under one is valid under the other, so a server can move between them
without notice to its clients.

The generator does the same for each scalar field that keeps the shorthand. It emits
`{"if": {"type": "object"}, "then": <constraint object>, "else": <value>}` where it emitted
`anyOf: [<value>, <constraint object>]`. A per-resource schema is validated by the server like the
grammar, and benefits in the same way. `{"weightKg": 500}` is now reported as `must be <= 200` and
nothing else of substance.

Other `anyOf`s in the grammar are not changed. `$some`'s operand, `Operand`, `OrderedOperand` and
`SizeConstraint` choose between branches that overlap in type, so `if` on type cannot route them.

## Decision 2: the shorthand is a normalisation, and the object form is canonical

The spec editor chose all three parts of proposal 2. A new §4.7 is appended, so nothing is
renumbered. §5.1 keeps a one-line pointer to it.

- **The JSON type decides the form.** An object is a constraint object and is judged as one, which
  is what Decision 1 makes the schema do.
- **The shorthand is normalised before evaluation**, at every place a constraint can appear, and §5
  is stated over the normalised filter. A component that inspects a filter rather than evaluating it
  MUST normalise first or treat both forms as one constraint. This is where the shorthand's cost
  really lies: an authorization check that a filter pins `tenantId`, a cache key, or a planner that
  handles one shape and misses the other. A `pointer` locates a clause as the client wrote it.
- **The constraint object form is canonical.** A filter written by a program SHOULD use it, and a
  filter written by hand MAY use the shorthand. An implementation MUST accept both, and SHOULD
  return the canonical form when it returns a filter it has rewritten.
- **§4.4's "a field appears at most once per object"** now leads its own paragraph, with what a
  program adding a clause has to do. It merges into the existing constraint object, normalising a
  shorthand first. Where the two constraints name the same operator, or either carries
  `$unknownAs`, it uses an explicit `$and` instead. The `$unknownAs` case is new: the modifier
  resolves the whole object it sits in (§4.6), so merging would silently extend it to the other
  constraint.

## Decided at acceptance: the shorthand is not dropped

The specification editor accepted Decisions 1 and 2 and settled this question: "we are not dropping
the shorthand". The shorthand stays in the grammar. Dropping it would invalidate filters that every grammar version
since 0.1.0 has accepted, and `tests/fixtures/valid/29-*` and `30-*` pin that. It is also the
README's most persuasive line. A canonical form gets most of the benefit for machine-written filters
without the break.

## Migration

- **A server that validates against the grammar** can move to `v0.8.0` at any time. Its clients see
  better errors and no change in what is accepted.
- **A capability document or problem body** that names `v0.4.0` in `queryLanguage` stays correct for
  as long as the server validates against `v0.4.0`.
- **Code that walks a generated filter schema** and expects `anyOf: [value, constraint]` on a scalar
  field must read `then` and `else` instead. `--no-shorthand` output is unchanged.
- **A client or generator that emits the shorthand** keeps working. It SHOULD emit the explicit form.

## Costs and risks

- A new grammar version for a change in errors, not in language. Implementations that vendor the
  schema (open-predicate-java and open-predicate-python) update their copy, and the site publishes
  a second directory.
- **Model providers.** A generated schema is also handed to model providers as a tool's input
  schema, and their schema subsets vary. A provider that drops `if`/`then`/`else` leaves the field
  unconstrained in what it shows the model, and the server still validates it. One that rejects the
  keyword rejects the tool. The September intent-to-filter delivery test didn't cover it.
  [#26](https://github.com/OpenPredicate/open-predicate/issues/26)'s re-test and `--target mcp`
  are where that is settled. Until then, `--no-shorthand` emits neither keyword.
