# 0005 — An empty range is FALSE only where a comparison could be made

**Status:** withdrawn (proposed 2026-12-14; superseded before acceptance by [`0012`](./0012-an-empty-range-is-false.md), at the specification editor's request) · **Affects:** SPEC.md §5.3 · **Grammar version:** unchanged

## Context

§5.3 defined `{"$between": [lo, hi]}` as `value >= lo AND value <= hi` and then said: "If `lo > hi`
the range is empty and the result is FALSE, not an error." §5 opens with the rule that governs
absence: "Unless stated otherwise, an operator applied to a path that resolved to nothing yields
UNKNOWN."

[#44](https://github.com/OpenPredicate/open-predicate/issues/44) asked whether the empty-range
sentence is one of those "stated otherwise" cases. It set out two readings:

1. **FALSE only where the comparison could be made.** An empty range is FALSE for a present value of
   the bounds' type. An absent, null or mistyped value is still UNKNOWN. This is what
   `value >= lo AND value <= hi` gives anyway, and what SQL's `x BETWEEN 10 AND 1` gives when `x` is
   NULL.
2. **FALSE for every record.** "The result is FALSE" is a "stated otherwise" that overrides the
   absence rule.

They only differ under negation. `{"weightKg": {"$nbetween": [20, 10]}}` against `{"id": "a"}`
excludes the record under reading 1 and matches it under reading 2. So does
`{"$not": {"weightKg": {"$between": [20, 10]}}}`.

The question was found by the prose-only run in
[#18](https://github.com/OpenPredicate/open-predicate/issues/18) (`experiments/prose-only`). A fresh
agent working from SPEC.md alone chose reading 1, and recorded it as the reading it was least sure
of. No vector decided it, because the vectors then covered only `core`, and `$between` belongs to
`ranges`. The ranges vectors added since left it open on purpose.

### What this record does not do

It does not change the grammar, make an empty range an error, or touch mixed-type bounds, which
were already UNKNOWN. It does not change `$between` or `$nbetween` for a range that is not empty.

## Decision — reading 1

§5.3 now says that an empty range is FALSE for a value that can be compared with the bounds, because
none lies between them. A value that is absent, `null` or of another type is still UNKNOWN, as the
expansion gives (§4.1, §4.3). The sentence names the issue's own example: `{"weightKg":
{"$nbetween": [20, 10]}}` does not match a record without `weightKg`, and neither does `$not` around
the `$between`.

The empty-range sentence is then a consequence of the definition rather than an exception to it.
It still has a job: it says that `lo > hi` is not an error, so an implementation must not reject it
as `invalid-operand`, and it tells a reader that the FALSE is intended.

**Why not reading 2.** Three reasons.

- **It would make `$between` the only ordering operator that is not UNKNOWN on absence.** `$gt`,
  `$gte`, `$lt` and `$lte` all are (§5.2, §4.3). `$between` is defined in terms of two of them.
  Reading 2 makes the definition and the special case disagree for one shape of operand, so a
  compiler that expands `$between` into `>=` and `<=`, as `experiments/filter-to-sql` does, would
  need an extra branch to be wrong.
- **It makes `$nbetween` widen the result set on a value nobody supplied.** Under reading 2, an
  empty `$nbetween` matches every record that lacks the field. §2.1 calls widening "the most
  dangerous possible failure mode for an authorization-adjacent filter". Here a client that
  computed its bounds in the wrong order would get records it never asked about.
- **It disagrees with SQL.** The SQL standard defines `x BETWEEN 10 AND 1` as
  `x >= 10 AND x <= 1`, which is NULL when `x` is NULL. A server that compiles to SQL gets
  reading 1 for free, and reading 2 only with a `CASE` on the operands.

**What is given up.** An implementation can no longer fold an empty range to the constant FALSE
for every record. It can still fold it to "FALSE where the value is comparable, UNKNOWN
otherwise", which for a typed column is `CASE WHEN x IS NULL THEN NULL ELSE FALSE END`.

## Evidence

Eight vectors in `conformance/ranges.json` decide it, `q04` to `q11`. They cover `$between`,
`$nbetween` and `$not` around `$between`, against a present value, a missing one, a null one and one
of another type. `$between` alone can't tell the readings apart, because FALSE and UNKNOWN both
exclude. `q10` and `q11` add `$unknownAs: true`, which turns only UNKNOWN into TRUE, so they select
exactly the records the empty range could not be compared with.

| Vector | Filter | Selects |
| --- | --- | --- |
| `q04` | `{"weightKg": {"$between": [20, 10]}}` | nothing |
| `q05` | `{"weightKg": {"$nbetween": [20, 10]}}` | all ten |
| `q06` | `{"born": {"$nbetween": ["2022-12-31", "2020-01-01"]}}` | all but `p10`, which has no `born` |
| `q07` | `{"microchip": {"$nbetween": ["CHIP-999", "CHIP-000"]}}` | all but `p02` and `p06` (null) and `p03` (absent) |
| `q08` | `{"notes": {"$nbetween": [5, 1]}}` | `p02`, `p08`, `p09`, the numeric ones |
| `q09` | `{"$not": {"born": {"$between": ["2022-12-31", "2020-01-01"]}}}` | all but `p10` |
| `q10` | `{"notes": {"$between": [5, 1], "$unknownAs": true}}` | `p01`, `p03`, `p04`, `p05`, `p06`, `p07`, `p10` |
| `q11` | `{"microchip": {"$between": ["CHIP-999", "CHIP-000"], "$unknownAs": true}}` | `p02`, `p03`, `p06` |

An evaluator that answers reading 2 passes `q04` and `q05` and fails the other six. Three
implementations in this repository already gave reading 1's answers: `experiments/filter-to-sql`
under both of its storage bindings, `examples/http-server`'s evaluator, and the evaluator from the
prose-only run. None needed a change.

## Migration

Nothing to migrate for a caller, unless they relied on an empty `$nbetween` matching records that
lack the field. Such a caller can say so with `$unknownAs: true`.

For an implementer: one that expands `$between` into `>=` and `<=` already conforms. One that
short-circuits `lo > hi` to FALSE for every record must keep UNKNOWN for absent, null and mistyped
values instead.

## Costs and risks

- **A computed range that comes out backwards still silently matches nothing.** That was true
  before and stays true. Rejecting `lo > hi` was not on the table: §5.3 said "not an error", and a
  filter built from two user inputs should not fail because the user typed them in the other order.
- **"Can be compared with the bounds" leans on §5.2.** For numbers and strings that is clear. A
  server that maps an operand into a declared type at the boundary (§4.3) compares in that type,
  so a date column with string bounds is comparable after the mapping. That is §4.3's existing rule
  and needs no new text.

## Follow-ups, explicitly out of scope

- Whether mixed-type bounds should be rejected rather than evaluated as UNKNOWN. §5.3 says they
  SHOULD be of the same type. This record does not revisit it.

## Results

SPEC.md §5.3's empty-range sentence is replaced by four sentences. No section is renumbered. The
schema is byte-identical and the `$id` still names `v0.4.0`, because §9 ties the `$id` to the grammar.
The schema's `$nbetween` description already said it is UNKNOWN when the field is null or absent,
and the README's table says nothing about empty ranges, so neither changes.
`conformance/ranges.json` gains `q04` to `q11`. `conformance/README.md` no longer lists the question
as open.
