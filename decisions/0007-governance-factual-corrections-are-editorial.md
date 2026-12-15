# 0007 — Correcting a factual status line in GOVERNANCE.md is editorial

**Status:** accepted (proposed 2026-12-14; accepted 2026-12-15 by the specification editor) · **Affects:** GOVERNANCE.md · **Grammar version:** unchanged

## Context

GOVERNANCE.md, under *Decision records are the mechanism*, said: "There is currently **exactly one
record**", and linked `0001`. That was true when it was written. `0002` was merged later, and more
records have followed.

[#16](https://github.com/OpenPredicate/open-predicate/issues/16) found it, while the factory
adoption (#14) was turning the repository's other stale counts into tests. This one was left alone
because GOVERNANCE.md protects itself. Its last section says: "This document is itself normative
about process, so changing it is a normative change: it takes a decision record." Read literally,
fixing a number in it costs as much as changing how disputes are resolved. The issue asked for
three things:

- a maintainer's decision on whether correcting a factual status line in GOVERNANCE.md is
  editorial, written into GOVERNANCE.md so that the question doesn't have to be asked again;
- the sentence rewritten so it no longer goes stale, either by listing the records or by stating
  no count;
- if it keeps a count, a check in `tests/consistency.test.mjs`.

### What this record does not do

It does not change the process: who decides, how disputes are resolved, what earns commit rights,
or what each class of change requires. The issue puts those out of scope, and so does this record.

## Decision 1 — a factual status line is editorial

The specification editor decided that correcting a factual status line in GOVERNANCE.md, such as
a count or a list of what exists, is editorial. GOVERNANCE.md now says so in *Changing this
document*. The *Editorial* row of the classes table lists it too, so the rule can be found where a
contributor looks first.

The boundary is between what the document *reports* and what it *requires*. A sentence that would
be true or false depending on the state of the repository is a report. Bringing it back in line is
editorial: a pull request with one maintainer approval. A change to who decides, how they decide,
what earns a say, or what a class of change costs is still normative.

The maintainer list is excluded explicitly, though it is a list of what exists. GOVERNANCE.md
already says a maintainer is "added by consensus of the existing maintainers, announced in a
decision record". Treating the list as a status line would let an editorial change add a
maintainer without that record.

The rule keeps the document's own tie-breaker: if it is unclear which a change is, it is
normative.

**Why not leave every change normative.** The cost falls on the wrong change. A decision record
exists to make reasoning legible when the process moves. A corrected count has no reasoning to
preserve. Requiring a record for one gives the choice between a record nobody needs and a stale
sentence nobody fixes, and #16 shows which of the two happens. A stale status line in the
governance document of a project that wants to be a standard is a small, real credibility cost.

**Why not make the whole document editorial below some threshold.** A threshold such as "changes
that don't alter meaning" is the judgement the normative default exists to avoid. "A count or a
list of what exists" can be checked against the repository by anyone.

## Decision 2 — the sentence states no count

The sentence now says that `decisions/` is the list of records. Each one is numbered in the order
it was written and states its status at the top, so GOVERNANCE.md does not count them. This takes
the issue's second option. Listing the records would go stale with each new one, and the
directory already is that list.

The sentence after it said "at least two are already owed", and named #1 and #2. Both are still
open, so it was true, but it was a count too. It now says "Some are already owed, among them" the
same two. When they are resolved, correcting it is editorial under Decision 1.

`tests/consistency.test.mjs` gains a check that GOVERNANCE.md states no count of decision records,
and that every record it links exists. The issue asked for a check only if a count stayed. This
one keeps a count from coming back, which is cheaper than finding it stale again.

## Migration

None. Nothing a conforming implementation does changes, and no process step changes for a change
that was already normative.

## Costs and risks

- **The boundary needs judgement at the edges.** "There is one maintainer", at the top of the
  document, is a factual status line. It can only become false when a maintainer is added, which
  takes a decision record anyway, so the exclusion of the maintainer list covers it.
- **This record changes GOVERNANCE.md, which takes a decision record.** That is the rule this
  record relaxes, and it applies to this change, because it changes what a class of change costs.

## Follow-ups, explicitly out of scope

- Any other change to the process (#16, *Out of scope*).

## Results

GOVERNANCE.md: the *Editorial* row of the classes table lists factual status-line corrections and
links *Changing this document*. *Changing this document* gains a paragraph stating the rule and its
limits. The "exactly one record" sentence is replaced by one that points at `decisions/` and
states no count. `tests/consistency.test.mjs` checks that it stays that way.
