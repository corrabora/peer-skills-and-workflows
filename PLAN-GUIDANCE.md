# Plan guidance

Plans guide iterative delivery in `docs/plans/<NNN>-<slug>/`. Establish the
objective and acceptance contract, specify the next useful increment, then let
code, tests and planning documents evolve together. A plan is warranted when
work needs sequencing; ordinary small changes use the normal delivery process.

This guide applies to development of this repository, not to repositories that
install its skills. The [selected quality profiles](.quality/config.json) and
applicable [local skill rubrics](docs/qualities/README.md) govern throughout.
This document owns planning practice, not another quality catalog. Changing
when implementation details are decided does not relax the delivered result's
obligations.

The [supervised workflow](workflow/PROCESS.md), when used, continues to own
roles, execution releases, review waves, operator gates and landing. Planning
readiness and peer agreement supply no execution or publication authority.

## Plan the outcome; develop the implementation

Identify the objective, intended behavior, governing constraints and acceptance
outcomes. The plan guides implementation and changes as the work teaches us
more; it is not the system specification. Record externally meaningful choices:
inputs and outputs, failure behavior, bounds, compatibility, ownership and
concurrency guarantees where relevant. Name an exact representation or algorithm
when its identity determines interoperability, security or another promised
property. A persisted configuration schema needs an exact contract; a private
helper does not need an advance signature merely because it will exist.

Leave reversible implementation choices to the work that can test them. Private
structures, helper decomposition, file lists, internal algorithms and exact test
names need not be predicted. Public interfaces can evolve within the agreed
contract; specify a signature upfront when callers or another increment depend
on that exact surface. Once a choice is made, record important rationale at its
maintained owner without transcribing the code.

Readiness means the implementer knows the outcome, constraints and how to
recognize success. It does not mean all design judgment has already happened.
Resolve missing intent or authority that prevents a coherent increment from
starting. Learn how to implement it through code and tests, using focused
experiments within the work when useful. A separate feasibility proof is not a
default readiness gate. Record what was learned and why it changes the plan;
revise the approach, sequence or scope accordingly. Required correctness proof
belongs before landing the implementation, not before beginning it.

## A phase is one reviewed commit

A phase is one coherent, independently working increment. Code, tests,
maintained contracts, phase documentation and delivery facts land together in
one commit after review of the exact candidate against the selected profiles
and applicable local rubrics. This guide does not prescribe the review
mechanism; the supervised workflow's review and operator gates apply when that
workflow is used.

Inactive, tested groundwork may be an increment when it has a clear purpose
and verifiable contract. A later phase cannot supply correctness or finish a
cutover that this phase already claims to deliver. Review corrections stay in
the increment, with evidence current for the actual candidate.

A phase may split or combine with future work as implementation exposes better
boundaries; update the overview and dependencies in the same commit. Do not
rewrite delivered history or treat an unlanded completion note as an
accomplished phase.

## Current authority and existing surfaces

Plans describe proposed changes; maintained contracts own current behavior.
The [workflow references](README.md#workflow-references), each skill's
instructions, the tools, [installation contract](docs/installation.md) and
[writing guidance](docs/writing-guidance.md) retain their respective scopes.
Update the owning contract in the same commit that changes its behavior.

Validate references to existing types, modules, paths and recipes against current
source. Reuse existing vocabulary and owners where they fit. A similar new type
needs a semantic boundary, invariant or misuse-prevention reason. Identify the
owning skill, workflow reference or tool; discover precise internal placement
during implementation. Do not add dependency edges or relocate concerns merely
to simplify an implementation.

Correct drift in affected behavior, callers, contracts and documentation. Track
unrelated existing defects separately. Opening a file does not make all its debt
part of the increment; excluding work cannot waive correctness needed by the
increment's own claims.

Applicable inherited obligations cannot be weakened. When amending a local
rule or accepted decision, identify the affected rule, proposed amendment,
rationale, consequences and how inherited obligations remain satisfied. Obtain
the rule or decision owner's explicit approval. Record the amendment at its
maintained owner, preserving prior rationale; rubric revisions also follow their
[maintenance contract](docs/qualities/README.md#proportionality-and-maintenance).
Use [record-decision](skills/record-decision/SKILL.md) when durable decision
recording is required or warranted, under the existing
[record adoption guidance](docs/guidance/record-format-adoption.md).

Reversible implementation mechanics within the agreed contract can evolve
without a new approval ceremony. Changes to agreed intent, scope, observable
behavior or accepted design and architectural constraints are explicit operator
decisions, not incidental edits to make a failing implementation look correct.
Under the supervised workflow, present those changes through its existing
operator procedure before implementation. Keep original acceptance intent
visible when assessing an amendment.

## Plan directory shape

- Each plan has a directory at `docs/plans/<NNN>-<slug>/`.
- `00-<slug>.md` contains that plan's overview.
- `01-<slug>.md`, `02-<slug>.md`, and so on describe successive increments when
  separate documents are useful.
  Short plans may keep phase sections in the overview, as existing plans do.

The overview plus the first increment is enough to begin. Specify another nearby
increment only when its contract is understood and doing so helps sequencing.
Future work can remain short outcome descriptions in the overview. Do not create
empty phase files or require every phase to become ready together. There is no
fixed phase count until delivery establishes one. Preserve existing layouts and
numbering rather than migrating historical plans to satisfy this shape.

## What belongs in the overview

Explain the need, intended outcome, scope, exclusions, governing constraints,
major ownership boundaries and whole-plan acceptance outcomes. Name dependencies
and a provisional sequence of useful increments. Distinguish delivered behavior,
current work and future outcomes. Explain the rationale directly; neither
another plan nor a review transcript should carry the argument for this plan.

The overview does not duplicate phase mechanics or an exhaustive test matrix.
Update it when learning changes intent, scope, acceptance, sequencing or a major
boundary. Keep it consistent with phases in every landing commit. Link canonical
contracts rather than copying their contents. Include a proposed conventional
subject when preparing a planning commit; the actual subject describes what
lands under [commit guidance](docs/guidance/conventional-commits.md).

## What belongs in each phase

Write enough to begin the next increment confidently:

1. Identity, readiness and delivery status; dependencies and the outcome enabled.
2. The objective and observable behavior this increment will prove.
3. Its contract: relevant inputs, outputs, failures, limits and invariants.
4. Acceptance scenarios and initial verification intent.
5. Material uncertainties, distinguishing what must be resolved to start or land.
6. Exit criteria and a proposed landing subject.

Use only sections that carry useful information. The document can be short;
readiness is not determined by a template's length. Keep exact structures,
signatures, algorithms and examples when they settle a required contract or
explain an important design choice, without demanding them universally.

During implementation, update the document with what was learned and how it
changes the design or remaining work. Develop **Acceptance and verification
intent** into **Acceptance and verification criteria** as behavior settles, and
map each criterion to named tests, checks or executable scenarios. Record
consequential choices and affected public surfaces. Keep executable details in
code and tests unless the plan needs them to express the contract. Describe
behavior and rationale, not a diary of attempted edits. Define new vocabulary
once in its owning maintained document as part of the increment's exit criteria.

Tests express behavioral intent, purpose and responsibilities; they do not refer
back to plans. The phase's criteria-to-checks mapping lets reviewers assess
coverage and correlate checks with factual results in execution records. Run
counts, result summaries, candidate-tree identifiers, local logs, model-run
transcripts and AI conversations belong in retained review evidence, not in
plans or phases. Durable tests travel with the code; execution evidence serves
the review and remains accessible for the lifetime of results that rely on it.

## Contract details when they matter

Resolve consequential details for the increment introducing them:

- Specify externally consumed formats and behavior sufficiently for their
  consumers. Name encodings, ordering, normalization, time semantics or integrity
  coverage when a claim depends on them. Examples must obey the stated contract.
- A new field or option states valid placement, duplicate and unknown-input
  behavior, and failures where relevant. Account for its bytes, entries or
  resource costs under existing bounds. A new bounded surface needs a numeric
  bound and behavior at the boundary before it can claim delivery.
- Optional capabilities keep their costs with the use cases needing them, and
  separable capabilities remain separately selectable. State actual compatibility
  and upgrade consequences, including how cooperating participants establish
  compatibility when needed. Claim support only where it has been proven.
- Preserve existing identity, record, ownership, cancellation, ordering and
  concurrency contracts unless intentionally amended. Give new identifiers a
  semantic distinction rather than duplicating an existing meaning.
- State relevant trust, authority and information-disclosure boundaries. A
  timestamp, digest or integrity check does not establish an unstated guarantee.

Future outcomes do not need their exact representations, structures or recipes
specified now. Compatibility and migration requirements remain with their owners.

## Verification

Before implementation, state behavioral claims and representative acceptance
scenarios that distinguish success from plausible defects. Cover applicable
happy, failure, boundary, seam and concurrency classes. Identify the behavior's
owner and controllable effect boundaries. The selected profiles' verification
obligations govern the proof tier, real collaborators, meaningful independent
substitutes and preserved baseline; exact test names and commands can follow
the implementation.

Before review and landing, finalize the criteria-to-named-checks mapping.
[VT7](.quality/profiles/software-engineering/mechanics.verification-testability.md#vt7)
requires tracing claims to factual verification and gates in both directions.
Trace criteria to tests or scenarios, those checks to the behavior they verify,
and their execution to factual review evidence. Tests need no plan references,
and plans need no links to temporary captures. Reassess the actual diff and
dependencies, complete every applicable required proof and preserve the baseline.
Required proof cannot be deferred to a later phase; an unresolved required check
prevents landing rather than becoming an accepted pass.

### Select proof from the actual change

Record the expected verification reach early when it helps start. Before
handoff, finalize which checks and higher-cost proofs the actual change triggers
and why. Name durable checks and supported recipes in the phase; keep actual
results and retained-evidence rationale in review records. Later provisional
phases do not need exhaustive selection matrices.

Use [repository verification](README.md#verify) for offline checks,
[behavioral suites](tests/skills/README.md) and
[AW-SK-EV4](docs/qualities/skill-evidence.md#aw-sk-ev4) for materially changed
skill behavior, and [dependency security review](README.md#dependency-security)
for affected dependency work. Follow each owner's applicability and required
conditions. A platform,
engine or installation claim needs evidence at the boundary it promises;
simulated paths or static metadata do not establish native execution or agent
behavior.

An unchanged expensive proof need not be repeated merely because a phase
document changed. Establish that the changed scope leaves its premises intact,
reuse valid evidence and fill actual gaps. This does not waive mandatory fresh
checks, including the [per-commit gate](README.md#commit-gate).

### Landing and delivery facts

Follow the repository's current lint, complete verification, generated-source
and commit requirements in the [README](README.md#verify). Keep generated
writing references and the plugin payload synchronized with their maintained
sources when affected. Failures remain visible; required verification and the
commit gate cannot be bypassed. Keep a partially staged candidate coherent and
identify exactly what the evidence covers.

Present the actual candidate for review. Resolve defects in its contract or
implementation; unspecified reversible mechanics of future phases are not
current defects. Refresh affected evidence after corrections. Follow the
supervised workflow's candidate identity, release and landing rules when used.

Prepare the overview and phase documents to describe the state delivered by the
landing commit: update delivered capabilities, phases, plan status and next work
together. Do not use "awaiting landing" as a delivered state. A final phase marks
its plan complete in that same commit; no follow-up commit is needed to record
delivery. Preparing that text does not establish delivery before the commit
lands. Important decisions and rationale remain at their maintained owners.

### Whole-plan completion

Before claiming the plan complete, assess accumulated changes, acceptance
outcomes and cross-increment interactions. Reuse valid evidence and fill actual
gaps. This assessment is required, but need not be a separately predesigned final
phase or a blanket rerun of all suites. It cannot supply missing correctness
for an earlier increment's claim.

## Plan lifecycle

Track readiness per increment separately from delivery:

- **Scoped:** outcome and relationship known; more contract work needed to start.
- **Ready:** objective, binding constraints and acceptance scenarios suffice to
  start. Implementation design and verification details may still evolve.
- **In progress:** implementation, tests and phase document are evolving together.
- **Delivered:** reviewed implementation and synchronized documents have landed
  after required verification; the overview records completion and Git identifies
  the commit.

An overview can contain all four at once. Earlier plans' status wording remains
historical; it creates no whole-plan readiness gate and requires no retrospective
relabeling. Review applies to a concrete candidate, not a permanent guarantee
conferred by a document status. Readiness, execution authority and delivery are
distinct.

## Forward references and numbering

Within planning documents, deferred outcomes name their owning plan or
provisional increment where known, using plan number and name. When no plan owns
unrelated excluded work, explain why it is outside the objective; do not invent
a phase or approval request to explain its absence. A needed part of current
acceptance cannot become an exclusion. State the reasoning where needed, rather
than requiring another plan to explain it.

Numbers support navigation. Append plans and phases by default; split, combine
or reorder future increments as learning changes the sequence. Update maintained
links with targeted edits and check them. Do not renumber delivered history to
close a gap. Immutable records retain their original references. References
between planning documents identify the plan number and name, not a bare phase.

## Planning and implementation

A planning-only change changes documentation, not production behavior or
delivery status. During an authorized implementation increment, plan edits
belong beside code and tests in the same commit; updating the plan does not
require a separate planning commit. Under the supervised workflow, those edits
stay within the RP's execution release and operator-owned changes follow the
existing decision procedure.

Code comments, API documentation, skill instructions and other non-plan
documents describe behavior, design, purpose and rationale without particular
plan or phase provenance. Plans carry sequencing and phase delivery. Decisions
are self-contained and preserve actual authority; ephemeral review or
conversation data is not durable decision authority. Renumbering plans does not
justify a source-code diff or rewriting historical records. Correct affected
stale links without importing unrelated cleanup.

Review findings are transient run records and confer no authority. Maintained
Markdown, plans, guidance and code never cite a finding by number, including in
comments, paths and anchors. State the underlying issue, its solution, its
rationale or a description that stands on its own instead. When the authority
behind a change must survive across plans, or concerns the repository's design,
decisions, intent or architecture, record it with
[record-decision](skills/record-decision/SKILL.md). The
[`no-finding-refs-lint`](docs/guidance/house-lints.md#no-finding-refs-lint)
enforces the numbering rule.

## Review checklist

Judge the document at its declared scope and readiness. For an overview, check
objective, boundaries, acceptance outcomes and plausible sequencing. For the next
increment, check a coherent contract, observable acceptance and any uncertainty
that prevents starting responsibly. For landing, assess actual code, final
contract and complete applicable evidence together.

Do not require speculative private structures, every future signature or a fully
expanded phase tree. Challenge ambiguous observable behavior, hidden costs,
missing required proof, unapproved constraint changes and claims beyond evidence.
An alternative implementation meeting the contract is not a plan violation.

Apply [shared writing guidance](docs/writing-guidance.md) and the audience
writing skills under the repository's [writing guidance](README.md#writing-skills).
Use plain prose for rationale and lists or tables for parallel facts. Avoid
duplicated authority, rationale borrowed from review discussions, vague success
criteria, implied contract rules, speculative guarantees and untracked drift.
The plan should help the next decision, not predict every edit.
