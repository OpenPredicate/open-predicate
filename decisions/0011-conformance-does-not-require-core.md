# 0011 — Conformance does not require `core`

**Status:** accepted with amendments (proposed 2026-12-14; accepted 2026-12-15 by the specification editor; see *Amendments at acceptance*) · **Supersedes:** 0006, before it was accepted · **Affects:** SPEC.md §2.1, §2.2, §4.2, §8; `tools/generate-filter-schema.mjs`; `tools/conformance.mjs` · **Grammar version:** unchanged

## Context

§2.1 said: "A conforming implementation MUST implement `core` in full. Every other profile is
OPTIONAL, and MUST be implemented in full or not at all." `core` is fifteen operators: the four
logical operators, `$eq` to `$lte`, `$in`, `$nin`, `$exists`, `$isNull` and `$unknownAs`.

That requirement made conformance a matter of how much of the language a backend can evaluate.
Two things show where it bites.

- **`$exists` on a store that conflates absent and null.** §4.2 told such a store to reject
  `$exists` rather than approximate it, and §2.1 then made it non-conforming for doing so.
  [#61](https://github.com/OpenPredicate/open-predicate/issues/61) asked which rule wins, and
  [`0006`](./0006-exists-on-stores-that-conflate-absent-and-null.md) answered with an exception: a
  rejection of `$exists` on a declared conflating path still implements `core`. The exception
  solves one operator on one kind of store. It needed a declaration for the conformance runner
  (`--conflated`), and it left `$isNull` on the same store as an open question.
- **Logical operators on a backend that can't push them down.** A key-value or index-only store
  can often evaluate a conjunction of equalities and nothing else. It can't offer `$or`. Under the
  old rule it couldn't conform at any price, so the honest choice for it was to stop calling itself
  OpenPredicate.

The safety argument for profiles never depended on `core` being mandatory. A profile exists "so
that a server can implement a subset honestly rather than silently mistranslating". What keeps a
subset honest is three rules that the spec already had or has gained since:

1. a declined operator is rejected with `unsupported-operator` and never ignored (§2.1, §8);
2. an accepted operator is implemented exactly, never approximated (§4.2, §5);
3. the capability document is published at a known place (§2.2,
   [`0010`](./0010-the-capability-document-is-required.md), since withdrawn; see *Amendments at
   acceptance*), and its per-path `operators` are authoritative. §2.2 already told a client to read them rather than derive a path's operators
   from `profiles`.

With those in place, a mandatory `core` adds no safety. It only rules out backends that would
follow all three rules.

### What this record does not do

It does not change the grammar, any operator's meaning, or the `$id`. It does not let an
implementation accept part of an operator, nor approximate one. It does not change what a profile
means in `profiles`: a profile listed there is still implemented in full. It does not make implicit
AND optional, because implicit AND is not an operator.

## Decision 1: every profile is optional, `core` included

§2.1 now says that an implementation MAY accept any subset of the operators, which may differ from
path to path. It conforms if:

- **what it accepts on a path, it implements there as §4 and §5 define.** It may narrow an operand
  to the field's domain, answering one outside it with `invalid-operand`, as before. It must not
  accept part of an operator or approximate one;
- **what it declines, it rejects** with `unsupported-operator`, pointing at the clause, and never
  ignores;
- **its capability document says which operators it accepts**, per path in `operators` and for the
  logical operators in `logicalOperators` (Decision 2).

`profiles` stays a claim. A profile is listed only where it is implemented in full, and `core`
follows that rule like the others. `core` remains the set a general-purpose client can expect of
most endpoints, and the conformance vectors keep that name. `profiles` may now be empty.

A path that declines `$eq` declines the scalar shorthand too, since the shorthand is `$eq` written
without its operator (§4.7). The rejection's `pointer` locates the shorthand as written.

§4.2's `$exists` paragraph follows from the general rule and no longer needs an exception. Such a
store SHOULD reject `$exists` and leave it out of the path's `operators`, and declining it is
conforming like declining any operator. That answers #61, and it is why 0006 is superseded: its
Decision 1 is now a special case, and its Decision 2 becomes Decision 4 below.

**Why not keep a floor.** The spec editor considered keeping the logical operators mandatory and
letting only the field-level operators be declined. That needs no new member in the capability
document. But it would rule out the index-only backend above, for a guarantee a client can't use
without reading the capability document anyway. A floor of nothing, with every declined operator
stated in the document, is the most liberal rule that keeps all three of the rules above.

**Why not leave declined logical operators unstated.** A client would then find out only from the
error. That is exactly what 0010 made the capability document required to prevent.

## Decision 2: the capability document states the logical operators

The logical operators `$and`, `$or`, `$nor` and `$not` are not written on a path, so a path's
`operators` can't say that one is declined. §2.2 gains a top-level member:

| Member | Required | Meaning |
| --- | --- | --- |
| `logicalOperators` | yes, where any is declined | The logical operators accepted in a filter, at the top level and in every filter nested in one. Absent means all four. |

Absent means all four, so every capability document written before this record is still correct
for an endpoint that accepts them. A field-level `$not` (§5.13) is a constraint on a path and stays
in that path's `operators`.

## Decision 3: `unsupported-operator` says what is accepted

§8's `unsupported-operator` meant "part of the language but not of this endpoint's profiles". With
per-path subsets, the profiles no longer say what was wrong. The condition now means the operator
isn't accepted where it was written: it isn't in that path's `operators`, or isn't in
`logicalOperators`. The error SHOULD carry an `acceptedOperators` member listing what is accepted
there. A client that never fetched the capability document then still converges in one round trip,
which §8 already promises for `unknown-field` and `invalid-operand`.

## Decision 4: the tools follow

**The generator.** `--profiles` no longer has to include `core`. A narrowed `core` is warned about
like any other narrowed profile, as an omission from `profiles` and not as a loss of conformance.
Where the selection drops a logical operator, the capability document carries `logicalOperators`.
Otherwise the document is unchanged, so every committed output is byte-identical.

**The conformance runner.** 0006's `--conflated` declared the paths where rejecting `$exists`
conformed. Any operator may now be declined anywhere, and the runner still can't see the store, so
the declaration it checks a rejection against becomes the capability document.
`--capabilities <file or URL>`, or `runConformance(evaluate, suite, { capabilities })`, gives it
one. A vector then also passes when the evaluator rejects it with `unsupported-operator` and a
`pointer` to a clause of the vector's filter that the document declines: an operator missing from
that path's `operators`, a logical operator missing from `logicalOperators`, or a scalar shorthand,
as `$eq`, where `$eq` is missing. A path inside `$some` or `$every` is looked up by the name §3.5
gives it, `vaccinations.boosterDue`. The vector is reported as passed by rejection, with the
operator and path it declined.

Anything else still fails: a rejection with no document, a rejection of an operator the document
says is accepted, another condition, no pointer, or a pointer to some other clause. That keeps the
runner a check on §2.1's first rule as well as its second. An implementation that rejects an array
operand to `$eq` while listing `$eq` accepts part of an operator, and fails. A profile whose
vectors all passed by answer is reported as claimable in `profiles`, and one with a rejection is
not. `--conflated` was never released, so it is removed rather than deprecated.

**Why not accept any well-formed rejection.** It would need no flag. But an evaluator that rejects
everything would pass every vector, and so would one that declines part of an operator, which
§2.1 forbids. The capability document is the implementation's own public claim, so checking
against it costs the implementer nothing they don't already owe.

## Migration

- **A client** that reads `operators` per path, as §2.2 already required, has nothing to change.
  It also reads `logicalOperators` before writing `$or`, `$nor`, `$not` or `$and`, and treats it
  as all four when absent. A client that assumed `core` on every conforming endpoint must now read
  the document.
- **An implementation that implements `core`** is unaffected.
- **An implementation that declined part of `core`**, and so didn't conform, conforms now if it
  rejects what it declines and its capability document says so. It leaves `core` out of
  `profiles`.
- **An implementation that relied on 0006** (rejecting `$exists` on a conflating path while
  listing `core`) leaves `core` out of `profiles`, because it no longer implements all of `core`.
  It conforms either way. Its capability document's per-path `operators` already left `$exists`
  out.
- **A caller of the conformance runner** that passed `--conflated` passes `--capabilities` with a
  document that leaves `$exists` out of those paths instead.

## Costs and risks

- **No baseline.** A generic client can't assume any operator works on a conforming endpoint,
  and must read the capability document before writing a filter. That is the cost of the liberal
  rule, and the reason it depends on 0010. If 0010 is not accepted, this record has to be
  reconsidered.
- **"Conforming" says less.** An endpoint that accepts only `$eq` on one path conforms. The word
  now promises correctness, not coverage. Coverage is what `profiles` claims.
- **`profiles` loses `core` where 0006 would have kept it.** A store that rejects `$exists` on one
  conflating path stops listing `core`, though it accepts every other `core` operator everywhere.
  0006 avoided that with an exception. This record does not, because an exception for one operator
  is the shape that left `$isNull` unanswered. The per-path `operators` say what it does accept.
- **The runner trusts the capability document.** It checks that the implementation rejects what
  the document declines, not that the store couldn't have answered. An implementation that
  declines everything, and says so, passes every vector by rejection. That is conforming under
  Decision 1, and the report says no profile is claimable.

## Open question

**`$isNull` on a conflating path, as the vectors' records see it.** Carried over from 0006. `c01`
and `c07` tell absent from null without `$exists`. A store that loads `p03`'s absent `microchip` as
a null column then matches `p03` for `$isNull: true`. Its answer is right for its data and wrong
for the vectors' records. This record narrows the question: such a store may now decline `$isNull`
on that path and conform. Whether the runner should also let it answer against records with that
path's absences turned into nulls is still undecided.

## Follow-ups, explicitly out of scope

- The question above.
- Rejection vectors for the five conditions of §8, which `conformance/README.md` lists as not here
  yet.
- The libraries: open-predicate-java's `FilterSchemaGenerator` mirrors the JS generator's selection
  and warnings, and open-predicate-python's capability document. Both follow in their own PRs.

## Amendments at acceptance

The specification editor accepted Decision 1 ("conformance is based on the operators and
capabilities an implementation chooses to implement") and Decisions 2 to 4, with three changes.
They follow from rejecting [`0010`](./0010-the-capability-document-is-required.md): the capability
document stays optional ([`0014`](./0014-the-capability-document-is-optional.md)).

1. **Decision 1's third rule is conditional.** Where an implementation publishes a capability
   document, the document says which operators it accepts, per path and in `logicalOperators`. An
   implementation with no document still conforms. A client without one learns what is accepted
   from the `acceptedOperators` of the rejection, which Decision 3 already provides, so the
   "no baseline" cost above no longer depends on 0010.
2. **§4.2 keeps its 0.7.0 text.** The editor: "the spec should not change for implementation
   details in specific stores". The sentence this record added to §4.2 is removed. A store that
   rejects `$exists` is covered by §2.1's general rule, with no paragraph of its own.
3. **The runner's `--capabilities` is a declaration the implementer passes in.** It needn't be
   published anywhere. Since [`0013`](./0013-an-array-exposes-its-elements.md), element members
   have no entries of their own, so a rejection of an operator inside `$some` or `$every` can't be
   matched against the declaration and fails.

## Results

SPEC.md §2.1 is rewritten in place, with no section renumbered. §2.2 gains `logicalOperators` and
rewords `operators`. §4.2's last sentence and §8's `unsupported-operator` row and recovery member
change. The schema is byte-identical and the `$id` still names `v0.8.0`. 0006's status line says it
is superseded. The generator and the runner change as Decision 4 says, in their own PR.
