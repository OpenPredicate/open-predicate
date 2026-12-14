# 0006 — `$exists` on a store that conflates absent and null

**Status:** withdrawn (proposed 2026-12-14; superseded before acceptance by [`0011`](./0011-conformance-does-not-require-core.md), at the specification editor's request) · **Affects:** SPEC.md §2.1, §4.2; `tools/conformance.mjs` · **Grammar version:** unchanged

## Context

Two sentences pulled against each other.

§2.1: "A conforming implementation MUST implement `core` in full", and `$exists` is in `core`.

§4.2: "Implementations backed by a store that cannot distinguish the two (many document stores, most
SQL columns) MUST document which state they report and SHOULD reject `$exists` rather than
approximate it."

[#61](https://github.com/OpenPredicate/open-predicate/issues/61) set out two readings:

1. **`core` is absolute.** A store that cannot tell absent from null cannot conform unless it adds
   a way to, such as a JSON column or a presence flag. §4.2's SHOULD only says how a
   *non-conforming* store should behave.
2. **§4.2 carves an exception.** Rejecting `$exists` as `unsupported-operator` on a path whose store
   conflates the two is conforming, provided the capability document leaves `$exists` out of that
   path's `operators` (§2.2). The `core` vectors that use `$exists` (`c02`, `c03`, `c04`) then
   don't apply to such a path.

The filter that tells them apart is `{"microchip": {"$exists": false}}`, against an implementation
whose `microchip` is a nullable column. Under reading 1 it does not conform to `core`. Under
reading 2 it conforms, by rejecting the filter with `unsupported-operator` at
`/filter/microchip/$exists`.

The issue asked because of JPA. There, almost every path is a typed column, so under reading 1 an
implementation could reach `core` only through a JSON column. Since then, open-predicate-java has
stopped depending on the answer (open-predicate-java#6). Each typed attribute declares what its NULL
means: null by default, absent with `absentWhenNull`, or either, told apart by a boolean presence
flag. open-predicate-python's typed columns still reject `$exists`, and pass `core` only because
its tests read the vectors from a JSON document.

### What this record does not do

It does not change the grammar or `$exists`'s meaning, which stays total (§5.10). It does not let
a store approximate `$exists`. Answering it wrongly, for instance by treating a null column as
absent without saying so, is still non-conforming. It does not touch `$isNull` (see Open
question).

## Decision 1 — reading 2

§2.1 gains a paragraph that points to §4.2. On a path whose store cannot tell an absent field from
a null one, rejecting `$exists` with `unsupported-operator` still implements `core`, provided:

- the implementation documents which paths those are and which state each reports, as §4.2
  already required, and
- its capability document, if it publishes one, leaves `$exists` out of those paths' `operators`
  (§2.2).

§4.2 gains a sentence. The rejection is an `unsupported-operator` error pointing at the
`$exists`, and it does not cost the implementation `core`.

The capability condition says "if it publishes one" because §2.2 makes publishing a capability
document a SHOULD. Making it a MUST only for this case would put a requirement in §2.1 that §2.2
doesn't state. An implementation that publishes one has to make the per-path `operators` agree
with what it rejects. That is what §2.2 already says `operators` are for: "the authoritative list
where a profile is only partly implemented".

**Why not reading 1.** §4.2 already told these stores to reject. Reading 1 turned that advice into
an instruction to be non-conforming, and every SQL-backed implementation would have to choose
between approximating `$exists`, which §4.2 advises against, and adding a presence column it
doesn't need for anything else. Rejection is the honest behaviour that §2.1 itself asks for when a
backend can't evaluate a clause: "MUST reject an operator it does not support … MUST NOT silently
ignore the clause". The client learns from the error, and from `operators` before it ever sends
the filter, that this path can't answer the question.

**What is given up.** `core` no longer guarantees that `$exists` works on every path. A client has
to read `operators` per path. §2.2 already told it to, and to never derive a path's operators from
`profiles`, so a client that followed §2.2 loses nothing.

## Decision 2 — the runner can be told which paths conflate the two

If the rejection conforms, the conformance runner has to be able to count it as conforming.
Otherwise an implementation that follows §4.2 fails `c02`, `c03`, `c04`, `b09` and `b10`, and has
to explain the failures by hand in its implementation report.

`conformance --conflated <path>`, repeated for each path, and `runConformance(evaluate, suite,
{ conflated })`, declare the paths. For a vector that uses `$exists` on a declared path:

- an answer equal to `expect` passes, as before;
- a rejection with `unsupported-operator` and a `pointer` to that `$exists` passes, and is reported
  as passed by rejection;
- anything else fails, including a rejection with another condition or no pointer, or a pointer
  to a different clause.

Every other vector is unaffected. Declaring a path excuses only `$exists` on it, never `$isNull` or
`$eq`, and never a rejection of a vector that does not use `$exists` there.

The runner reads the condition from what the module throws, or from the body of a non-2xx HTTP
response. That is an object with a `type`, which is a problem type URI or a bare condition, and a
`pointer`, either at the top level or under `problem`. The pointer may be into the request body
(`/filter/microchip/$exists`) or into the filter (`/microchip/$exists`), because a module evaluator
receives the filter alone.

A path is matched as the filter writes it. Inside `$some` or `$every` the paths resolve against the
element (§3.4), so `--conflated boosterDue` covers
`{"vaccinations": {"$some": {"boosterDue": {"$exists": true}}}}`. This is a convention of the tool,
not of the specification. How a quantifier's element paths are named in the exposed set and in the
capability document is [#57](https://github.com/OpenPredicate/open-predicate/issues/57)'s question,
and this record doesn't answer it. If #57 gives them a record-rooted name, the runner can accept
that name too.

**Why a declaration rather than accepting any `unsupported-operator` on `$exists`.** The runner
can't see the store. Without a declaration, an implementation that rejected `$exists` everywhere
would pass, on a document store that could have answered it. The declaration makes the claim
explicit and puts it in the report, where a reader can check it against the capability document.

**Why not derive it from the capability document.** A path can leave `$exists` out of `operators`
for another reason. The generator omits it where a property is required all the way up, because
it would be a constant (README, *Operators follow the type*). The runner can't tell the two apart.

## Evidence

`tests/conformance-runner.test.mjs` drives the runner with stand-ins. A store that rejects
`$exists` on `microchip` passes `core` when `microchip` is declared, and fails `c02` when it isn't.
The rejection must be `unsupported-operator` and must point at the `$exists`. `malformed-query`,
`unknown-field`, a pointer to `/filter/microchip`, or no pointer, all fail. Declaring `microchip`
does not excuse a rejection of `$isNull` on it (`c01`), or of `$exists` on `notes` (`c03`). An
answer on a declared path is still checked. `b09` and `b10` pass by rejection with `boosterDue`
declared, and fail with `vaccinations` declared instead. The CLI takes the flag for a module and
for a URL.

`experiments/filter-to-sql/conformance.test.mjs` runs the reference compiler's real rejection
through the runner. Under its hybrid binding, `species` is a nullable column, and the compiler
already rejects `$exists` on it with `unsupported-operator` at `/filter/species/$exists`, citing
§4.2. With `species` declared the vector passes, and without the declaration it fails. Under the
document binding the compiler answers instead, and the answer is checked.

## Migration

Nothing to migrate for a caller who reads `operators` per path, as §2.2 requires.

For an implementer:

- One that rejects `$exists` on conflating paths may claim `core`. It lists `core` in `profiles`,
  leaves `$exists` out of those paths' `operators`, and documents which state each path reports.
  It runs the vectors with `--conflated` for each such path.
- One that answers `$exists` correctly on every path is unaffected.
- One that approximates `$exists` on a conflating path is still non-conforming.

## Costs and risks

- **`core` is no longer uniform across paths.** A generic client can't assume `$exists` everywhere.
  It never could safely, since `unknown-field` and per-path `operators` already varied by path.
- **The runner trusts the declaration.** An implementation can declare a path that it could have
  answered. The report prints the declared paths, so the claim is visible. It can't be verified by
  a tool that doesn't see the store.
- **Matching element paths by their member name can collide.** If a record has a top-level
  `boosterDue` and an element member of the same name, declaring one declares both. No shipped
  vector has that shape.

## Open question

**`$isNull` on a conflating path.** `c01` (`{"microchip": {"$isNull": true}}`, expecting `p02` and
`p06`) and `c07` tell absent from null without `$exists`. `p03` has no `microchip`, so `$isNull` is
UNKNOWN for it. A store that loaded `p03`'s absent `microchip` into a nullable column reports it
as null, as §4.2 lets it, and then matches `p03`. Its answer is right for its data and wrong for
the vectors' records. The runner doesn't excuse it, and this record doesn't decide whether it
should. The options include running such a store against records with that path's absences turned
into nulls, or a declaration that says which state a path reports, as open-predicate-java's
attributes do. Either is a separate decision.

## Follow-ups, explicitly out of scope

- The question above.
- Naming a quantifier's element paths in the exposed set and the capability document (#57).
- Rejection vectors for the five conditions of §8, which `conformance/README.md` lists as not here
  yet.

## Results

SPEC.md §2.1 gains one paragraph and §4.2 gains one sentence. No section is renumbered. The schema
is byte-identical and the `$id` still names `v0.4.0`. The schema's `$exists` description says
nothing about stores, and the README's operator table says "Key present on the record", so
neither changes. `tools/conformance.mjs` gains `--conflated` and exports `existsClauses`. Its JSON
report gains `conflated` and `rejected`. `conformance/README.md` and the README describe the flag.
`experiments/filter-to-sql/evaluate.mjs` now carries the problem on the error it throws, so the
runner can read the condition.
