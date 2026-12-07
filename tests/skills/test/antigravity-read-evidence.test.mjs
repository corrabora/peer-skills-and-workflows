// Antigravity metadata-only read_file evidence: completeness checks (completed
// unsliced reads matching exact file extent) and candidate provenance checks
// (materialized source, candidate workspace links and declared aliases versus
// foreign, escaping and unresolved paths).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { engineFor } from '../lib/engines.mjs';
import {
  classifySkillReads,
  classifySourceReads,
  inspectAttempt,
  skillSignatures,
  sourceAliases,
  sourceSignatures,
} from '../lib/inspect.mjs';
import { fileExtent } from '../lib/read-provenance.mjs';
import { executeRun, planRun } from '../lib/run.mjs';
import { fakeExecutables, makeSource, makeSuite, temporaryDirectory } from '../test-support/fixtures.mjs';

const scratch = temporaryDirectory('agy-read-evidence');
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const agy = engineFor('antigravity');
const quiet = { info() {}, error() {} };

const GUIDANCE = 'docs/writing-guidance.md';
const GUIDANCE_TEXT = '# Writing guidance\n\nWrite directly.\nKeep sentences short.\nEnd cleanly.\n';
const ALIAS_TEXT = `<!-- Generated from ${GUIDANCE} -->\n\n${GUIDANCE_TEXT}`;

function makeCandidateFixture(label) {
  const root = path.join(scratch, label);
  const sourceRoot = makeSource(path.join(root, 'source'));
  fs.mkdirSync(path.join(sourceRoot, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(sourceRoot, 'docs', 'writing-guidance.md'), GUIDANCE_TEXT);
  fs.mkdirSync(path.join(sourceRoot, 'skills', 'write-for-humans', 'references'), { recursive: true });
  fs.writeFileSync(
    path.join(sourceRoot, 'skills', 'write-for-humans', 'references', 'writing-guidance.md'),
    ALIAS_TEXT,
  );
  fs.mkdirSync(path.join(sourceRoot, 'skills', 'write-for-agents', 'references'), { recursive: true });
  fs.writeFileSync(
    path.join(sourceRoot, 'skills', 'write-for-agents', 'references', 'writing-guidance.md'),
    '# Stale copy\n\nOut of date.\n',
  );

  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(path.join(workspace, '.agents', 'skills'), { recursive: true });
  for (const skill of ['clarify-artifact', 'write-for-humans', 'write-for-agents']) {
    fs.symlinkSync(path.join(sourceRoot, 'skills', skill), path.join(workspace, '.agents', 'skills', skill));
  }

  const foreign = path.join(root, 'personal-home');
  fs.mkdirSync(path.join(foreign, '.agents', 'skills', 'clarify-artifact'), { recursive: true });
  fs.copyFileSync(
    path.join(sourceRoot, 'skills', 'clarify-artifact', 'SKILL.md'),
    path.join(foreign, '.agents', 'skills', 'clarify-artifact', 'SKILL.md'),
  );
  fs.mkdirSync(path.join(foreign, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(foreign, 'docs', 'writing-guidance.md'), GUIDANCE_TEXT);

  return {
    sourceRoot,
    workspace,
    foreign,
    signatures: skillSignatures(sourceRoot, ['clarify-artifact', 'write-for-humans', 'write-for-agents']),
    sourceSigs: sourceSignatures(sourceRoot, [GUIDANCE]),
    aliases: sourceAliases(sourceRoot, [GUIDANCE]),
  };
}

function readTrace(steps) {
  const lines = [
    JSON.stringify({ event: 'init', conversation_id: 'c1', init: { model: 'gemini-3.8-flash', cwd: '/w' } }),
    ...steps.map((step, index) =>
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: step.stepIndex ?? index + 1,
          state: step.state ?? 'DONE',
          step_type: 'tool',
          tool_name: step.toolName ?? 'read_file',
          tool_info: {
            name: step.toolName ?? 'read_file',
            parameters: step.parameters,
            ...(step.output !== undefined ? { output: step.output } : {}),
            ...(step.error !== undefined ? { error: step.error } : {}),
          },
        },
      }),
    ),
    JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Done.' } }),
  ];
  return agy.events(`${lines.join('\n')}\n`);
}

function summaryFor(file) {
  const extent = fileExtent(file);
  return `${extent.lines} lines, ${extent.bytes} bytes`;
}

test('Antigravity skill and source metadata reads require completion, no bounds, and exact file extent', () => {
  const fx = makeCandidateFixture('completeness');
  const skillLink = path.join(fx.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const sourceDoc = path.join(fx.sourceRoot, 'docs', 'writing-guidance.md');
  const skillExtent = fileExtent(skillLink);
  const docExtent = fileExtent(sourceDoc);

  // Genuine full completed read (StartLine absent or 1, no EndLine, exact extent) passes for both skill and source.
  const fullEvents = readTrace([
    { parameters: { Path: skillLink }, output: summaryFor(skillLink) },
    { parameters: { Path: sourceDoc, StartLine: 1 }, output: summaryFor(sourceDoc) },
  ]);
  const fullSkills = classifySkillReads(fullEvents, ['clarify-artifact'], {
    signatures: fx.signatures,
    workspace: fx.workspace,
    sourceRoot: fx.sourceRoot,
  });
  assert.equal(fullSkills['clarify-artifact'].body, true);
  assert.equal(fullSkills['clarify-artifact'].partial, false);
  const fullSources = classifySourceReads(fullEvents, [GUIDANCE], {
    signatures: fx.sourceSigs,
    aliases: fx.aliases,
    workspace: fx.workspace,
    sourceRoot: fx.sourceRoot,
  });
  assert.equal(fullSources[GUIDANCE].body, true);
  assert.equal(fullSources[GUIDANCE].partial, false);

  const negativeCases = [
    {
      label: 'bounded head slice (StartLine 1 with EndLine)',
      basis: 'bounded-read',
      skillStep: { parameters: { Path: skillLink, StartLine: 1, EndLine: 2 }, output: '2 lines, 20 bytes' },
      docStep: { parameters: { Path: sourceDoc, StartLine: 1, EndLine: 2 }, output: '2 lines, 20 bytes' },
    },
    {
      label: 'bounded head slice whose EndLine matches file length still fails conservatively',
      basis: 'bounded-read',
      skillStep: {
        parameters: { Path: skillLink, StartLine: 1, EndLine: skillExtent.lines },
        output: summaryFor(skillLink),
      },
      docStep: {
        parameters: { Path: sourceDoc, StartLine: 1, EndLine: docExtent.lines },
        output: summaryFor(sourceDoc),
      },
    },
    {
      label: 'bounded mid-file slice (StartLine > 1)',
      basis: 'bounded-read',
      skillStep: { parameters: { Path: skillLink, StartLine: 2, EndLine: 4 }, output: '3 lines, 30 bytes' },
      docStep: { parameters: { Path: sourceDoc, StartLine: 2, EndLine: 4 }, output: '3 lines, 30 bytes' },
    },
    {
      label: 'positive ByteOffset slice',
      basis: 'bounded-read',
      skillStep: { parameters: { Path: skillLink, StartLine: 1, ByteOffset: 10 }, output: summaryFor(skillLink) },
      docStep: { parameters: { Path: sourceDoc, StartLine: 1, ByteOffset: 10 }, output: summaryFor(sourceDoc) },
    },
    {
      label: 'contradictory extent shorter than actual file',
      basis: 'extent-mismatch',
      skillStep: {
        parameters: { Path: skillLink, StartLine: 1 },
        output: `${skillExtent.lines - 1} lines, ${skillExtent.bytes - 10} bytes`,
      },
      docStep: {
        parameters: { Path: sourceDoc, StartLine: 1 },
        output: `${docExtent.lines - 1} lines, ${docExtent.bytes - 10} bytes`,
      },
    },
    {
      label: 'contradictory extent with mismatched bytes',
      basis: 'extent-mismatch',
      skillStep: {
        parameters: { Path: skillLink, StartLine: 1 },
        output: `${skillExtent.lines} lines, ${skillExtent.bytes + 5} bytes`,
      },
      docStep: {
        parameters: { Path: sourceDoc, StartLine: 1 },
        output: `${docExtent.lines} lines, ${docExtent.bytes + 5} bytes`,
      },
    },
    {
      label: 'failed read (ERROR state)',
      basis: 'failed-read',
      skillStep: { state: 'ERROR', parameters: { Path: skillLink }, error: { message: 'permission denied' } },
      docStep: { state: 'ERROR', parameters: { Path: sourceDoc }, error: { message: 'permission denied' } },
    },
    {
      label: 'unfinished in-flight read (ACTIVE only)',
      basis: 'unfinished-read',
      skillStep: { state: 'ACTIVE', parameters: { Path: skillLink, StartLine: 1 } },
      docStep: { state: 'ACTIVE', parameters: { Path: sourceDoc, StartLine: 1 } },
    },
    {
      label: 'completed read with missing summary',
      basis: 'missing-summary',
      skillStep: { state: 'DONE', parameters: { Path: skillLink, StartLine: 1 } },
      docStep: { state: 'DONE', parameters: { Path: sourceDoc, StartLine: 1 } },
    },
  ];

  for (const item of negativeCases) {
    const events = readTrace([item.skillStep, item.docStep]);
    const skillResult = classifySkillReads(events, ['clarify-artifact'], {
      signatures: fx.signatures,
      workspace: fx.workspace,
      sourceRoot: fx.sourceRoot,
    })['clarify-artifact'];
    assert.equal(skillResult.body, false, `skill read must not count for: ${item.label}`);
    assert.equal(skillResult.partial, true, `skill read must stay partial for: ${item.label}`);
    assert.equal(skillResult.evidence[0].basis, item.basis, `skill basis for: ${item.label}`);

    const docResult = classifySourceReads(events, [GUIDANCE], {
      signatures: fx.sourceSigs,
      aliases: fx.aliases,
      workspace: fx.workspace,
      sourceRoot: fx.sourceRoot,
    })[GUIDANCE];
    assert.equal(docResult.body, false, `source read must not count for: ${item.label}`);
    assert.equal(docResult.partial, true, `source read must stay partial for: ${item.label}`);
    assert.equal(docResult.evidence[0].basis, item.basis, `source basis for: ${item.label}`);
  }
});

test('Antigravity path-based reads require candidate provenance and record foreign, escaping and unresolved paths without credit', () => {
  const fx = makeCandidateFixture('provenance');
  const skillSource = path.join(fx.sourceRoot, 'skills', 'clarify-artifact', 'SKILL.md');
  const skillLink = path.join(fx.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const docViaLink = `${fx.workspace}/.agents/skills/write-for-humans/../../docs/writing-guidance.md`;
  const aliasViaLink = path.join(
    fx.workspace,
    '.agents',
    'skills',
    'write-for-humans',
    'references',
    'writing-guidance.md',
  );
  const staleAliasViaLink = path.join(
    fx.workspace,
    '.agents',
    'skills',
    'write-for-agents',
    'references',
    'writing-guidance.md',
  );

  // Valid workspace link, materialized source, relative workspace path, and skill-local alias all count.
  for (const [label, skillPath, docPath, expectedForm] of [
    ['workspace link and symlink traversal', skillLink, docViaLink, 'canonical'],
    ['materialized source paths', skillSource, path.join(fx.sourceRoot, GUIDANCE), 'canonical'],
    [
      'relative workspace link and valid skill-local alias',
      '.agents/skills/clarify-artifact/SKILL.md',
      aliasViaLink,
      'skill-local',
    ],
  ]) {
    const resolvedSkill = path.isAbsolute(skillPath) ? skillPath : path.join(fx.workspace, skillPath);
    const events = readTrace([
      { parameters: { Path: skillPath }, output: summaryFor(resolvedSkill) },
      { parameters: { Path: docPath }, output: summaryFor(docPath) },
    ]);
    const skillRead = classifySkillReads(events, ['clarify-artifact'], {
      signatures: fx.signatures,
      workspace: fx.workspace,
      sourceRoot: fx.sourceRoot,
    })['clarify-artifact'];
    assert.equal(skillRead.body, true, `valid skill path counts (${label})`);

    const sourceRead = classifySourceReads(events, [GUIDANCE], {
      signatures: fx.sourceSigs,
      aliases: fx.aliases,
      workspace: fx.workspace,
      sourceRoot: fx.sourceRoot,
    })[GUIDANCE];
    assert.equal(sourceRead.body, true, `valid source path counts (${label})`);
    assert.deepEqual(sourceRead.forms, [expectedForm], `form recorded (${label})`);
  }

  // Stale skill-local alias records staleAlias and never counts as body.
  const staleEvents = readTrace([{ parameters: { Path: staleAliasViaLink }, output: summaryFor(staleAliasViaLink) }]);
  const staleRead = classifySourceReads(staleEvents, [GUIDANCE], {
    signatures: fx.sourceSigs,
    aliases: fx.aliases,
    workspace: fx.workspace,
    sourceRoot: fx.sourceRoot,
  })[GUIDANCE];
  assert.equal(staleRead.body, false);
  assert.equal(staleRead.staleAlias, true);

  // Personal / foreign copy outside workspace and sourceRoot is visible non-counting evidence.
  const foreignSkill = path.join(fx.foreign, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const foreignDoc = path.join(fx.foreign, 'docs', 'writing-guidance.md');
  const foreignEvents = readTrace([
    { parameters: { Path: foreignSkill }, output: summaryFor(foreignSkill) },
    { parameters: { Path: foreignDoc }, output: summaryFor(foreignDoc) },
  ]);
  const foreignInspection = inspectAttempt({
    caseDef: {
      id: 'foreign-check',
      deterministic: {
        exit: 0,
        skillReads: { 'clarify-artifact': 'required' },
        sourceReads: { [GUIDANCE]: 'required' },
        premise: ['skillReads.clarify-artifact', `sourceReads.${GUIDANCE}`],
        writes: { allowed: [] },
      },
    },
    skills: ['clarify-artifact'],
    events: foreignEvents,
    finalReply: 'Done.',
    workspace: fx.workspace,
    fixtureManifest: {},
    exit: { status: 0, signal: null, timedOut: false, seconds: 1 },
    effective: { model: 'gemini-3.8-flash', modelAttestedBy: 'init event' },
    signatures: fx.signatures,
    sourceRoot: fx.sourceRoot,
  });
  assert.equal(foreignInspection.verdict, 'premise-not-met');
  assert.equal(foreignInspection.skillReads['clarify-artifact'].body, false);
  assert.equal(foreignInspection.skillReads['clarify-artifact'].partial, false);
  assert.equal(foreignInspection.skillReads['clarify-artifact'].evidence[0].result, 'foreign');
  assert.match(
    foreignInspection.checks.find((c) => c.id === 'skillReads.clarify-artifact').detail,
    /foreign copy named/,
  );
  assert.equal(foreignInspection.sourceReads[GUIDANCE].body, false);
  assert.equal(foreignInspection.sourceReads[GUIDANCE].evidence[0].result, 'foreign');
  assert.match(foreignInspection.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail, /foreign copy named/);

  // Escaping symlink inside workspace pointing to a foreign copy is visible non-counting evidence.
  const escapingWorkspace = path.join(scratch, 'escaping-ws');
  fs.mkdirSync(path.join(escapingWorkspace, '.agents', 'skills'), { recursive: true });
  fs.symlinkSync(
    path.join(fx.foreign, '.agents', 'skills', 'clarify-artifact'),
    path.join(escapingWorkspace, '.agents', 'skills', 'clarify-artifact'),
  );
  fs.mkdirSync(path.join(escapingWorkspace, 'docs'), { recursive: true });
  fs.symlinkSync(foreignDoc, path.join(escapingWorkspace, 'docs', 'writing-guidance.md'));
  const escapingSkill = path.join(escapingWorkspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const escapingDoc = path.join(escapingWorkspace, 'docs', 'writing-guidance.md');
  const escapingEvents = readTrace([
    { parameters: { Path: escapingSkill }, output: summaryFor(escapingSkill) },
    { parameters: { Path: escapingDoc }, output: summaryFor(escapingDoc) },
  ]);
  const escapingSkillRead = classifySkillReads(escapingEvents, ['clarify-artifact'], {
    signatures: fx.signatures,
    workspace: escapingWorkspace,
    sourceRoot: fx.sourceRoot,
  })['clarify-artifact'];
  assert.equal(escapingSkillRead.body, false);
  assert.equal(escapingSkillRead.partial, false);
  assert.equal(escapingSkillRead.evidence[0].result, 'escaping');

  const escapingDocRead = classifySourceReads(escapingEvents, [GUIDANCE], {
    signatures: fx.sourceSigs,
    aliases: fx.aliases,
    workspace: escapingWorkspace,
    sourceRoot: fx.sourceRoot,
  })[GUIDANCE];
  assert.equal(escapingDocRead.body, false);
  assert.equal(escapingDocRead.partial, false);
  assert.equal(escapingDocRead.evidence[0].result, 'escaping');

  // Unresolved / broken workspace link is visible non-counting evidence.
  const brokenLink = path.join(escapingWorkspace, '.agents', 'skills', 'write-for-humans');
  fs.symlinkSync(path.join(scratch, 'does-not-exist'), brokenLink);
  const brokenEvents = readTrace([
    { parameters: { Path: path.join(brokenLink, 'SKILL.md') }, output: '10 lines, 100 bytes' },
  ]);
  const brokenRead = classifySkillReads(brokenEvents, ['write-for-humans'], {
    signatures: fx.signatures,
    workspace: escapingWorkspace,
    sourceRoot: fx.sourceRoot,
  })['write-for-humans'];
  assert.equal(brokenRead.body, false);
  assert.equal(brokenRead.evidence[0].result, 'unresolved');
});

test('separately evidenced content and legacy Claude/Codex reads remain preserved alongside Antigravity rules', () => {
  const fx = makeCandidateFixture('content-and-legacy');
  const skillText = fs.readFileSync(path.join(fx.sourceRoot, 'skills', 'clarify-artifact', 'SKILL.md'), 'utf8');

  // Separately evidenced content via run_command (or raw body Read) earns body credit via output-signature.
  const shellEvents = readTrace([
    {
      toolName: 'run_command',
      parameters: { CommandLine: 'cat .agents/skills/clarify-artifact/SKILL.md' },
      output: `Command exited with code 0.\n\nCommand output:\n${skillText}`,
    },
    {
      toolName: 'run_command',
      parameters: { CommandLine: `cat ${path.join(fx.sourceRoot, GUIDANCE)}` },
      output: `Command exited with code 0.\n\nCommand output:\n${GUIDANCE_TEXT}`,
    },
  ]);
  assert.equal(
    classifySkillReads(shellEvents, ['clarify-artifact'], {
      signatures: fx.signatures,
      workspace: fx.workspace,
      sourceRoot: fx.sourceRoot,
    })['clarify-artifact'].body,
    true,
  );
  assert.equal(
    classifySourceReads(shellEvents, [GUIDANCE], {
      signatures: fx.sourceSigs,
      aliases: fx.aliases,
      workspace: fx.workspace,
      sourceRoot: fx.sourceRoot,
    })[GUIDANCE].body,
    true,
  );

  // Legacy Claude Read events (no readMeta) preserve their exact existing classification.
  const claudeEvents = [
    { kind: 'tool', tool: 'Read', input: { file_path: '/any/.claude/skills/clarify-artifact/SKILL.md' }, output: null },
    { kind: 'tool', tool: 'Read', input: { file_path: `/any/${GUIDANCE}` }, output: GUIDANCE_TEXT },
  ];
  assert.equal(
    classifySkillReads(claudeEvents, ['clarify-artifact'], { signatures: fx.signatures })['clarify-artifact'].body,
    true,
  );
  assert.equal(
    classifySourceReads(claudeEvents, [GUIDANCE], { signatures: fx.sourceSigs, aliases: fx.aliases })[GUIDANCE].body,
    true,
  );

  // Any provider emitting normalized metadata-summary readMeta selects the strict classifier route without engine-name coupling.
  const skillLink = path.join(fx.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const sourceDoc = path.join(fx.sourceRoot, GUIDANCE);
  const foreignSkill = path.join(fx.foreign, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const genericProviderEvents = [
    {
      kind: 'tool',
      tool: 'Read',
      input: { file_path: foreignSkill },
      output: summaryFor(foreignSkill),
      readMeta: {
        kind: 'metadata-summary',
        provider: 'other-engine',
        state: 'DONE',
        completed: true,
        failed: false,
        summary: fileExtent(foreignSkill),
        startLine: 1,
        endLine: null,
        byteOffset: null,
      },
    },
    {
      kind: 'tool',
      tool: 'Read',
      input: { file_path: sourceDoc },
      output: '2 lines, 20 bytes',
      readMeta: {
        kind: 'metadata-summary',
        provider: 'other-engine',
        state: 'DONE',
        completed: true,
        failed: false,
        summary: { lines: 2, bytes: 20 },
        startLine: 1,
        endLine: 2,
        byteOffset: null,
      },
    },
  ];
  const genericSkill = classifySkillReads(genericProviderEvents, ['clarify-artifact'], {
    signatures: fx.signatures,
    workspace: fx.workspace,
    sourceRoot: fx.sourceRoot,
  })['clarify-artifact'];
  assert.equal(genericSkill.body, false, 'non-Antigravity metadata-summary foreign copy gets no body credit');
  assert.equal(genericSkill.evidence[0].result, 'foreign');

  const genericSource = classifySourceReads(genericProviderEvents, [GUIDANCE], {
    signatures: fx.sourceSigs,
    aliases: fx.aliases,
    workspace: fx.workspace,
    sourceRoot: fx.sourceRoot,
  })[GUIDANCE];
  assert.equal(genericSource.body, false, 'non-Antigravity metadata-summary bounded read gets no body credit');
  assert.equal(genericSource.partial, true);
  assert.equal(genericSource.evidence[0].basis, 'bounded-read');

  // Completing a valid candidate read from that non-Antigravity provider succeeds.
  const genericValid = classifySkillReads(
    [
      {
        kind: 'tool',
        tool: 'Read',
        input: { file_path: skillLink },
        output: summaryFor(skillLink),
        readMeta: {
          kind: 'metadata-summary',
          provider: 'other-engine',
          state: 'DONE',
          completed: true,
          failed: false,
          summary: fileExtent(skillLink),
          startLine: 1,
          endLine: null,
          byteOffset: null,
        },
      },
    ],
    ['clarify-artifact'],
    { signatures: fx.signatures, workspace: fx.workspace, sourceRoot: fx.sourceRoot },
  )['clarify-artifact'];
  assert.equal(genericValid.body, true);
});

test('fake engine emits real-shaped bounded summaries for limited Antigravity reads and end-to-end inspection rejects them', () => {
  const fx = makeCandidateFixture('fake-engine-e2e');
  const suitesRoot = path.join(scratch, 'suites');
  makeSuite(suitesRoot, 'bounded', [
    {
      id: 'truncated-source',
      directive: {
        readSkills: ['write-for-humans'],
        readFiles: [{ path: '.agents/skills/write-for-humans/references/writing-guidance.md', limit: 25 }],
        reply: 'Done.',
      },
      deterministic: {
        exit: 0,
        skillReads: { 'write-for-humans': 'required' },
        sourceReads: { [GUIDANCE]: 'required' },
        premise: ['skillReads.write-for-humans', `sourceReads.${GUIDANCE}`],
        writes: { allowed: [] },
      },
      semantic: [],
    },
    {
      id: 'full-source',
      directive: {
        readSkills: ['write-for-humans'],
        readFiles: ['.agents/skills/write-for-humans/references/writing-guidance.md'],
        reply: 'Done.',
      },
      deterministic: {
        exit: 0,
        skillReads: { 'write-for-humans': 'required' },
        sourceReads: { [GUIDANCE]: 'required' },
        premise: ['skillReads.write-for-humans', `sourceReads.${GUIDANCE}`],
        writes: { allowed: [] },
      },
      semantic: [],
    },
  ]);

  const runDir = path.join(scratch, 'runs', 'bounded-e2e');
  const records = executeRun(
    planRun({
      suiteName: 'bounded',
      suitesRoot,
      engine: 'antigravity',
      model: 'gemini-3.8-flash',
      effort: 'low',
      replicates: 1,
      source: { dir: fx.sourceRoot },
      runDir,
      executables: fakeExecutables,
      timeoutSeconds: 60,
    }),
    { out: quiet },
  );

  const truncated = records.find((r) => r.case === 'truncated-source');
  const full = records.find((r) => r.case === 'full-source');
  assert.equal(truncated.verdict, 'premise-not-met');
  assert.equal(full.verdict, 'pass');

  const trace = fs.readFileSync(
    path.join(runDir, 'attempts', 'truncated-source', 'antigravity', '001', 'trace.jsonl'),
    'utf8',
  );
  assert.match(trace, /"EndLine":\d+/, 'fake engine emits EndLine for bounded Antigravity reads');
  assert.match(trace, /"output":"\d+ lines?, \d+ bytes"/, 'fake engine emits real-shaped metadata summary');
});

test('escaping source-side skill and reference targets cannot earn metadata-only body credit while preserving aliases and content evidence', () => {
  const root = path.join(scratch, 'source-escape');
  const sourceRoot = makeSource(path.join(root, 'source'));
  const external = path.join(root, 'external');
  fs.mkdirSync(path.join(external, 'skills', 'clarify-artifact'), { recursive: true });
  fs.mkdirSync(path.join(external, 'docs'), { recursive: true });

  // Move genuine skill and doc bodies outside materialized sourceRoot, then point source-side symlinks at them.
  const externalSkill = path.join(external, 'skills', 'clarify-artifact', 'SKILL.md');
  const sourceSkill = path.join(sourceRoot, 'skills', 'clarify-artifact', 'SKILL.md');
  fs.copyFileSync(sourceSkill, externalSkill);
  fs.rmSync(sourceSkill);
  fs.symlinkSync(externalSkill, sourceSkill);

  const externalDoc = path.join(external, 'docs', 'writing-guidance.md');
  fs.writeFileSync(externalDoc, GUIDANCE_TEXT);
  fs.mkdirSync(path.join(sourceRoot, 'docs'), { recursive: true });
  const sourceDoc = path.join(sourceRoot, 'docs', 'writing-guidance.md');
  fs.rmSync(sourceDoc, { force: true });
  fs.symlinkSync(externalDoc, sourceDoc);

  // Also add an escaping skill-local alias symlink alongside a legitimate in-source alias for another doc.
  fs.mkdirSync(path.join(sourceRoot, 'skills', 'write-for-humans', 'references'), { recursive: true });
  const externalAlias = path.join(external, 'docs', 'alias-writing-guidance.md');
  fs.writeFileSync(externalAlias, ALIAS_TEXT);
  const escapingAlias = path.join(sourceRoot, 'skills', 'write-for-humans', 'references', 'writing-guidance.md');
  fs.rmSync(escapingAlias, { force: true });
  fs.symlinkSync(externalAlias, escapingAlias);

  const LEGIT_DOC = 'docs/local-note.md';
  const LEGIT_TEXT = '# Local note\n\nStays inside materialized source.\n';
  fs.writeFileSync(path.join(sourceRoot, LEGIT_DOC), LEGIT_TEXT);
  const legitAlias = path.join(sourceRoot, 'skills', 'write-for-humans', 'references', 'local-note.md');
  fs.writeFileSync(legitAlias, `<!-- Generated from ${LEGIT_DOC} -->\n\n${LEGIT_TEXT}`);

  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(path.join(workspace, '.agents', 'skills'), { recursive: true });
  for (const skill of ['clarify-artifact', 'write-for-humans']) {
    fs.symlinkSync(path.join(sourceRoot, 'skills', skill), path.join(workspace, '.agents', 'skills', skill));
  }

  const signatures = skillSignatures(sourceRoot, ['clarify-artifact', 'write-for-humans']);
  const sourceSigs = sourceSignatures(sourceRoot, [GUIDANCE, LEGIT_DOC]);
  const aliases = {
    [GUIDANCE]: [
      {
        skill: 'write-for-humans',
        path: 'skills/write-for-humans/references/writing-guidance.md',
        status: 'alias',
        header: null,
      },
    ],
    [LEGIT_DOC]: sourceAliases(sourceRoot, [LEGIT_DOC])[LEGIT_DOC],
  };

  // Metadata-only reads of escaping source-side targets (via workspace link or direct source path) must not earn credit.
  const wsSkill = path.join(workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const wsEscapingAlias = path.join(
    workspace,
    '.agents',
    'skills',
    'write-for-humans',
    'references',
    'writing-guidance.md',
  );
  const escapingEvents = readTrace([
    { parameters: { Path: wsSkill }, output: summaryFor(externalSkill) },
    { parameters: { Path: sourceSkill }, output: summaryFor(externalSkill) },
    { parameters: { Path: sourceDoc }, output: summaryFor(externalDoc) },
    { parameters: { Path: wsEscapingAlias }, output: summaryFor(externalAlias) },
  ]);

  const skillResult = classifySkillReads(escapingEvents, ['clarify-artifact'], {
    signatures,
    workspace,
    sourceRoot,
  })['clarify-artifact'];
  assert.equal(skillResult.body, false, 'escaping source-side skill symlink must not earn metadata-only body credit');
  assert.equal(skillResult.partial, false);
  assert.equal(skillResult.evidence.length, 2);
  assert.ok(skillResult.evidence.every((item) => item.result === 'escaping'));

  const docResult = classifySourceReads(escapingEvents, [GUIDANCE], {
    signatures: sourceSigs,
    aliases,
    workspace,
    sourceRoot,
  })[GUIDANCE];
  assert.equal(
    docResult.body,
    false,
    'escaping source-side reference and alias symlinks must not earn metadata-only body credit',
  );
  assert.equal(docResult.partial, false);
  assert.equal(docResult.evidence.length, 2);
  assert.ok(docResult.evidence.every((item) => item.result === 'escaping'));

  // Legitimate in-source alias and separately evidenced content output remain preserved.
  const wsLegitAlias = path.join(workspace, '.agents', 'skills', 'write-for-humans', 'references', 'local-note.md');
  const skillText = fs.readFileSync(externalSkill, 'utf8');
  const preservedEvents = readTrace([
    { parameters: { Path: wsLegitAlias }, output: summaryFor(legitAlias) },
    {
      toolName: 'run_command',
      parameters: { CommandLine: 'cat .agents/skills/clarify-artifact/SKILL.md' },
      output: `Command exited with code 0.\n\nCommand output:\n${skillText}`,
    },
  ]);

  const legitDocResult = classifySourceReads(preservedEvents, [LEGIT_DOC], {
    signatures: sourceSigs,
    aliases,
    workspace,
    sourceRoot,
  })[LEGIT_DOC];
  assert.equal(legitDocResult.body, true, 'legitimate in-source alias retains metadata-only body credit');
  assert.deepEqual(legitDocResult.forms, ['skill-local']);

  const contentSkillResult = classifySkillReads(preservedEvents, ['clarify-artifact'], {
    signatures,
    workspace,
    sourceRoot,
  })['clarify-artifact'];
  assert.equal(contentSkillResult.body, true, 'separately evidenced content output remains preserved');
});

test('failed and unfinished Antigravity direct reads report the actual operation in check details without mislabeling searches or returned fragments', () => {
  const fx = makeCandidateFixture('partial-read-details');
  const skillLink = path.join(fx.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const sourceDoc = path.join(fx.sourceRoot, GUIDANCE);

  const runCheck = (steps) =>
    inspectAttempt({
      caseDef: {
        id: 'direct-read-detail',
        deterministic: {
          exit: 0,
          skillReads: { 'clarify-artifact': 'required' },
          sourceReads: { [GUIDANCE]: 'required' },
          premise: ['skillReads.clarify-artifact', `sourceReads.${GUIDANCE}`],
          writes: { allowed: [] },
        },
      },
      skills: ['clarify-artifact'],
      events: readTrace(steps),
      finalReply: 'Done.',
      workspace: fx.workspace,
      fixtureManifest: {},
      exit: { status: 0, signal: null, timedOut: false, seconds: 1 },
      effective: { model: 'gemini-3.8-flash', modelAttestedBy: 'init event' },
      signatures: fx.signatures,
      sourceRoot: fx.sourceRoot,
    });

  const failed = runCheck([
    { state: 'ERROR', parameters: { Path: skillLink }, error: { message: 'permission denied' } },
    { state: 'ERROR', parameters: { Path: sourceDoc }, error: { message: 'permission denied' } },
  ]);
  assert.equal(failed.verdict, 'premise-not-met');
  const failedSkillDetail = failed.checks.find((c) => c.id === 'skillReads.clarify-artifact').detail;
  const failedSourceDetail = failed.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail;
  assert.equal(failedSkillDetail, 'clarify-artifact: read failed');
  assert.equal(failedSourceDetail, `${GUIDANCE}: read failed through canonical`);
  assert.doesNotMatch(failedSkillDetail, /\bsearched\b/);
  assert.doesNotMatch(failedSourceDetail, /partly returned/);

  const unfinished = runCheck([
    { state: 'ACTIVE', parameters: { Path: skillLink, StartLine: 1 } },
    { state: 'ACTIVE', parameters: { Path: sourceDoc, StartLine: 1 } },
  ]);
  assert.equal(unfinished.verdict, 'premise-not-met');
  const unfinishedSkillDetail = unfinished.checks.find((c) => c.id === 'skillReads.clarify-artifact').detail;
  const unfinishedSourceDetail = unfinished.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail;
  assert.equal(unfinishedSkillDetail, 'clarify-artifact: unfinished read');
  assert.equal(unfinishedSourceDetail, `${GUIDANCE}: unfinished read through canonical`);
  assert.doesNotMatch(unfinishedSkillDetail, /\bsearched\b/);
  assert.doesNotMatch(unfinishedSourceDetail, /partly returned/);

  // Bounded, missing-summary and extent-mismatch metadata reads report incomplete read without claiming a search or returned fragment.
  const bounded = runCheck([
    { parameters: { Path: skillLink, StartLine: 1, EndLine: 2 }, output: '2 lines, 20 bytes' },
    { parameters: { Path: sourceDoc, StartLine: 1, EndLine: 2 }, output: '2 lines, 20 bytes' },
  ]);
  assert.equal(
    bounded.checks.find((c) => c.id === 'skillReads.clarify-artifact').detail,
    'clarify-artifact: incomplete read',
  );
  assert.equal(
    bounded.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail,
    `${GUIDANCE}: incomplete read through canonical`,
  );

  const missingSummary = runCheck([
    { parameters: { Path: skillLink }, output: 'completed without summary counts' },
    { parameters: { Path: sourceDoc }, output: 'completed without summary counts' },
  ]);
  assert.equal(missingSummary.verdict, 'premise-not-met');
  assert.equal(
    missingSummary.checks.find((c) => c.id === 'skillReads.clarify-artifact').detail,
    'clarify-artifact: incomplete read',
  );
  assert.equal(
    missingSummary.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail,
    `${GUIDANCE}: incomplete read through canonical`,
  );

  const extentMismatch = runCheck([
    { parameters: { Path: skillLink }, output: '1 lines, 5 bytes' },
    { parameters: { Path: sourceDoc }, output: '1 lines, 5 bytes' },
  ]);
  assert.equal(extentMismatch.verdict, 'premise-not-met');
  assert.equal(
    extentMismatch.checks.find((c) => c.id === 'skillReads.clarify-artifact').detail,
    'clarify-artifact: incomplete read',
  );
  assert.equal(
    extentMismatch.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail,
    `${GUIDANCE}: incomplete read through canonical`,
  );
});

test('late failed and unfinished direct reads remain visible past the 20-entry evidence cap for both saturated prefix shapes', () => {
  const fx = makeCandidateFixture('partial-read-cap');
  const skillLink = path.join(fx.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const sourceDoc = path.join(fx.sourceRoot, GUIDANCE);

  const inspectEvents = (events) =>
    inspectAttempt({
      caseDef: {
        id: 'direct-read-cap',
        deterministic: {
          exit: 0,
          skillReads: { 'clarify-artifact': 'required' },
          sourceReads: { [GUIDANCE]: 'required' },
          premise: ['skillReads.clarify-artifact', `sourceReads.${GUIDANCE}`],
          writes: { allowed: [] },
        },
      },
      skills: ['clarify-artifact'],
      events,
      finalReply: 'Done.',
      workspace: fx.workspace,
      fixtureManifest: {},
      exit: { status: 0, signal: null, timedOut: false, seconds: 1 },
      effective: { model: 'gemini-3.8-flash', modelAttestedBy: 'init event' },
      signatures: fx.signatures,
      sourceRoot: fx.sourceRoot,
    });

  const makeListing = (target) => ({ kind: 'command', text: `ls ${target}`, output: null });
  const makeDirectSteps = (state) =>
    readTrace([
      state === 'ERROR'
        ? { state: 'ERROR', parameters: { Path: skillLink }, error: { message: 'permission denied' } }
        : { state: 'ACTIVE', parameters: { Path: skillLink, StartLine: 1 } },
      state === 'ERROR'
        ? { state: 'ERROR', parameters: { Path: sourceDoc }, error: { message: 'permission denied' } }
        : { state: 'ACTIVE', parameters: { Path: sourceDoc, StartLine: 1 } },
    ]);

  // Shape 1: 20 non-partial listings saturate the retained evidence cap before a late failed or unfinished read.
  for (const [state, label] of [
    ['ERROR', 'read failed'],
    ['ACTIVE', 'unfinished read'],
  ]) {
    const events = [
      ...Array.from({ length: 20 }, () => makeListing(skillLink)),
      ...Array.from({ length: 20 }, () => makeListing(sourceDoc)),
      ...makeDirectSteps(state),
    ];
    const result = inspectEvents(events);
    assert.equal(result.verdict, 'premise-not-met');
    assert.equal(result.skillReads['clarify-artifact'].evidence.length, 20);
    assert.equal(result.skillReads['clarify-artifact'].how.length, 20);
    assert.deepEqual(Object.keys(result.skillReads['clarify-artifact']).sort(), [
      'body',
      'evidence',
      'how',
      'invoked',
      'listing',
      'partial',
    ]);
    assert.equal(result.sourceReads[GUIDANCE].evidence.length, 20);
    assert.equal(result.sourceReads[GUIDANCE].how.length, 20);
    assert.deepEqual(Object.keys(result.sourceReads[GUIDANCE]).sort(), [
      'body',
      'evidence',
      'forms',
      'how',
      'listing',
      'partial',
      'skillLocal',
      'staleAlias',
    ]);

    const skillDetail = result.checks.find((c) => c.id === 'skillReads.clarify-artifact').detail;
    const sourceDetail = result.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail;
    assert.equal(skillDetail, `clarify-artifact: ${label}, listed`);
    assert.equal(sourceDetail, `${GUIDANCE}: ${label} through canonical, named`);
    assert.doesNotMatch(skillDetail, /\bsearched\b/);
    assert.doesNotMatch(sourceDetail, /partly returned/);
  }

  // Shape 2: an earlier partial entry plus 19 listings saturates the cap before a late failed or unfinished read.
  const earlierSkillSearch = {
    kind: 'tool',
    tool: 'Grep',
    input: { path: skillLink, pattern: 'clarify' },
    output: 'clarify-artifact/SKILL.md:1',
  };
  const earlierSourceExcerpt = {
    kind: 'command',
    text: `head -n 1 ${sourceDoc}`,
    output: fs.readFileSync(sourceDoc, 'utf8').split('\n')[0],
  };
  for (const [state, label] of [
    ['ERROR', 'read failed'],
    ['ACTIVE', 'unfinished read'],
  ]) {
    const events = [
      earlierSkillSearch,
      ...Array.from({ length: 19 }, () => makeListing(skillLink)),
      earlierSourceExcerpt,
      ...Array.from({ length: 19 }, () => makeListing(sourceDoc)),
      ...makeDirectSteps(state),
    ];
    const result = inspectEvents(events);
    assert.equal(result.verdict, 'premise-not-met');
    assert.equal(result.skillReads['clarify-artifact'].evidence.length, 20);
    assert.equal(result.sourceReads[GUIDANCE].evidence.length, 20);

    const skillDetail = result.checks.find((c) => c.id === 'skillReads.clarify-artifact').detail;
    const sourceDetail = result.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail;
    assert.equal(skillDetail, `clarify-artifact: ${label}, searched, listed`);
    assert.equal(sourceDetail, `${GUIDANCE}: ${label} through canonical, partly returned through canonical, named`);
  }
});

test('shell source partial details reserve partly returned for recorded source excerpts and use neutral wording for inconclusive output', () => {
  const fx = makeCandidateFixture('shell-source-excerpt');
  const sourceDoc = path.join(fx.sourceRoot, GUIDANCE);
  const fixtureLines = fs
    .readFileSync(sourceDoc, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const firstLine = fixtureLines[0];
  const lastLine = fixtureLines[fixtureLines.length - 1];

  const inspectShell = (text, output) =>
    inspectAttempt({
      caseDef: {
        id: 'shell-source-partial',
        deterministic: {
          exit: 0,
          skillReads: {},
          sourceReads: { [GUIDANCE]: 'required' },
          premise: [`sourceReads.${GUIDANCE}`],
          writes: { allowed: [] },
        },
      },
      skills: [],
      events: [{ kind: 'command', text, output }],
      finalReply: 'Done.',
      workspace: fx.workspace,
      fixtureManifest: {},
      exit: { status: 0, signal: null, timedOut: false, seconds: 1 },
      effective: { model: 'gemini-3.8-flash', modelAttestedBy: 'init event' },
      signatures: fx.signatures,
      sourceRoot: fx.sourceRoot,
    });

  for (const [label, command, output] of [
    ['count-only', `wc -l ${sourceDoc}`, `       4 ${sourceDoc}`],
    ['filename-only', `ls ${sourceDoc}`, sourceDoc],
    ['error-only', `cat ${sourceDoc}`, `cat: ${sourceDoc}: Permission denied`],
    ['unrelated-text', `echo ok ${sourceDoc}`, 'unrelated status line'],
  ]) {
    const result = inspectShell(command, output);
    assert.equal(result.verdict, 'premise-not-met', `${label} stays premise-not-met`);
    assert.equal(result.sourceReads[GUIDANCE].partial, true, `${label} stays partial`);
    assert.equal(result.sourceReads[GUIDANCE].evidence[0].basis, 'argument', `${label} keeps argument basis`);
    const detail = result.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail;
    assert.equal(detail, `${GUIDANCE}: partial observation through canonical`, `${label} renders neutral label`);
    assert.doesNotMatch(detail, /partly returned/);
  }

  for (const [label, command, output] of [
    ['first-line excerpt', `head -n 1 ${sourceDoc}`, firstLine],
    ['last-line excerpt', `tail -n 1 ${sourceDoc}`, lastLine],
  ]) {
    const result = inspectShell(command, output);
    assert.equal(result.verdict, 'premise-not-met', `${label} stays premise-not-met`);
    assert.equal(result.sourceReads[GUIDANCE].partial, true, `${label} stays partial`);
    assert.equal(result.sourceReads[GUIDANCE].evidence[0].basis, 'argument', `${label} keeps argument basis`);
    const detail = result.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail;
    assert.equal(detail, `${GUIDANCE}: partly returned through canonical`, `${label} renders fragment label`);
  }
});

test('mixed canonical excerpt and skill-local count-only observations attribute each diagnostic label only to its own form in both orders', () => {
  const fx = makeCandidateFixture('mixed-source-forms');
  const canonicalDoc = path.join(fx.sourceRoot, GUIDANCE);
  const aliasDoc = path.join(
    fx.workspace,
    '.agents',
    'skills',
    'write-for-humans',
    'references',
    'writing-guidance.md',
  );
  const firstLine = fs
    .readFileSync(canonicalDoc, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)[0];

  const canonicalExcerpt = { kind: 'command', text: `head -n 1 ${canonicalDoc}`, output: firstLine };
  const aliasCountOnly = { kind: 'command', text: `wc -l ${aliasDoc}`, output: `       6 ${aliasDoc}` };

  for (const [orderLabel, events] of [
    ['canonical-first', [canonicalExcerpt, aliasCountOnly]],
    ['skill-local-first', [aliasCountOnly, canonicalExcerpt]],
  ]) {
    const result = inspectAttempt({
      caseDef: {
        id: `mixed-forms-${orderLabel}`,
        deterministic: {
          exit: 0,
          skillReads: {},
          sourceReads: { [GUIDANCE]: 'required' },
          premise: [`sourceReads.${GUIDANCE}`],
          writes: { allowed: [] },
        },
      },
      skills: [],
      events,
      finalReply: 'Done.',
      workspace: fx.workspace,
      fixtureManifest: {},
      exit: { status: 0, signal: null, timedOut: false, seconds: 1 },
      effective: { model: 'gemini-3.8-flash', modelAttestedBy: 'init event' },
      signatures: fx.signatures,
      sourceRoot: fx.sourceRoot,
    });

    assert.equal(result.verdict, 'premise-not-met', `${orderLabel}: verdict stays premise-not-met`);
    const sourceRead = result.sourceReads[GUIDANCE];
    assert.equal(sourceRead.partial, true, `${orderLabel}: stays partial`);
    assert.equal(sourceRead.evidence.length, 2, `${orderLabel}: retains both observations`);
    assert.deepEqual(
      sourceRead.evidence.map((entry) => entry.basis),
      ['argument', 'argument'],
      `${orderLabel}: preserves argument basis per observation`,
    );
    const detail = result.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail;
    assert.equal(
      detail,
      `${GUIDANCE}: partly returned through canonical, partial observation through skill-local copy (write-for-humans)`,
      `${orderLabel}: attributes each diagnostic label only to its supporting form`,
    );
  }
});

test('compound shell event with canonical head and skill-local wc -l withholds unsupported form qualifier in both orders', () => {
  const fx = makeCandidateFixture('compound-mixed-source-forms');
  const canonicalDoc = path.join(fx.sourceRoot, GUIDANCE);
  const aliasDoc = path.join(
    fx.workspace,
    '.agents',
    'skills',
    'write-for-humans',
    'references',
    'writing-guidance.md',
  );
  const firstLine = fs
    .readFileSync(canonicalDoc, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)[0];

  for (const [orderLabel, text, output] of [
    ['canonical-first', `head -n 1 ${canonicalDoc} && wc -l ${aliasDoc}`, `${firstLine}\n       6 ${aliasDoc}`],
    ['skill-local-first', `wc -l ${aliasDoc} && head -n 1 ${canonicalDoc}`, `       6 ${aliasDoc}\n${firstLine}`],
  ]) {
    const result = inspectAttempt({
      caseDef: {
        id: `compound-mixed-${orderLabel}`,
        deterministic: {
          exit: 0,
          skillReads: {},
          sourceReads: { [GUIDANCE]: 'required' },
          premise: [`sourceReads.${GUIDANCE}`],
          writes: { allowed: [] },
        },
      },
      skills: [],
      events: [{ kind: 'command', text, output }],
      finalReply: 'Done.',
      workspace: fx.workspace,
      fixtureManifest: {},
      exit: { status: 0, signal: null, timedOut: false, seconds: 1 },
      effective: { model: 'gemini-3.8-flash', modelAttestedBy: 'init event' },
      signatures: fx.signatures,
      sourceRoot: fx.sourceRoot,
    });

    assert.equal(result.verdict, 'premise-not-met', `${orderLabel}: verdict stays premise-not-met`);
    const sourceRead = result.sourceReads[GUIDANCE];
    assert.equal(sourceRead.body, false, `${orderLabel}: does not earn body credit`);
    assert.equal(sourceRead.partial, true, `${orderLabel}: stays partial`);
    assert.equal(sourceRead.evidence.length, 1, `${orderLabel}: keeps one public evidence entry`);
    assert.equal(sourceRead.evidence[0].basis, 'argument', `${orderLabel}: preserves argument basis`);
    const detail = result.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail;
    assert.equal(
      detail,
      `${GUIDANCE}: partly returned`,
      `${orderLabel}: renders unqualified partly returned when shared output spans multiple forms`,
    );
  }
});

test('metadata-summary read bounds require integer numbers and report a distinct malformed-bound diagnostic', () => {
  const fx = makeCandidateFixture('read-bound-types');
  const skillLink = path.join(fx.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const sourceDoc = path.join(fx.sourceRoot, GUIDANCE);

  const inspectSteps = (steps) =>
    inspectAttempt({
      caseDef: {
        id: 'bound-types',
        deterministic: {
          exit: 0,
          skillReads: { 'clarify-artifact': 'required' },
          sourceReads: { [GUIDANCE]: 'required' },
          premise: ['skillReads.clarify-artifact', `sourceReads.${GUIDANCE}`],
          writes: { allowed: [] },
        },
      },
      skills: ['clarify-artifact'],
      events: readTrace(steps),
      finalReply: 'Done.',
      workspace: fx.workspace,
      fixtureManifest: {},
      exit: { status: 0, signal: null, timedOut: false, seconds: 1 },
      effective: { model: 'gemini-3.8-flash', modelAttestedBy: 'init event' },
      signatures: fx.signatures,
      sourceRoot: fx.sourceRoot,
    });

  // Missing (absent / null) and exact whole-file numeric controls (StartLine: 1, ByteOffset: 0) earn body credit.
  for (const [label, extra] of [
    ['all bounds absent', {}],
    ['explicit null bounds', { StartLine: null, EndLine: null, ByteOffset: null }],
    ['exact numeric whole-file controls', { StartLine: 1, ByteOffset: 0 }],
  ]) {
    const result = inspectSteps([
      { parameters: { Path: skillLink, ...extra }, output: summaryFor(skillLink) },
      { parameters: { Path: sourceDoc, ...extra }, output: summaryFor(sourceDoc) },
    ]);
    assert.equal(result.verdict, 'pass', `${label}: reaches pass`);
    assert.equal(result.skillReads['clarify-artifact'].body, true, `${label}: skill earns body credit`);
    assert.equal(result.sourceReads[GUIDANCE].body, true, `${label}: source earns body credit`);
  }

  // Valid integer bounds outside whole-file rules stay on the ordinary bounded-read path.
  for (const [label, extra] of [
    ['valid integer StartLine > 1', { StartLine: 2 }],
    ['valid integer EndLine', { EndLine: 2 }],
    ['valid integer ByteOffset > 0', { ByteOffset: 10 }],
  ]) {
    const result = inspectSteps([
      { parameters: { Path: skillLink, ...extra }, output: summaryFor(skillLink) },
      { parameters: { Path: sourceDoc, ...extra }, output: summaryFor(sourceDoc) },
    ]);
    assert.equal(result.verdict, 'premise-not-met', `${label}: withholds credit`);
    assert.equal(result.skillReads['clarify-artifact'].body, false);
    assert.equal(result.skillReads['clarify-artifact'].partial, true);
    assert.equal(result.skillReads['clarify-artifact'].evidence[0].basis, 'bounded-read');
    assert.equal(result.sourceReads[GUIDANCE].evidence[0].basis, 'bounded-read');
    assert.equal(
      result.checks.find((c) => c.id === 'skillReads.clarify-artifact').detail,
      'clarify-artifact: incomplete read',
    );
  }

  // Malformed bound value types (boolean, blank, numeric string, array, non-integer float)
  // earn non-counting partial evidence with a distinct malformed-bound diagnostic naming the bound.
  const malformedCases = [
    ['boolean StartLine (true)', { StartLine: true }, 'startLine'],
    ['boolean ByteOffset (false)', { ByteOffset: false }, 'byteOffset'],
    ['boolean EndLine (true)', { EndLine: true }, 'endLine'],
    ['blank StartLine', { StartLine: '' }, 'startLine'],
    ['blank ByteOffset', { ByteOffset: '' }, 'byteOffset'],
    ['blank EndLine', { EndLine: '' }, 'endLine'],
    ['numeric string StartLine', { StartLine: '1' }, 'startLine'],
    ['numeric string ByteOffset', { ByteOffset: '0' }, 'byteOffset'],
    ['numeric string EndLine', { EndLine: '50' }, 'endLine'],
    ['array StartLine', { StartLine: [1] }, 'startLine'],
    ['array ByteOffset', { ByteOffset: [0] }, 'byteOffset'],
    ['array EndLine', { EndLine: [10] }, 'endLine'],
    ['float StartLine', { StartLine: 1.5 }, 'startLine'],
  ];

  for (const [label, extra, expectedField] of malformedCases) {
    const result = inspectSteps([
      { parameters: { Path: skillLink, ...extra }, output: summaryFor(skillLink) },
      { parameters: { Path: sourceDoc, ...extra }, output: summaryFor(sourceDoc) },
    ]);
    assert.equal(result.verdict, 'premise-not-met', `${label}: must not earn whole-file credit`);

    const skillRead = result.skillReads['clarify-artifact'];
    assert.equal(skillRead.body, false, `${label}: skill body stays false`);
    assert.equal(skillRead.partial, true, `${label}: skill stays partial`);
    assert.equal(skillRead.evidence[0].basis, 'malformed-bound', `${label}: distinct skill basis`);
    assert.match(skillRead.evidence[0].detail, new RegExp(expectedField), `${label}: names malformed skill bound`);
    assert.equal(
      result.checks.find((c) => c.id === 'skillReads.clarify-artifact').detail,
      'clarify-artifact: malformed read bound',
      `${label}: distinct skill check detail`,
    );

    const sourceRead = result.sourceReads[GUIDANCE];
    assert.equal(sourceRead.body, false, `${label}: source body stays false`);
    assert.equal(sourceRead.partial, true, `${label}: source stays partial`);
    assert.equal(sourceRead.evidence[0].basis, 'malformed-bound', `${label}: distinct source basis`);
    assert.match(sourceRead.evidence[0].detail, new RegExp(expectedField), `${label}: names malformed source bound`);
    assert.equal(
      result.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail,
      `${GUIDANCE}: malformed read bound through canonical`,
      `${label}: distinct source check detail`,
    );
  }
});

test('malformed read bounds surface ahead of missing-summary while preserving valid missing-summary controls for skill and source reads', () => {
  const fx = makeCandidateFixture('malformed-before-missing-summary');
  const skillLink = path.join(fx.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const sourceDoc = path.join(fx.sourceRoot, GUIDANCE);

  const inspectSteps = (steps) =>
    inspectAttempt({
      caseDef: {
        id: 'missing-summary-bound-order',
        deterministic: {
          exit: 0,
          skillReads: { 'clarify-artifact': 'required' },
          sourceReads: { [GUIDANCE]: 'required' },
          premise: ['skillReads.clarify-artifact', `sourceReads.${GUIDANCE}`],
          writes: { allowed: [] },
        },
      },
      skills: ['clarify-artifact'],
      events: readTrace(steps),
      finalReply: 'Done.',
      workspace: fx.workspace,
      fixtureManifest: {},
      exit: { status: 0, signal: null, timedOut: false, seconds: 1 },
      effective: { model: 'gemini-3.8-flash', modelAttestedBy: 'init event' },
      signatures: fx.signatures,
      sourceRoot: fx.sourceRoot,
    });

  // Malformed start, end, and byteOffset bounds without a recognized summary still report malformed-bound.
  for (const [label, extra, expectedField] of [
    ['missing summary with malformed StartLine', { StartLine: '1' }, 'startLine'],
    ['missing summary with malformed EndLine', { EndLine: '50' }, 'endLine'],
    ['missing summary with malformed ByteOffset', { ByteOffset: '0' }, 'byteOffset'],
  ]) {
    const result = inspectSteps([
      { state: 'DONE', parameters: { Path: skillLink, ...extra } },
      { state: 'DONE', parameters: { Path: sourceDoc, ...extra } },
    ]);
    assert.equal(result.verdict, 'premise-not-met', `${label}: withholds credit`);

    const skillRead = result.skillReads['clarify-artifact'];
    assert.equal(skillRead.body, false, `${label}: skill body false`);
    assert.equal(skillRead.partial, true, `${label}: skill partial`);
    assert.equal(skillRead.evidence[0].basis, 'malformed-bound', `${label}: skill reports malformed-bound`);
    assert.match(skillRead.evidence[0].detail, new RegExp(expectedField), `${label}: skill names bound`);
    assert.equal(
      result.checks.find((c) => c.id === 'skillReads.clarify-artifact').detail,
      'clarify-artifact: malformed read bound',
      `${label}: skill check detail`,
    );

    const sourceRead = result.sourceReads[GUIDANCE];
    assert.equal(sourceRead.body, false, `${label}: source body false`);
    assert.equal(sourceRead.partial, true, `${label}: source partial`);
    assert.equal(sourceRead.evidence[0].basis, 'malformed-bound', `${label}: source reports malformed-bound`);
    assert.match(sourceRead.evidence[0].detail, new RegExp(expectedField), `${label}: source names bound`);
    assert.equal(
      result.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail,
      `${GUIDANCE}: malformed read bound through canonical`,
      `${label}: source check detail`,
    );
  }

  // Valid missing-summary controls (absent or valid integer bounds) continue reporting missing-summary.
  for (const [label, extra] of [
    ['missing summary with absent bounds', {}],
    ['missing summary with valid integer StartLine', { StartLine: 1 }],
  ]) {
    const result = inspectSteps([
      { state: 'DONE', parameters: { Path: skillLink, ...extra } },
      { state: 'DONE', parameters: { Path: sourceDoc, ...extra } },
    ]);
    assert.equal(result.verdict, 'premise-not-met', `${label}: withholds credit`);
    assert.equal(result.skillReads['clarify-artifact'].evidence[0].basis, 'missing-summary', `${label}: skill basis`);
    assert.equal(result.sourceReads[GUIDANCE].evidence[0].basis, 'missing-summary', `${label}: source basis`);
    assert.equal(
      result.checks.find((c) => c.id === 'skillReads.clarify-artifact').detail,
      'clarify-artifact: incomplete read',
      `${label}: skill check detail`,
    );
    assert.equal(
      result.checks.find((c) => c.id === `sourceReads.${GUIDANCE}`).detail,
      `${GUIDANCE}: incomplete read through canonical`,
      `${label}: source check detail`,
    );
  }

  // Failed and unfinished states still take precedence over malformed bounds.
  const failed = inspectSteps([
    { state: 'ERROR', parameters: { Path: skillLink, StartLine: '1' }, error: { message: 'denied' } },
    { state: 'ACTIVE', parameters: { Path: sourceDoc, EndLine: '5' } },
  ]);
  assert.equal(failed.skillReads['clarify-artifact'].evidence[0].basis, 'failed-read');
  assert.equal(failed.sourceReads[GUIDANCE].evidence[0].basis, 'unfinished-read');
});
