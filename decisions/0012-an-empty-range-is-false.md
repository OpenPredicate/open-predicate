# 0012 — An empty range is FALSE for every record

**Status:** accepted (proposed 2026-12-15; accepted 2026-12-15 by the specification editor) · **Supersedes:** 0005, before it was accepted · **Affects:** SPEC.md §5.3; `open-predicate-schema.json` `$nbetween` description; `conformance/ranges.json` · **Grammar version:** unchanged

## Context

[#44](https://github.com/OpenPredicate/open-predicate/issues/44) asked how §5.3's empty-range
sentence, "If `lo > hi` the range is empty and the result is FALSE, not an error", reads with §5's
opening rule: "Unless stated otherwise, an operator applied to a path that resolved to nothing
yields UNKNOWN." It set out two readings:

1. **FALSE only where the comparison could be made.** An absent, null or mistyped value is still
   UNKNOWN, as `value >= lo AND value <= hi` gives.
2. **FALSE for every record.** The empty-range sentence is one of the cases §5 means by "unless
   stated otherwise".

They differ only under negation: `{"weightKg": {"$nbetween": [20, 10]}}` against a record without
`weightKg` excludes it under reading 1 and matches it under reading 2.

[`decisions/0005`](./0005-empty-range-is-unknown-when-missing.md) chose reading 1, and its text
reached `main` with eight vectors while it was proposed. The specification editor rejected it:

> if lo > hi then the result should be false, i don't want another condition

0005 is withdrawn, and this record replaces it before either was released.

### What this record does not do

It does not change the grammar, make an empty range an error, or change mixed-type bounds, which
stay UNKNOWN. It does not change `$between` or `$nbetween` over a range that is not empty.

## Decision — reading 2

An empty range is FALSE for every value, including one that is absent, `null` or of another type.
§5.3 says so, and names it as one of the cases §5 means by "unless stated otherwise".
`{"weightKg": {"$nbetween": [20, 10]}}` matches every record, and so does `$not` around the
`$between`.

**Why.** The rule is one sentence with no condition attached: when `lo > hi`, nothing is in the
range, so the answer does not depend on the value. A reader does not have to work out whether the
value could have been compared before knowing the answer, and an implementation can fold an
empty range with constant bounds to FALSE without looking at the field.

**Bounds given as field references** (§5.11) are compared per record. Where a reference resolves to
nothing, or to a value of a different type from the other bound, the bounds cannot be ordered, so
the range is not known to be empty and the result is UNKNOWN, as for mixed-type bounds.

**What 0005 argued, and is given up.**

- `$between` is no longer exactly its expansion into `>=` and `<=` for one shape of operand. A
  compiler that expands it has to test `lo > hi` first. With constant bounds that is a test at
  compile time; with a reference it is a `CASE`.
- SQL's `x BETWEEN 10 AND 1` is NULL when `x` is NULL, so a server that compiles to `BETWEEN`
  needs the same test.
- An empty `$nbetween` matches records that lack the field. A client that computes its bounds in
  the wrong order gets every record, not every record that has the field.

## Evidence

`conformance/ranges.json` keeps `q04` to `q11`, with `q06` to `q11` now giving reading 2's
answers. Each one fails an evaluator that answers reading 1.

| Vector | Filter | Selects |
| --- | --- | --- |
| `q04` | `{"weightKg": {"$between": [20, 10]}}` | nothing |
| `q05` | `{"weightKg": {"$nbetween": [20, 10]}}` | all ten |
| `q06` | `{"born": {"$nbetween": ["2022-12-31", "2020-01-01"]}}` | all ten, `p10` (no `born`) included |
| `q07` | `{"microchip": {"$nbetween": ["CHIP-999", "CHIP-000"]}}` | all ten, the null and absent ones included |
| `q08` | `{"notes": {"$nbetween": [5, 1]}}` | all ten, whatever type `notes` holds |
| `q09` | `{"$not": {"born": {"$between": ["2022-12-31", "2020-01-01"]}}}` | all ten |
| `q10` | `{"notes": {"$between": [5, 1], "$unknownAs": true}}` | nothing: there is no UNKNOWN to resolve |
| `q11` | `{"microchip": {"$between": ["CHIP-999", "CHIP-000"], "$unknownAs": true}}` | nothing |

`experiments/filter-to-sql` gains `c15` and `c16`, which decide an empty range per record through
a `$field` bound against a missing value.

## Migration

For a caller: an empty `$nbetween`, or `$not` around an empty `$between`, now also matches records
where the field is absent, `null` or of another type. A caller who wants only records that have the
field can AND an `$exists`.

For an implementer: test `lo > hi` before expanding `$between`. `experiments/filter-to-sql` and
`examples/http-server` needed that change; the Java and Python implementations need it too.

## Results

SPEC.md §5.3's empty-range sentences are replaced. No section is renumbered. The schema's
`$nbetween` description no longer says, without exception, that it is UNKNOWN on a null or absent
field. The grammar is unchanged, so the `$id` is untouched by this record.
`conformance/ranges.json` `q05` to `q11` and `conformance/README.md` are updated,
`experiments/filter-to-sql` and `examples/http-server` test `lo > hi` first, and the
`experiments/filter-to-sql` README counts its two new cases.
