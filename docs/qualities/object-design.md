# Object design in JavaScript

**Status: adopted.** The
[repository README](../../README.md#quality-for-this-repository) and
[local quality selection](README.md#object-design) select these requirements.
Adoption establishes the obligations; it does not establish that current code
complies with them.

These clauses apply
[Structural Design](../../.quality/profiles/software-engineering/mechanics.structural-design.md)
to JavaScript and TypeScript classes and objects participating in declared
collaborations. This includes class instances, object literals and functions
supplied as single-operation collaborators. A module namespace participates
when used as such a collaborator; exporting a function alone does not make its
module an OO design. Other code remains subject to the inherited profiles.

Each clause names its inherited parent, which continues to apply in full.
The SOLID correspondence is:

| OO principle | Inherited parent |
| --- | --- |
| Single responsibility | SD1 |
| Open/closed extension | SD2 |
| Liskov substitution | SD3 |
| Interface segregation | SD4 |
| Dependency inversion | SD5 |

SD6 makes composition and effects explicit; SD7 governs state ownership.
SD8 governs boundary and deviation evidence directly. An ADR cannot waive an
inherited obligation, and this document adds no ADR-per-class requirement.

The examples below are synthetic illustrations, not findings about current
code. Their scenarios suggest assessment; they create no additional mandatory
test roster. Classes, structural object contracts, factories and callbacks can
realize these designs without TypeScript, abstract base classes or a DI
framework.

## AW-OD1

**SD1; object responsibility.** A class or object owns one cohesive
responsibility and primary reason to change. Its members support that role and
its invariants or lifecycle. Shared state, a common protocol, or a mode
parameter alone establishes neither cohesion nor a violation. Stateless
objects can be cohesive. Assess unrelated mode-selected duties by the
responsibilities they introduce.

**Example.** A `Counter` with `increment()`, `reset()` and `value()` can own one
state lifecycle. Adding `sendInvoice()` introduces an unrelated invoicing
responsibility even if it reads the count. Vary invoicing policy and inspect
whether counter behavior must change.

Policy/effect mixing is assessed under AW-OD6; cite SD1 too when there is a
distinct second responsibility, retaining one issue for the same failure.

## AW-OD2

**SD2; object extension seams.** At an established expected extension seam,
clients consume a stable collaborator role. Adding a supported realization
changes its implementation and composition rather than adding concrete-type
branches throughout otherwise stable clients. An `instanceof`, constructor
name or kind-string comparison selecting a concrete collaborator is a signal
to examine in that scope. Branching on domain values remains legitimate.

**Example.** A report calls `formatter.format(data)` through its declared
formatter role. Adding another formatter can preserve `Report.render()`.
Editing `render()` for each new formatter's concrete class defeats that seam.
Supply another formatter and trace which client code must change.

Strategy objects, subclasses, factories, callbacks and registries are possible
mechanisms. Neither a registry shape nor a speculative extension framework is
required.

## AW-OD3

**SD3; behavioral substitution.** Subclasses, replacement objects and test
doubles honor the observable contract their callers rely on. State that
contract once at its owner through types, JSDoc or authoritative prose,
following
[SO8](../../.quality/profiles/software-engineering/mechanics.source-organization.md#so8).
Identify the dimensions relevant to the collaboration: accepted inputs, return
shape, value versus Promise, throws versus rejections, error conditions,
mutation, effects, state or lifetime, receiver binding, and cancellation where
promised. Matching member names alone is insufficient.

`extends` carries a behavioral specialization claim. Composition or shared
functions can provide reuse where no substitution relationship holds. Preserve
declared input domains and invalid-input behavior, including variant selection
when it belongs to that role's contract.

**Example.** A reader role promises that `read(path)` returns a promise of text
and rejects with a specified error code for a missing path. A `MemoryReader`
must preserve those outcomes. Returning `undefined` or throwing synchronously
for that case breaks the declared contract. Exercise the same present and
missing-path scenarios through each claimed substitute.

[VT2](../../.quality/profiles/software-engineering/mechanics.verification-testability.md#vt2)
and [VT6](../../.quality/profiles/software-engineering/mechanics.verification-testability.md#vt6)
retain ownership of substitute proof; the example adds no separate proof rule.

## AW-OD4

**SD4; consumer roles.** Each consumer depends on a minimal explicit role.
A provider may expose additional members without requiring a projection
object or destructuring. Realizations and test doubles must not need
unsupported dummy or throwing members merely to satisfy an unrelated broader
role.

**Example.** A report accepting a reader depends on `read()`. A full archive
object may satisfy that role while also offering `write()` and `list()`.
Requiring a read-only double to implement those unused operations couples the
report to the broader archive contract. Exercise the report with only the
declared reader capability.

## AW-OD5

**SD5; policy dependencies.** Invariant-bearing policy depends on stable
semantic roles rather than replaceable concrete providers. Replacing such a
provider preserves the policy's decision code. Construction, factories and
parameters can realize that relationship. Computing decisions from plain
values and applying effects afterwards also satisfies it without injection.

**Example.** An eligibility policy can receive a score-source collaborator or
an already obtained score. Selecting a file-backed score source inside every
decision couples policy to that provider. Replace the file-backed source with
an in-memory realization and inspect whether the eligibility rules change.

## AW-OD6

**SD6; composition and effects.** Implementation selection, defaults, effects
and lifetimes are explicit at the appropriate construction or composition
boundary, outside invariant-bearing decisions. When policy interleaves with a
replaceable effect, receive that effect through a collaborator. Hidden service
locators or environment-selected concrete providers inside policy obscure that
boundary. This requires neither wrappers for every built-in nor a particular
functional-core architecture.

Defaults may fulfill declared guarantees. Optional calls or no-op defaults
must not silently bypass a required guarantee. Optional capabilities may have
explicitly conditional contracts; their absence need not be limited to
observation or convenience. SD4 also applies when the collaborator's role
contract is at issue.

**Example.** A payment processor that guarantees validation awaits
`validator.validate(payment)` before charging. `await validator?.validate(payment)`
silently permits an unvalidated charge when the collaborator is absent. A real
default validator may satisfy the guarantee; a no-op cannot. Supply a
rejecting validator and verify that the charge effect is prevented.

## AW-OD7

**SD7; object state.** Mutable state has a declared owner and
invariant-preserving operations. Private fields, closures and module-private
bindings are mechanisms, not requirements. Exposed references and argument
mutation preserve the declared ownership and mutation contract, including
explicit transfer when intended. Accidental mutable alias leaks violate that
boundary; data-transfer or live-view APIs are assessed against their actual
contracts.

State crossing actual asynchronous, re-entrant or concurrent boundaries has
explicit ordering where required. This includes interleaving across `await`,
callbacks and cooperating processes; it does not impose blanket immutability.

**Example.** A queue of string IDs promises that `snapshot()` returns an
independent array. Returning a copy preserves that boundary; returning its
internal array lets callers alter queue state outside queue operations. An
explicit `takeItems()` ownership-transfer contract is a different operation.
Mutate a snapshot and overlap queue operations, then inspect the promised
invariants and ordering.

## Adjacent obligations and mechanical detection

[Code placement](code-placement.md) owns module and file organization. The
inherited profiles retain naming, general interface documentation and proof
obligations. Package graphs and layer topology are outside this document's
object-collaboration scope.

No dedicated OO lint is selected by this guidance. A passing mechanical check
establishes only the properties it checks; semantic assessment establishes the
remaining applicable obligations.
