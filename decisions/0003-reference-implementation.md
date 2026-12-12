# 0003 — A reference implementation, outside the specification package

**Status:** proposed · **Affects:** repository layout, CI, release process · **Grammar version:** unchanged

## Context

The only executable implementation of OpenPredicate is `experiments/filter-to-sql`, which the
repository describes as "an exercise, not a deliverable". It compiles a filter to SQLite or
PostgreSQL with every operand bound, it passes `conformance/core.json` under both of its storage
bindings, and it covers 33 of 34 operators. Nobody can depend on it: it is not published, makes no
stability promise, and is labelled as something not to rely on.

That leaves an implementer, increasingly a coding agent, two paths, and both are bad:

- **Write the compiler from the prose.** This is what agents do. In agent-authored pull requests,
  29.5% imported a library but only 1.3% added a new dependency ([Twist & Zhang, MSR
  2026](https://2026.msrconf.org/details/msr-2026-mining-challenge/2/A-Study-of-Library-Usage-in-Agent-Authored-Pull-Requests)).
  The hardest rule to get right by hand is the one that matters most: operands MUST be bound
  (SPEC.md §7, `decisions/0002`). The conformance runner now catches an implementation that
  interpolates, but only after the code exists.
- **Copy the experiment.** Copied code receives no fixes, and the copy carries the experiment's
  label, or loses it, which is worse.

The issue is [#24](https://github.com/OpenPredicate/open-predicate/issues/24). It also blocks the
implementers' MCP server ([#29](https://github.com/OpenPredicate/open-predicate/issues/29)) and
shapes the Python implementation ([#25](https://github.com/OpenPredicate/open-predicate/issues/25)).

### What this record does not do

It does not change the grammar or any normative text. It does not make any implementation
normative: SPEC.md stays the authority. It does not decide the reference implementation's API in
detail, beyond what a conformance claim needs.

## Decision 1 — the reference implementation lives in its own repository

A new repository, `OpenPredicate/open-predicate-sql`, publishing `@open-predicate/sql`: a filter
compiled to `{ sql, params }`, every operand bound.

Considered and rejected:

- **Keep the experiment, and document it as copyable.** This costs nothing, and it is the status
  quo that produced the problem. A copy is a fork with no upstream.
- **A second package in this repository** (an npm workspace, say `packages/sql/`). One CI and one
  pull request for a change that touches both, which is real convenience. Rejected for three
  reasons:
  1. It makes the specification's repository a code repository. CONTRIBUTING.md's case for
     keeping the toolchain to ajv, that "a specification repository that is expensive to check
     out is a specification with fewer implementations", applies to a database driver in CI.
  2. An implementation shipped from the specification's own repository reads as the
     specification. Disagreements between them get settled by whichever is easier to change,
     which is usually the code. GOVERNANCE.md wants independent implementations, and the first
     one should be held to the same standard as any other.
  3. Trusted publishing is per package and per workflow file (RELEASING.md). A second package
     here means a second publisher bound to `release.yml`, and a release workflow that ships two
     packages on one tag, or learns to tell them apart.

What keeps two repositories in step is the pattern that already works for the site:

## Decision 2 — this repository's CI runs the implementation against the change

A CI job, like the `site` job, checks out `open-predicate-sql` (a branch with the same name if one
exists, else `main`) and runs it against this checkout's `conformance/` vectors with the
conformance runner. A specification change that breaks the reference implementation fails here,
before it merges, and the fix is a paired branch there. That is the same workflow as the site.

## Decision 3 — what the reference implementation promises

- **Profiles:** `core`, `strings`, `ranges` and `collections` in full, which are the generator's
  defaults. Others are added whole or not at all (§2.1).
- **Dialects:** SQLite and PostgreSQL.
- **Safety:** every operand bound. The caller passes the set of exposed field paths, and that
  argument is required, so nobody can build the allowlist by forgetting to (§3.5, §7). The
  hostile-operand vectors are part of its test suite.
- **Conformance:** passes every vector for the profiles it claims, in CI, against the released
  vectors and against this repository's `main`.
- **Precedence:** where it and SPEC.md disagree, SPEC.md is right. The disagreement is filed here
  as an `implementation report` or a `spec ambiguity`, exactly as a third party would file it.
- **Stability:** 0.x, versioned independently of the specification. Each release names the grammar
  versions it supports.

`experiments/filter-to-sql` stays where it is. It is a measurement, its numbers are cited, and its
suite enforces the §7 rule here. The reference implementation starts as a copy of `compile.mjs`
and is maintained separately from then on.

## Migration

None. Nothing that exists changes.

## Costs and risks

- **A second repository to maintain**, and a second set of paired branches. The site shows the
  cost is bearable, and also that it isn't zero.
- **A reference implementation attracts the expectation of support.** Its README has to say what
  it is for: a correct, safe default, not a query builder that does everything.
- **Starting from a copy** means two codebases with a common ancestor. The experiment will drift
  from the implementation. That is acceptable only because the experiment's job is to be a fixed
  measurement.

## Open question

Should `examples/mcp-server` move from the experiment's compiler to `@open-predicate/sql`? It is
what adopters copy, so it should show the real dependency. But this repository's rule against dev
dependencies beyond ajv would then need an exception for the examples, which is a governance change
of its own.

## Follow-ups, explicitly out of scope

- The repository itself, its first release, and the trusted-publisher bootstrap (RELEASING.md).
- The CI job in Decision 2.
- The Python implementation (#25), which should follow the same three decisions in a repository of
  its own.
- ORM adapters (Prisma, Drizzle, SQLAlchemy).

## Results

None yet. This section records what happened once the decision was applied.
