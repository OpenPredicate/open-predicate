# Experiment: implementing from the prose alone

**This is an exercise, not a deliverable.** Nothing here is published, and nothing in the
specification, the schema or `tools/` depends on it.

The cheapest way to find an ambiguity in a specification is to have someone implement it from the
text and see where they diverge. GOVERNANCE.md ranks an independent implementation above a feature,
and there are none yet. A fresh agent that has read only `SPEC.md` is a cheap, repeatable stand-in
([#18](https://github.com/OpenPredicate/open-predicate/issues/18)).

## Method

1. `node experiments/prose-only/prepare.mjs --sections 5.1,5.2 --out <dir>` writes a workspace
   holding `SPEC.md` and `BRIEF.md`, and nothing else. It refuses a directory inside this
   repository, where the agent could find `experiments/filter-to-sql` and the conformance vectors.
2. A fresh agent is given the directory and told to read nothing else. The brief asks for
   `evaluate.mjs`: an in-memory evaluator for `core` and the sections under study, plus `READINGS`,
   a list of every place it had to interpret the prose, with the words it relied on.
3. `node experiments/prose-only/triage.mjs <dir> --sections 5.1,5.2` runs the evaluator against
   `conformance/core.json`. For each vector it gets wrong, it prints the filter, both answers, the
   sections involved and the agent's readings for those sections: the material of a *spec
   ambiguity* issue.
4. A person sorts each disagreement, and each reading worth a second look, into one of three
   classes: an **agent mistake** (the prose is clear and the agent misread it), a **vector bug**
   (the prose is clear and the vector contradicts it) or a **real ambiguity** (two readings both
   survive the text).

The run is only as independent as the agent's instructions are obeyed. Nothing enforces them: the
agent runs with tools that could read other files. The recorded run made four tool calls, and the agent
reported reading the two workspace files, writing one and running `node` once, which is consistent
with the instruction having been followed.

Not in scope, per #18: filing issues automatically, and running this in CI. `triage.test.mjs`
checks the scripts against a stand-in evaluator, but nothing here calls a model.

## The recorded run: §5.1–§5.4

[`runs/2026-12-12-sections-5.1-5.4/`](./runs/2026-12-12-sections-5.1-5.4/) holds the brief, the
agent's `evaluate.mjs` and the triage output. The agent was a fresh Claude Opus 5.5 subagent with
no context but the brief, on the `SPEC.md` of 0.7.0.

**It passed all 38 core vectors, and the recheck.** There is no disagreement with the vectors to
triage. That is a weaker result than it sounds, for two reasons:

- **§5.3 has no vectors at all.** `$between` and `$nbetween` are the `ranges` profile, and the
  vectors cover only `core`, so the run says nothing about §5.3. Its one real ambiguity, below, is
  in that section.
- **The vectors were lifted mostly from one implementation's tests.** An evaluator that agrees with
  them agrees with that implementation. Agreement on 38 filters is evidence, not proof, that the
  prose and the vectors say the same thing.

So the readings are the result. The agent recorded 25. Fourteen fall in §5.1–§5.4, and those are
triaged here. The other eleven concern §1–§4 and §5.11, are outside this run's sections, and are
left for a run that studies them.

| Reading | Section | Class | Why |
| --- | --- | --- | --- |
| An empty range (`lo > hi`) is FALSE only for a comparable value; an absent, null or mistyped value stays UNKNOWN, so `$nbetween` over an empty range does not match them | §5.3 | **real ambiguity** | "the result is FALSE" can be read as absolute, which would make `$nbetween` match records missing the field. SQL's `BETWEEN 10 AND 1` on NULL is NULL, which is the agent's reading, but the prose does not say so. No vector decides it. |
| A null value against a non-null operand is UNKNOWN, not FALSE | §5.1, §4.3 | **wording gap**, settled | §5.1 ("only absence and `null` produce UNKNOWN") and the §4.2 table agree with the agent, and vector c05 checks it. But §4.3's table says a type mismatch under `$eq`/`$ne`/`$in`/`$nin` is FALSE without carving out `null`, and `null` is a JSON type. The agent had to pick which rule wins. |
| `$field` and `$literal` are accepted among `$in` members although they belong to `refs` | §5.4, §2.1 | **wording gap**, settled | The schema decides it: a filter schema generated without `refs` rejects `{"$in": [{"$field": …}]}`. The prose of §5.4 does not say the reference form depends on the profile, so an implementer working from the text implements a profile it was not asked for. |
| Numbers are compared as IEEE doubles, losing precision past 2^53 | §5.1 | agent shortcut | "mathematical value" is clear. The agent knowingly fell short of it, and said so. |
| `$in: []` and `$nin: []` given a meaning | §5.4 | not reachable | The schema's `OperandSet` has `minItems: 1`. The agent was not given the schema. |
| Code-point string order; UNKNOWN ordering for two booleans; UNKNOWN for mixed-type bounds; `$nbetween` as three-valued NOT; `$eq: null` FALSE on a present value; nested nulls compared structurally; `$in` as three-valued OR of `$eq`; arrays compared whole; scalar shorthand | §5.1–§5.4 | clear | The prose says it, and the agent recorded it out of caution. |

**What follows from it**, each filed for a person to decide rather than changed here:

- the empty range, as a spec ambiguity:
  [#44](https://github.com/OpenPredicate/open-predicate/issues/44);
- the two wording gaps, as editorial clarifications:
  [#46](https://github.com/OpenPredicate/open-predicate/issues/46);
- no vector outside `core`: [#45](https://github.com/OpenPredicate/open-predicate/issues/45).

All three are closed. `conformance/` now has vectors for every profile but `text`, `ranges.json`
included. #44 was decided against the agent's reading:
[`decisions/0012`](../../decisions/0012-an-empty-range-is-false.md) makes an empty range FALSE for
every record, so `$nbetween` over one matches a record without the field. The run above is kept as
it happened, on 0.7.0.
