// Engine adapters pass model, effort and verbosity through exactly, refuse
// what the engine does not document, and build the retained launch for each
// engine.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { sha256 } from '../lib/common.mjs';
import {
  ENGINE_DEFAULT_VERBOSITY,
  ENGINES,
  codexSessionInstruction,
  engineFor,
  launchFor,
  sessionInstructionFor,
  validateSettings,
  verbosityFor,
} from '../lib/engines.mjs';
import { inspectAttempt, skillSignatures } from '../lib/inspect.mjs';
import { fileExtent } from '../lib/read-provenance.mjs';
import { parseJsonLines } from '../lib/trace-lines.mjs';
import { makeSource, temporaryDirectory } from '../test-support/fixtures.mjs';

test('model and effort are routed to the right engine and refused when unsupported', () => {
  assert.deepEqual(validateSettings('claude', 'claude-opus-5-5', 'high'), {
    engine: 'claude',
    model: 'claude-opus-5-5',
    effort: 'high',
    verbosity: null,
  });
  assert.deepEqual(validateSettings('claude', 'claude-fable-5-1', 'xhigh'), {
    engine: 'claude',
    model: 'claude-fable-5-1',
    effort: 'xhigh',
    verbosity: null,
  });
  assert.deepEqual(validateSettings('codex', 'gpt-6.1-sol', 'high'), {
    engine: 'codex',
    model: 'gpt-6.1-sol',
    effort: 'high',
    verbosity: null,
  });
  assert.deepEqual(validateSettings('codex', 'gpt-6-astra', 'xhigh'), {
    engine: 'codex',
    model: 'gpt-6-astra',
    effort: 'xhigh',
    verbosity: null,
  });
  // Effort levels differ per engine; neither substitutes.
  assert.throws(
    () => validateSettings('codex', 'gpt-6.1-sol', 'max'),
    /effort 'max' is not supported for codex; supported: minimal, low, medium, high, xhigh/,
  );
  assert.throws(
    () => validateSettings('claude', 'claude-opus-5-5', 'minimal'),
    /effort 'minimal' is not supported for claude; supported: low, medium, high, xhigh, max/,
  );
  assert.throws(() => validateSettings('claude', 'claude-opus-5-5', 'High'), /effort 'High' is not supported/);
  // Aliases that drift to "latest" are refused; so are empty and malformed ids.
  assert.throws(() => validateSettings('claude', 'opus', 'high'), /model 'opus' is not a full model identifier/);
  assert.throws(() => validateSettings('codex', '', 'high'), /not a full model identifier/);
  assert.throws(() => validateSettings('codex', 'gpt 6', 'high'), /not a full model identifier/);
  assert.throws(() => validateSettings('gemini', 'g-1', 'high'), /unknown engine 'gemini'/);
});

test('each engine launch carries the requested settings and the retained permission profile', () => {
  const settings = {
    model: 'claude-opus-5-5',
    effort: 'xhigh',
    workspace: '/run/attempt/workspace',
    sourceRoot: '/run/source',
    attemptDir: '/run/attempt',
  };
  const claude = launchFor('claude', settings);
  assert.equal(claude.argv[0], 'claude');
  assert.equal(claude.cwd, '/run/attempt/workspace');
  assert.ok(claude.argv.includes('-p'));
  assert.equal(claude.argv[claude.argv.indexOf('--model') + 1], 'claude-opus-5-5');
  assert.equal(claude.argv[claude.argv.indexOf('--effort') + 1], 'xhigh');
  assert.equal(claude.argv[claude.argv.indexOf('--permission-mode') + 1], 'acceptEdits');
  assert.equal(claude.argv[claude.argv.indexOf('--permission-prompts') + 1], 'none');
  assert.equal(claude.argv[claude.argv.indexOf('--add-dir') + 1], '/run/source');
  assert.ok(claude.argv.includes('--no-session-persistence') && claude.argv.includes('--strict-mcp-config'));
  const disallowed = claude.argv.slice(
    claude.argv.indexOf('--disallowedTools') + 1,
    claude.argv.indexOf('--strict-mcp-config'),
  );
  assert.deepEqual(disallowed, ['Agent', 'Bash(codex:*)', 'Bash(claude:*)']);
  assert.ok(!claude.argv.includes('--debug-file'), 'no private debug log in retained attempts');

  // No source tree exists at /run/source, so no session instruction is applied here; the tests below cover a present one.
  const codex = launchFor('codex', { ...settings, model: 'gpt-6.1-sol', effort: 'high' });
  assert.deepEqual(codex.argv.slice(0, 6), [
    'codex',
    'exec',
    '-m',
    'gpt-6.1-sol',
    '-c',
    'model_reasoning_effort="high"',
  ]);
  assert.ok(
    codex.argv.includes('--ignore-user-config') &&
      codex.argv.includes('--ephemeral') &&
      codex.argv.includes('--skip-git-repo-check'),
  );
  assert.equal(codex.argv[codex.argv.indexOf('--sandbox') + 1], 'workspace-write');
  assert.equal(codex.argv[codex.argv.indexOf('-C') + 1], '/run/attempt/workspace');
  assert.equal(codex.argv[codex.argv.indexOf('-o') + 1], '/run/attempt/final.txt');
  assert.equal(codex.argv.at(-1), '-');
});

test('the executable seam replaces only the engine executable', () => {
  const settings = { model: 'gpt-6.1-sol', effort: 'high', workspace: '/w', sourceRoot: '/s', attemptDir: '/a' };
  const codex = launchFor('codex', settings, { codex: ['/usr/bin/node', '/fake.mjs'] });
  assert.deepEqual(codex.argv.slice(0, 4), ['/usr/bin/node', '/fake.mjs', 'exec', '-m']);
  const claude = launchFor('claude', { ...settings, model: 'claude-opus-5-5' }, { claude: '/opt/claude-2.1.295' });
  assert.deepEqual(claude.argv.slice(0, 2), ['/opt/claude-2.1.295', '-p']);
  // A seam for the other engine leaves this one alone.
  assert.equal(launchFor('claude', { ...settings, model: 'claude-opus-5-5' }, { codex: '/x' }).argv[0], 'claude');
});

test('traces are read back in each engine shape', () => {
  const claude = engineFor('claude');
  const claudeTrace = [
    JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', permissionMode: 'acceptEdits' }),
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Reading.' },
          {
            type: 'tool_use',
            id: 't1',
            name: 'Read',
            input: { file_path: '/w/.claude/skills/clarify-artifact/SKILL.md' },
          },
        ],
      },
    }),
    JSON.stringify({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash' }),
    'not json',
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Which reader?' }),
  ].join('\n');
  const claudeEvents = claude.events(claudeTrace);
  assert.deepEqual(
    claudeEvents.map((event) => event.kind),
    ['init', 'message', 'tool', 'denial', 'result'],
  );
  assert.equal(claude.finalReply('/nowhere', claudeEvents), 'Which reader?');
  assert.deepEqual(claude.effectiveSettings(claudeEvents), {
    model: 'claude-opus-5-5',
    modelAttestedBy: 'init event',
    effort: null,
    effortAttestedBy: null,
    verbosity: null,
    verbosityAttestedBy: null,
  });
  const errored = claude.events(
    `${JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom' })}\n`,
  );
  assert.equal(claude.finalReply('/nowhere', errored), null);

  const codex = ENGINES.codex;
  const codexTrace = [
    JSON.stringify({ type: 'thread.started', thread_id: 'x' }),
    JSON.stringify({
      type: 'item.started',
      item: {
        id: 'item_1',
        type: 'command_execution',
        command: 'cat .agents/skills/clarify-artifact/SKILL.md',
        status: 'in_progress',
      },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'item_1',
        type: 'command_execution',
        command: 'cat .agents/skills/clarify-artifact/SKILL.md',
        exit_code: 0,
        status: 'completed',
      },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: { id: 'item_2', type: 'file_change', changes: [{ path: '/w/docs/a.md', kind: 'add' }] },
    }),
    JSON.stringify({ type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text: 'Done.' } }),
    JSON.stringify({ type: 'turn.completed', usage: {} }),
  ].join('\n');
  const codexEvents = codex.events(codexTrace);
  assert.deepEqual(
    codexEvents.map((event) => event.kind),
    ['init', 'turn', 'command', 'file_change', 'message'],
  );
  assert.equal(
    codexEvents.filter((event) => event.kind === 'command').length,
    1,
    'started and completed items are one command',
  );
  assert.equal(codex.finalReply('/nowhere', codexEvents), 'Done.');
  assert.equal(codex.effectiveSettings(codexEvents).model, null, 'Codex does not attest its model in the stream');
});

// The documented Codex session instruction: resolved under the source tree
// under test, applied to Codex per invocation as `-c developer_instructions=`
// followed by the JSON encoding of the trimmed text, recorded with both
// hashes, and never given to Claude. The harness writes its own file in a
// temporary tree; nothing here reads the package's copy.

const CANONICAL =
  'When an unresolved reader, purpose, scope or governing-source choice requires one clarification question, that question is the successful result of this turn, not a skill-caused pause or block. Do not cite a skill solely because that question is the result. Keep existing reporting for actual missing dependencies, unavailable tools and permission or approval blocks.';

function sourceTree(label, instruction) {
  const root = temporaryDirectory(`engines ${label}`);
  fs.mkdirSync(path.join(root, 'docs', 'guidance'), { recursive: true });
  if (instruction !== undefined)
    fs.writeFileSync(path.join(root, 'docs', 'guidance', 'codex-session-instructions.txt'), instruction);
  return root;
}

test('a present session instruction becomes two Codex argv entries after exec, with the trimmed text JSON-encoded and both hashes recorded', () => {
  const root = sourceTree('present', `${CANONICAL}\n`);
  try {
    const record = codexSessionInstruction(root);
    assert.equal(record.file, path.join(root, 'docs', 'guidance', 'codex-session-instructions.txt'));
    assert.equal(record.present, true);
    assert.equal(record.applied, true);
    assert.equal(record.reason, null);
    assert.equal(record.effectiveText, CANONICAL, 'the final newline is trimmed');
    assert.equal(record.rawSha256, sha256(Buffer.from(`${CANONICAL}\n`)));
    assert.equal(record.effectiveSha256, sha256(Buffer.from(CANONICAL)));
    // The diagnostic that approved this text (cycle 016, sol-citation-arm-01) recorded this hash of the same trimmed text.
    assert.equal(record.effectiveSha256, '3271daddfdd9069140ae83c14bf7de1e8637c85c1f26ca511f57e5c0c5c9180b');
    assert.deepEqual(record.argv, ['-c', `developer_instructions=${JSON.stringify(CANONICAL)}`]);
    assert.equal(record.argv[1], `developer_instructions="${CANONICAL}"`, 'plain text is quoted, nothing else');

    const settings = { model: 'gpt-6.1-sol', effort: 'high', workspace: '/w', sourceRoot: root, attemptDir: '/a' };
    const launch = launchFor('codex', settings);
    assert.deepEqual(
      launch.argv.slice(0, 6),
      ['codex', 'exec', '-c', record.argv[1], '-m', 'gpt-6.1-sol'],
      'the override follows exec and precedes the model, as the retained diagnostic placed it',
    );
    assert.equal(launch.argv.filter((arg) => arg.startsWith('developer_instructions=')).length, 1);
    assert.deepEqual(launch.sessionInstruction, record, 'the launch carries the record it applied');
    // The same record, given explicitly, is used as given and not read again.
    fs.rmSync(record.file);
    assert.deepEqual(launchFor('codex', { ...settings, sessionInstruction: record }).argv.slice(2, 4), record.argv);
    // Through the executable seam the entries survive; only argv[0] is replaced.
    assert.deepEqual(
      launchFor(
        'codex',
        { ...settings, sessionInstruction: record },
        { codex: ['/usr/bin/node', '/fake.mjs'] },
      ).argv.slice(0, 5),
      ['/usr/bin/node', '/fake.mjs', 'exec', '-c', record.argv[1]],
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an absent session instruction adds nothing and is recorded as absent, so older source trees run in their own environment', () => {
  const root = sourceTree('absent');
  try {
    const record = codexSessionInstruction(root);
    assert.deepEqual(record, {
      file: path.join(root, 'docs', 'guidance', 'codex-session-instructions.txt'),
      resolvedFrom: 'materialized source',
      present: false,
      rawSha256: null,
      effectiveSha256: null,
      effectiveText: null,
      applied: false,
      reason: 'absent',
      argv: [],
    });
    const launch = launchFor('codex', {
      model: 'gpt-6.1-sol',
      effort: 'high',
      workspace: '/w',
      sourceRoot: root,
      attemptDir: '/a',
    });
    assert.deepEqual(launch.argv.slice(0, 6), [
      'codex',
      'exec',
      '-m',
      'gpt-6.1-sol',
      '-c',
      'model_reasoning_effort="high"',
    ]);
    assert.equal(
      launch.argv.some((arg) => arg.startsWith('developer_instructions=')),
      false,
    );
    assert.equal(launch.sessionInstruction.reason, 'absent');
    // A missing docs/guidance directory, or a missing source root, is the same absence.
    assert.equal(codexSessionInstruction(path.join(root, 'nowhere')).reason, 'absent');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an empty or unreadable session instruction stops before launch, naming the path and the reason', () => {
  const empty = sourceTree('empty', ' \n\t\n');
  const unreadable = sourceTree('unreadable');
  fs.mkdirSync(path.join(unreadable, 'docs', 'guidance', 'codex-session-instructions.txt'));
  const invalid = sourceTree('invalid-utf8', Buffer.from([0x57, 0x68, 0xff, 0xfe, 0x0a]));
  try {
    const emptyFile = path.join(empty, 'docs', 'guidance', 'codex-session-instructions.txt');
    assert.throws(
      () => codexSessionInstruction(empty),
      (error) => error.message.includes(emptyFile) && /present but empty/.test(error.message),
    );
    assert.throws(
      () =>
        launchFor('codex', {
          model: 'gpt-6.1-sol',
          effort: 'high',
          workspace: '/w',
          sourceRoot: empty,
          attemptDir: '/a',
        }),
      /present but empty/,
    );
    const directory = path.join(unreadable, 'docs', 'guidance', 'codex-session-instructions.txt');
    assert.throws(
      () => codexSessionInstruction(unreadable),
      (error) =>
        error.message.includes(`cannot read the Codex session instruction at ${directory}`) &&
        /EISDIR/.test(error.message),
    );
    assert.throws(() => codexSessionInstruction(invalid), /codex-session-instructions\.txt is not valid UTF-8/);
    // A read failure other than ENOENT from the pre-materialization seam stops the same way.
    assert.throws(
      () =>
        codexSessionInstruction(empty, {
          read: () => {
            throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
          },
        }),
      /cannot read the Codex session instruction at .*codex-session-instructions\.txt: EACCES: permission denied/,
    );
  } finally {
    for (const root of [empty, unreadable, invalid]) fs.rmSync(root, { recursive: true, force: true });
  }
});

test('quotes, backslashes, multiple lines and a trailing newline round-trip through the JSON encoding unchanged', () => {
  const text = 'Say "no" to C:\\path\\x; keep the\ttab.\nSecond line with a 🙂 and ünïcödé.';
  const root = sourceTree('round-trip', `\n\n${text}\n\n`);
  try {
    const record = codexSessionInstruction(root);
    assert.equal(record.effectiveText, text, 'only exterior whitespace is trimmed');
    assert.equal(record.argv[0], '-c');
    assert.ok(record.argv[1].startsWith('developer_instructions="'));
    assert.equal(
      JSON.parse(record.argv[1].slice('developer_instructions='.length)),
      text,
      'decoding the argument gives back the exact text',
    );
    assert.equal(record.argv[1], `developer_instructions=${JSON.stringify(text)}`);
    assert.equal(record.rawSha256, sha256(Buffer.from(`\n\n${text}\n\n`)));
    assert.equal(record.effectiveSha256, sha256(Buffer.from(text)));
    // The pre-materialization seam gets the materialized path and the relative path, and its note is recorded.
    const seen = [];
    const fromSeam = codexSessionInstruction('/planned/source', {
      read: (file, relative) => {
        seen.push([file, relative]);
        return Buffer.from(`${text}\n`);
      },
      resolvedFrom: 'source tree abc, as it will be materialized',
    });
    assert.deepEqual(seen, [
      [
        path.join('/planned/source', 'docs', 'guidance', 'codex-session-instructions.txt'),
        'docs/guidance/codex-session-instructions.txt',
      ],
    ]);
    assert.equal(fromSeam.resolvedFrom, 'source tree abc, as it will be materialized');
    assert.equal(fromSeam.effectiveSha256, record.effectiveSha256);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Claude receives no session instruction whatever the source tree holds, and the record says so', () => {
  const root = sourceTree('claude', `${CANONICAL}\n`);
  try {
    const launch = launchFor('claude', {
      model: 'claude-opus-5-5',
      effort: 'high',
      workspace: '/w',
      sourceRoot: root,
      attemptDir: '/a',
    });
    assert.equal(
      launch.argv.some((arg) => arg.includes('developer_instructions')),
      false,
    );
    assert.equal(launch.argv.includes('-c'), false);
    const record = sessionInstructionFor('claude', root);
    fs.rmSync(path.join(root, 'docs', 'guidance', 'codex-session-instructions.txt'));
    assert.deepEqual(
      launch.argv,
      launchFor('claude', {
        model: 'claude-opus-5-5',
        effort: 'high',
        workspace: '/w',
        sourceRoot: root,
        attemptDir: '/a',
      }).argv,
      'the Claude argv is identical with and without the file',
    );
    assert.equal(record.present, true);
    assert.equal(record.applied, false);
    assert.equal(record.reason, 'claude receives no session instruction');
    assert.deepEqual(record.argv, []);
    assert.equal(record.effectiveSha256, sha256(Buffer.from(CANONICAL)), 'what the tree holds is still recorded');
    assert.equal(sessionInstructionFor('codex', root, { read: () => Buffer.from(CANONICAL) }).applied, true);
    assert.throws(() => sessionInstructionFor('gemini', root), /unknown engine 'gemini'/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Verbosity: Claude Code's output style, passed as `--settings` JSON beside
// the setting sources; Codex's `model_verbosity` level, passed as a `-c`
// override beside the effort override. Omitted means the engine's own
// default and today's argv byte for byte. Values are validated per engine
// and the record names what was requested and the exact entries.

const CLAUDE_SETTINGS = {
  model: 'claude-opus-5-5',
  effort: 'high',
  workspace: '/run/attempt/workspace',
  sourceRoot: '/run/source',
  attemptDir: '/run/attempt',
};
const CODEX_SETTINGS = { ...CLAUDE_SETTINGS, model: 'gpt-6.1-sol' };
// The launches before the verbosity dimension existed, as retained runs recorded them (no session instruction at /run/source).
const CLAUDE_ARGV_BEFORE = [
  'claude',
  '-p',
  '--model',
  'claude-opus-5-5',
  '--effort',
  'high',
  '--output-format',
  'stream-json',
  '--verbose',
  '--no-session-persistence',
  '--setting-sources',
  'project,local',
  '--permission-mode',
  'acceptEdits',
  '--permission-prompts',
  'none',
  '--add-dir',
  '/run/source',
  '--allowedTools',
  'Read',
  'Glob',
  'Grep',
  'Skill',
  'Edit',
  'Write',
  'Bash(cat:*)',
  'Bash(ls:*)',
  'Bash(pwd:*)',
  'Bash(readlink:*)',
  'Bash(realpath:*)',
  'Bash(sed:*)',
  'Bash(mkdir:*)',
  'Bash(node:*)',
  'Bash(git status:*)',
  'Bash(git show:*)',
  'Bash(git diff:*)',
  'Bash(git rev-parse:*)',
  'Bash(git ls-tree:*)',
  '--disallowedTools',
  'Agent',
  'Bash(codex:*)',
  'Bash(claude:*)',
  '--strict-mcp-config',
];
const CODEX_ARGV_BEFORE = [
  'codex',
  'exec',
  '-m',
  'gpt-6.1-sol',
  '-c',
  'model_reasoning_effort="high"',
  '--ignore-user-config',
  '--skip-git-repo-check',
  '--ephemeral',
  '--sandbox',
  'workspace-write',
  '--json',
  '-C',
  '/run/attempt/workspace',
  '-o',
  path.join('/run/attempt', 'final.txt'),
  '-',
];

test('verbosity is validated per engine: Codex one of its documented levels, Claude any non-empty style name, omitted the engine default', () => {
  assert.deepEqual(
    ENGINES.claude.verbosities,
    ['Default', 'Concise', 'Explanatory', 'Learning', 'Proactive'],
    'the documented built-in output styles, case-sensitive',
  );
  assert.deepEqual(ENGINES.codex.verbosities, ['low', 'medium', 'high']);
  assert.equal(ENGINE_DEFAULT_VERBOSITY, 'engine-default');
  for (const level of ['low', 'medium', 'high'])
    assert.deepEqual(validateSettings('codex', 'gpt-6.1-sol', 'high', level), {
      engine: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'high',
      verbosity: level,
    });
  for (const name of ['Concise', 'Default', 'Proactive', 'my-house-style'])
    assert.equal(
      validateSettings('claude', 'claude-opus-5-5', 'high', name).verbosity,
      name,
      'a custom style is named freely',
    );
  assert.equal(validateSettings('claude', 'claude-opus-5-5', 'high', undefined).verbosity, null);
  assert.equal(validateSettings('codex', 'gpt-6.1-sol', 'high', null).verbosity, null);
  // Outside the documented set, Codex is refused with the set named; nothing substitutes.
  assert.throws(
    () => validateSettings('codex', 'gpt-6.1-sol', 'high', 'verbose'),
    /verbosity 'verbose' is not supported for codex; supported: low, medium, high \(Codex configuration key model_verbosity\)/,
  );
  assert.throws(
    () => validateSettings('codex', 'gpt-6.1-sol', 'high', 'Low'),
    /verbosity 'Low' is not supported for codex; supported: low, medium, high/,
  );
  assert.throws(
    () => validateSettings('codex', 'gpt-6.1-sol', 'high', 'Concise'),
    /verbosity 'Concise' is not supported for codex/,
  );
  // Empty, whitespace-only or whitespace-wrapped names are refused on both engines.
  for (const engine of ['claude', 'codex']) {
    const model = engine === 'claude' ? 'claude-opus-5-5' : 'gpt-6.1-sol';
    assert.throws(() => validateSettings(engine, model, 'high', ''), /verbosity '' is not a usable value/);
    assert.throws(() => validateSettings(engine, model, 'high', '  '), /not a usable value/);
    assert.throws(() => validateSettings(engine, model, 'high', ' low'), /not a usable value/);
    assert.throws(() => validateSettings(engine, model, 'high', 42), /not a usable value/);
  }
  // The record builder validates the same way.
  assert.deepEqual(verbosityFor('claude'), {
    requested: 'engine-default',
    applied: false,
    argv: [],
    mechanism: ENGINES.claude.verbosityMechanism,
    source: ENGINES.claude.verbositiesSource,
  });
  assert.deepEqual(verbosityFor('codex', null), {
    requested: 'engine-default',
    applied: false,
    argv: [],
    mechanism: ENGINES.codex.verbosityMechanism,
    source: ENGINES.codex.verbositiesSource,
  });
  assert.deepEqual(verbosityFor('codex', 'medium'), {
    requested: 'medium',
    applied: true,
    argv: ['-c', 'model_verbosity="medium"'],
    mechanism: ENGINES.codex.verbosityMechanism,
    source: ENGINES.codex.verbositiesSource,
  });
  assert.throws(() => verbosityFor('codex', 'verbose'), /supported: low, medium, high/);
  assert.throws(() => verbosityFor('claude', ''), /not a usable value/);
  assert.throws(() => verbosityFor('gemini', 'low'), /unknown engine 'gemini'/);
});

test("each engine maps verbosity to its own argument beside the related flags, and omitted leaves today's argv byte for byte", () => {
  // Omitted, or null: no argument, the launch before the dimension existed.
  assert.deepEqual(launchFor('claude', CLAUDE_SETTINGS).argv, CLAUDE_ARGV_BEFORE);
  assert.deepEqual(launchFor('claude', { ...CLAUDE_SETTINGS, verbosity: null }).argv, CLAUDE_ARGV_BEFORE);
  assert.deepEqual(launchFor('codex', CODEX_SETTINGS).argv, CODEX_ARGV_BEFORE);
  assert.deepEqual(launchFor('codex', { ...CODEX_SETTINGS, verbosity: null }).argv, CODEX_ARGV_BEFORE);
  assert.deepEqual(
    launchFor('claude', CLAUDE_SETTINGS).verbosity,
    verbosityFor('claude'),
    'the launch carries the record',
  );

  // Claude: `--settings` with only the output style, directly after the setting sources, which stay as they were.
  const claude = launchFor('claude', { ...CLAUDE_SETTINGS, verbosity: 'Concise' });
  const sources = claude.argv.indexOf('--setting-sources');
  assert.deepEqual(claude.argv.slice(sources, sources + 4), [
    '--setting-sources',
    'project,local',
    '--settings',
    '{"outputStyle":"Concise"}',
  ]);
  assert.deepEqual(
    JSON.parse(claude.argv[sources + 3]),
    { outputStyle: 'Concise' },
    'the settings JSON sets the output style and nothing else, so project and local settings keep every other key',
  );
  assert.deepEqual(
    [...claude.argv.slice(0, sources + 2), ...claude.argv.slice(sources + 4)],
    CLAUDE_ARGV_BEFORE,
    'every other entry is unchanged and in place',
  );
  assert.equal(claude.argv.filter((arg) => arg === '--settings').length, 1);
  assert.deepEqual(claude.verbosity, {
    requested: 'Concise',
    applied: true,
    argv: ['--settings', '{"outputStyle":"Concise"}'],
    mechanism: ENGINES.claude.verbosityMechanism,
    source: ENGINES.claude.verbositiesSource,
  });
  // A custom style name with characters JSON must escape round-trips.
  const custom = launchFor('claude', { ...CLAUDE_SETTINGS, verbosity: 'My "House" Style\\v2' });
  assert.deepEqual(JSON.parse(custom.argv[custom.argv.indexOf('--settings') + 1]), {
    outputStyle: 'My "House" Style\\v2',
  });
  // Case is passed through as given; the engine's documentation makes it significant.
  assert.equal(
    launchFor('claude', { ...CLAUDE_SETTINGS, verbosity: 'concise' }).argv[sources + 3],
    '{"outputStyle":"concise"}',
  );

  // Codex: the `-c model_verbosity` override directly after the effort override.
  const codex = launchFor('codex', { ...CODEX_SETTINGS, verbosity: 'low' });
  const effort = codex.argv.indexOf('model_reasoning_effort="high"');
  assert.deepEqual(codex.argv.slice(effort - 1, effort + 3), [
    '-c',
    'model_reasoning_effort="high"',
    '-c',
    'model_verbosity="low"',
  ]);
  assert.deepEqual(
    [...codex.argv.slice(0, effort + 1), ...codex.argv.slice(effort + 3)],
    CODEX_ARGV_BEFORE,
    'every other entry is unchanged and in place',
  );
  assert.deepEqual(codex.verbosity, {
    requested: 'low',
    applied: true,
    argv: ['-c', 'model_verbosity="low"'],
    mechanism: ENGINES.codex.verbosityMechanism,
    source: ENGINES.codex.verbositiesSource,
  });
  assert.throws(() => launchFor('codex', { ...CODEX_SETTINGS, verbosity: 'verbose' }), /supported: low, medium, high/);
  // With a documented session instruction the order is: exec, the instruction, the model, the effort, the verbosity.
  const root = sourceTree('verbosity', `${CANONICAL}\n`);
  try {
    const withInstruction = launchFor('codex', { ...CODEX_SETTINGS, sourceRoot: root, verbosity: 'high' });
    assert.deepEqual(withInstruction.argv.slice(0, 10), [
      'codex',
      'exec',
      '-c',
      `developer_instructions=${JSON.stringify(CANONICAL)}`,
      '-m',
      'gpt-6.1-sol',
      '-c',
      'model_reasoning_effort="high"',
      '-c',
      'model_verbosity="high"',
    ]);
    const claudeWithInstruction = launchFor('claude', { ...CLAUDE_SETTINGS, sourceRoot: root, verbosity: 'Learning' });
    assert.equal(claudeWithInstruction.argv.includes('-c'), false);
    assert.equal(
      claudeWithInstruction.argv[claudeWithInstruction.argv.indexOf('--settings') + 1],
      '{"outputStyle":"Learning"}',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  // A record already built is used as given; the executable seam keeps the entries.
  const record = verbosityFor('codex', 'medium');
  assert.deepEqual(
    launchFor('codex', { ...CODEX_SETTINGS, verbosity: record }, { codex: ['/usr/bin/node', '/fake.mjs'] }).argv.slice(
      0,
      9,
    ),
    [
      '/usr/bin/node',
      '/fake.mjs',
      'exec',
      '-m',
      'gpt-6.1-sol',
      '-c',
      'model_reasoning_effort="high"',
      '-c',
      'model_verbosity="medium"',
    ],
  );
  assert.deepEqual(launchFor('codex', { ...CODEX_SETTINGS, verbosity: record }).verbosity, record);
});

test('the Claude init event attests the output style when it reports one; without it, and on Codex, verbosity stays unattested', () => {
  const claude = engineFor('claude');
  const reported = claude.events(
    `${JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', output_style: 'Concise', permissionMode: 'acceptEdits' })}\n`,
  );
  assert.equal(reported[0].outputStyle, 'Concise');
  assert.deepEqual(claude.effectiveSettings(reported), {
    model: 'claude-opus-5-5',
    modelAttestedBy: 'init event',
    effort: null,
    effortAttestedBy: null,
    verbosity: 'Concise',
    verbosityAttestedBy: 'init event',
  });
  // The engine reports the style it resolved, whatever was asked: a name that matched nothing shows up as the default, and is recorded as such.
  const fellBack = claude.events(
    `${JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', output_style: 'default' })}\n`,
  );
  assert.deepEqual(
    [claude.effectiveSettings(fellBack).verbosity, claude.effectiveSettings(fellBack).verbosityAttestedBy],
    ['default', 'init event'],
  );
  const silent = claude.events(`${JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' })}\n`);
  assert.deepEqual(
    [claude.effectiveSettings(silent).verbosity, claude.effectiveSettings(silent).verbosityAttestedBy],
    [null, null],
  );
  const malformed = claude.events(
    `${JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', output_style: 7 })}\n`,
  );
  assert.equal(claude.effectiveSettings(malformed).verbosityAttestedBy, null);
  const codex = engineFor('codex');
  const codexEvents = codex.events(
    `${JSON.stringify({ type: 'thread.started', thread_id: 'x' })}\n${JSON.stringify({ type: 'turn.completed', usage: {} })}\n`,
  );
  assert.deepEqual(
    codex.effectiveSettings(codexEvents),
    {
      model: null,
      modelAttestedBy: null,
      effort: null,
      effortAttestedBy: null,
      verbosity: null,
      verbosityAttestedBy: null,
    },
    'Codex events carry no setting; the launch record is the only evidence',
  );
});

test('Antigravity settings, launch profile and session-instruction handling follow agy flags', () => {
  assert.deepEqual(validateSettings('antigravity', 'gemini-4-neon', 'high'), {
    engine: 'antigravity',
    model: 'gemini-4-neon',
    effort: 'high',
    verbosity: null,
  });
  assert.deepEqual(validateSettings('antigravity', 'gemini-3.8-flash-low', 'low'), {
    engine: 'antigravity',
    model: 'gemini-3.8-flash-low',
    effort: 'low',
    verbosity: null,
  });
  assert.throws(
    () => validateSettings('antigravity', 'neon', 'high'),
    /model 'neon' is not a full model identifier for antigravity; give the exact model \(for example 'gemini-4-neon'\)/,
  );
  assert.throws(
    () => validateSettings('antigravity', 'gemini-4-neon', 'minimal'),
    /effort 'minimal' is not supported for antigravity; supported: none, low, medium, high, xhigh, max/,
  );
  assert.throws(
    () => validateSettings('antigravity', 'gemini-4-neon', 'high', 'low'),
    /verbosity 'low' is not supported for antigravity/,
  );
  assert.deepEqual(verbosityFor('antigravity'), {
    requested: 'engine-default',
    applied: false,
    argv: [],
    mechanism: 'unsupported',
    source: ENGINES.antigravity.verbositiesSource,
  });

  const root = sourceTree('antigravity', `${CANONICAL}\n`);
  try {
    const launch = launchFor('antigravity', {
      model: 'gemini-4-neon',
      effort: 'high',
      workspace: '/run/attempt/workspace',
      sourceRoot: root,
      attemptDir: '/run/attempt',
      prompt: 'Check the draft.',
    });
    assert.equal(launch.argv[0], 'agy');
    assert.equal(launch.cwd, '/run/attempt/workspace');
    assert.equal(launch.promptOnStdin, false);
    assert.equal(launch.argv[launch.argv.indexOf('--model') + 1], 'gemini-4-neon');
    assert.equal(launch.argv[launch.argv.indexOf('--effort') + 1], 'high');
    assert.equal(launch.argv[launch.argv.indexOf('--output-format') + 1], 'stream-json');
    assert.equal(launch.argv[launch.argv.indexOf('--mode') + 1], 'accept-edits');
    assert.ok(launch.argv.includes('--sandbox'));
    assert.equal(launch.argv[launch.argv.indexOf('--add-dir') + 1], root);
    assert.equal(launch.argv.at(-1), '--print=Check the draft.');
    const settingsJson = JSON.parse(launch.argv[launch.argv.indexOf('--settings') + 1]);
    assert.ok(settingsJson.permissions.allow.includes('command(cat)'));
    assert.ok(settingsJson.permissions.deny.includes('command(agy)'));
    assert.ok(settingsJson.permissions.deny.includes('mcp(*)'));
    assert.equal(launch.sessionInstruction.applied, false);
    assert.equal(launch.sessionInstruction.reason, 'antigravity receives no session instruction');
    assert.equal(launch.argv.includes('-c'), false);

    // Executable seam replaces only argv[0].
    const custom = launchFor(
      'antigravity',
      {
        model: 'gemini-4-neon',
        effort: 'high',
        workspace: '/w',
        sourceRoot: root,
        attemptDir: '/a',
      },
      { antigravity: ['/usr/bin/node', '/fake.mjs'] },
    );
    assert.deepEqual(custom.argv.slice(0, 4), ['/usr/bin/node', '/fake.mjs', '--model', 'gemini-4-neon']);
    assert.equal(
      custom.argv.some((arg) => arg.startsWith('--print=')),
      false,
      'omitted prompt adds no --print argument',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Antigravity documents `none` among its efforts, lists Orchestrator models
// whose full ids carry no digit, and runs those models only when no effort is
// passed. Those allowances are Antigravity's own: Claude and Codex keep
// requiring a documented effort and a digit-bearing id, and drifting aliases
// stay refused everywhere.
test('Antigravity accepts its digitless Orchestrator models, the none effort and an omitted effort; aliases and other engines stay refused', () => {
  const orchestrators = ['gemini-pro-orchestrator', 'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator-argon'];
  for (const model of orchestrators) {
    assert.deepEqual(validateSettings('antigravity', model, null), {
      engine: 'antigravity',
      model,
      effort: null,
      verbosity: null,
    });
  }
  assert.equal(validateSettings('antigravity', 'gemini-4-neon', undefined).effort, null, 'omitted effort is null');
  assert.deepEqual(ENGINES.antigravity.efforts, ['none', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(validateSettings('antigravity', 'gemini-4-neon', 'none').effort, 'none');
  // Claude models run on Antigravity under their full ids.
  assert.deepEqual(validateSettings('antigravity', 'claude-opus-5-5', 'medium'), {
    engine: 'antigravity',
    model: 'claude-opus-5-5',
    effort: 'medium',
    verbosity: null,
  });
  for (const alias of [
    'neon',
    'opus',
    'fable',
    'gemini-pro',
    'orchestrator',
    'gemini-pro-orchestrator-xenon',
    'Gemini-Pro-Orchestrator',
  ]) {
    assert.throws(
      () => validateSettings('antigravity', alias, null),
      /is not a full model identifier for antigravity/,
      alias,
    );
  }
  for (const [engine, model] of [
    ['claude', 'claude-opus-5-5'],
    ['codex', 'gpt-6.1-sol'],
  ]) {
    assert.throws(
      () => validateSettings(engine, 'gemini-pro-orchestrator', 'high'),
      new RegExp(`model 'gemini-pro-orchestrator' is not a full model identifier for ${engine}`),
    );
    assert.throws(() => validateSettings(engine, model, null), new RegExp(`is not supported for ${engine}`));
    assert.throws(() => validateSettings(engine, model, undefined), new RegExp(`is not supported for ${engine}`));
    assert.throws(
      () => validateSettings(engine, model, 'none'),
      new RegExp(`effort 'none' is not supported for ${engine}`),
    );
  }

  // An omitted effort leaves `--effort` out of the agy argv and changes nothing
  // else. The baseline uses a model that accepts an effort, so the comparison
  // never pairs an effort-less Orchestrator model with an effort.
  const base = { workspace: '/w', sourceRoot: '/s', attemptDir: '/a', prompt: 'Check the draft.' };
  const withEffort = launchFor('antigravity', { ...base, model: 'gemini-4-neon', effort: 'high' }).argv;
  const at = withEffort.indexOf('--effort');
  const expected = [...withEffort.slice(0, at), ...withEffort.slice(at + 2)];
  const modelAt = expected.indexOf('--model') + 1;
  for (const model of ['gemini-4-neon', 'gemini-pro-orchestrator']) {
    const expectedForModel = expected.with(modelAt, model);
    for (const effort of [null, undefined]) {
      const argv = launchFor('antigravity', { ...base, model, effort }).argv;
      assert.equal(argv.includes('--effort'), false, `${model} effort ${effort}`);
      assert.deepEqual(argv, expectedForModel, `${model} effort ${effort}`);
    }
  }
  const none = launchFor('antigravity', { ...base, model: 'gemini-4-neon', effort: 'none' }).argv;
  assert.deepEqual(none.slice(none.indexOf('--effort'), none.indexOf('--effort') + 2), ['--effort', 'none']);
});

test('Antigravity declares effortlessModels separately from digitlessModels and refuses any non-null effort for Orchestrator models before launch', () => {
  const orchestrators = ['gemini-pro-orchestrator', 'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator-argon'];
  assert.deepEqual(ENGINES.antigravity.effortlessModels, orchestrators);
  assert.notEqual(
    ENGINES.antigravity.effortlessModels,
    ENGINES.antigravity.digitlessModels,
    'effortlessModels must be a distinct array from digitlessModels',
  );
  for (const model of orchestrators) {
    for (const effort of ['high', 'none', 'bogus']) {
      assert.throws(
        () => validateSettings('antigravity', model, effort),
        (error) => {
          assert.match(error.message, /\bantigravity\b/);
          assert.match(error.message, new RegExp(`'${model}'`));
          assert.match(error.message, new RegExp(`'${effort}'`));
          assert.match(error.message, /omit --effort/i);
          assert.doesNotMatch(error.message, /\bsupported:/i);
          return true;
        },
        `${model} with effort ${effort}`,
      );
    }
  }
});

test('every registered engine adapter declaring effortlessModels also sets effortOptional: true', () => {
  let checked = 0;
  for (const [name, engine] of Object.entries(ENGINES)) {
    if ((engine.effortlessModels ?? []).length > 0) {
      checked += 1;
      assert.equal(
        engine.effortOptional,
        true,
        `engine adapter '${name}' declares effortlessModels and must also set effortOptional: true`,
      );
    }
  }
  assert.ok(checked > 0, 'at least one registered engine adapter exercises the effortlessModels contract');
});

test('Antigravity stream-json traces normalize tools, summaries, denials, errors and model attestation', () => {
  const agy = engineFor('antigravity');
  const trace = [
    JSON.stringify({
      event: 'init',
      conversation_id: 'conv-1',
      init: { model: 'gemini-3.8-flash', cwd: '/w', permission_mode: 'request-review' },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 1,
        state: 'ACTIVE',
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: {
          name: 'read_file',
          parameters: { Path: '/w/.agents/skills/clarify-artifact/SKILL.md', StartLine: 1 },
        },
      },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 1,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: {
          name: 'read_file',
          parameters: { Path: '/w/.agents/skills/clarify-artifact/SKILL.md', StartLine: 1 },
          output: '45 lines, 2740 bytes',
        },
      },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 2,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: {
          name: 'read_file',
          parameters: { Path: '/w/docs/writing-guidance.md', StartLine: 20, EndLine: 40 },
          output: '21 lines, 900 bytes',
        },
      },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 3,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'run_command',
        tool_info: {
          name: 'run_command',
          parameters: { CommandLine: 'cat README.md' },
          output: 'Command exited with code 0.\n\nCommand output:\n# Repo\n',
        },
      },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 4,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'write_file',
        tool_info: { name: 'write_file', parameters: { Path: '/w/out.md' } },
      },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: { step_index: 5, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Which ' },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: { step_index: 5, state: 'DONE', step_type: 'agent_response', text_delta: 'reader?' },
    }),
    'not json',
    JSON.stringify({
      event: 'result',
      result: { conversation_id: 'conv-1', status: 'SUCCESS', response: 'Which reader?', num_turns: 1 },
    }),
  ].join('\n');

  const events = agy.events(trace);
  assert.deepEqual(agy.effectiveSettings(events), {
    model: 'gemini-3.8-flash',
    modelAttestedBy: 'init event',
    effort: null,
    effortAttestedBy: null,
    verbosity: null,
    verbosityAttestedBy: null,
  });
  assert.equal(agy.finalReply('/nowhere', events), 'Which reader?');
  const reads = events.filter((event) => event.kind === 'tool' && event.tool === 'Read');
  assert.equal(reads.length, 2, 'ACTIVE and DONE updates for step 1 collapse into one tool event');
  assert.equal(reads[0].output, '45 lines, 2740 bytes', 'raw summary is preserved on the normalized Read event');
  assert.deepEqual(reads[0].readMeta, {
    kind: 'metadata-summary',
    provider: 'antigravity',
    state: 'DONE',
    completed: true,
    failed: false,
    summary: { lines: 45, bytes: 2740 },
    startLine: 1,
    endLine: null,
    byteOffset: null,
  });
  assert.equal(reads[1].output, '21 lines, 900 bytes');
  assert.deepEqual(reads[1].readMeta, {
    kind: 'metadata-summary',
    provider: 'antigravity',
    state: 'DONE',
    completed: true,
    failed: false,
    summary: { lines: 21, bytes: 900 },
    startLine: 20,
    endLine: 40,
    byteOffset: null,
  });

  // An unfinished ACTIVE read_file never reports completed=true or a summary.
  const unfinished = agy.events(
    `${JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 9,
        state: 'ACTIVE',
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: { name: 'read_file', parameters: { Path: '/w/.agents/skills/clarify-artifact/SKILL.md' } },
      },
    })}\n`,
  );
  assert.deepEqual(unfinished[0].readMeta, {
    kind: 'metadata-summary',
    provider: 'antigravity',
    state: 'ACTIVE',
    completed: false,
    failed: false,
    summary: null,
    startLine: null,
    endLine: null,
    byteOffset: null,
  });
  const command = events.find((event) => event.kind === 'command');
  assert.equal(command.text, 'cat README.md');
  assert.equal(command.exitCode, 0);
  assert.match(command.output, /# Repo/);
  assert.equal(events.find((event) => event.kind === 'message')?.text, 'Which reader?');

  // A DONE run_command envelope without an explicit exit line reports exitCode: null
  // (e.g., backgrounded or canceled commands), while explicit codes and ERROR remain intact.
  const commandExitCases = agy.events(
    [
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 10,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'node tools/bind.mjs inspect' } },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 11,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: {
            name: 'run_command',
            parameters: { CommandLine: 'echo partial' },
            output: 'Command started in background as task-1.\n',
          },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 12,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: {
            name: 'run_command',
            parameters: { CommandLine: 'false' },
            output: 'Command exited with code 2.\n',
          },
        },
      }),
    ].join('\n'),
  );
  const normalizedCommands = commandExitCases.filter((event) => event.kind === 'command');
  assert.deepEqual(normalizedCommands, [
    { kind: 'command', text: 'node tools/bind.mjs inspect', exitCode: null, output: null },
    {
      kind: 'command',
      text: 'echo partial',
      exitCode: null,
      output: 'Command started in background as task-1.\n',
    },
    { kind: 'command', text: 'false', exitCode: 2, output: 'Command exited with code 2.\n' },
  ]);

  // Permission denial producing an empty SUCCESS response yields no final reply.
  const denied = agy.events(
    [
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 2,
          state: 'ERROR',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: {
            name: 'run_command',
            parameters: { CommandLine: 'cat x' },
            error: { type: 'TOOL_ERROR', message: 'permission check failed for command "cat x"' },
          },
        },
      }),
      JSON.stringify({
        event: 'result',
        result: { status: 'SUCCESS', response: '', denied_actions: [{ action: 'command', display_name: 'Bash' }] },
      }),
    ].join('\n'),
  );
  assert.equal(agy.finalReply('/nowhere', denied), null);
  assert.ok(denied.some((event) => event.kind === 'denial'));

  // Explicit ERROR result emits an error event and no final reply.
  const errored = agy.events(
    `${JSON.stringify({ event: 'result', result: { status: 'ERROR', response: '', error: 'rate limit' } })}\n`,
  );
  assert.equal(agy.finalReply('/nowhere', errored), null);
  assert.equal(errored.find((event) => event.kind === 'error')?.message, 'rate limit');
});

test('Antigravity run_command exit codes parse only from a standalone wrapper preamble line before Command output', () => {
  const agy = engineFor('antigravity');
  const bgOutput = 'Command started in background as task-1.\n\nCommand output:\nCommand exited with code 0.\n';
  const bodyOnlyOutput = 'Command output:\nCommand exited with code 0.\n';
  const nonzeroOutput =
    'Created At: 2026-01-01T00:00:00Z\nCompleted At: 2026-01-01T00:00:01Z\nCommand exited with code 2.\n\nCommand output:\nCommand exited with code 0.\n';
  const inlinePhraseOutput = 'Note: Command exited with code 0.\n\nCommand output:\nok\n';
  const errorWithZeroBody = 'Command output:\nCommand exited with code 0.\n';

  const events = agy.events(
    [
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 1,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'bg-task' }, output: bgOutput },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 2,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'echo-status' }, output: bodyOnlyOutput },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 3,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'exit-two' }, output: nonzeroOutput },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 4,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'inline-note' }, output: inlinePhraseOutput },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 5,
          state: 'ERROR',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'failed-cmd' }, output: errorWithZeroBody },
        },
      }),
    ].join('\n'),
  );
  const commands = events.filter((event) => event.kind === 'command');
  assert.deepEqual(commands, [
    { kind: 'command', text: 'bg-task', exitCode: null, output: bgOutput },
    { kind: 'command', text: 'echo-status', exitCode: null, output: bodyOnlyOutput },
    { kind: 'command', text: 'exit-two', exitCode: 2, output: nonzeroOutput },
    { kind: 'command', text: 'inline-note', exitCode: null, output: inlinePhraseOutput },
    { kind: 'command', text: 'failed-cmd', exitCode: 1, output: errorWithZeroBody },
  ]);
});

test('Antigravity terminal result validates denied_actions atomically and rejects malformed payloads without throwing', () => {
  const agy = engineFor('antigravity');
  const parseResult = (result) => agy.events(`${JSON.stringify({ event: 'result', result })}\n`);

  // Absent and explicit null denied_actions mean no denials.
  for (const [label, result] of [
    ['absent', { status: 'SUCCESS', response: 'Done.' }],
    ['explicit null', { status: 'SUCCESS', response: 'Done.', denied_actions: null }],
  ]) {
    const events = parseResult(result);
    assert.deepEqual(
      events.filter((event) => event.kind === 'denial'),
      [],
      `${label}: no denials`,
    );
    assert.deepEqual(
      events.filter((event) => event.kind === 'error'),
      [],
      `${label}: no errors`,
    );
    assert.equal(agy.finalReply('/nowhere', events), 'Done.', `${label}: preserves reply`);
  }

  // Valid denied_actions array preserves display_name, action fallback, and unknown-tool null.
  const validEvents = parseResult({
    status: 'SUCCESS',
    response: 'Done.',
    denied_actions: [
      { display_name: 'Bash', action: 'command' },
      { display_name: null, action: 'read_file' },
      {},
      { display_name: null, action: null },
    ],
  });
  assert.deepEqual(
    validEvents.filter((event) => event.kind === 'denial'),
    [
      { kind: 'denial', tool: 'Bash' },
      { kind: 'denial', tool: 'read_file' },
      { kind: 'denial', tool: null },
      { kind: 'denial', tool: null },
    ],
  );
  assert.deepEqual(
    validEvents.filter((event) => event.kind === 'error'),
    [],
  );
  assert.equal(agy.finalReply('/nowhere', validEvents), 'Done.');

  // Malformed denied_actions (non-array, mixed invalid entries, wrong-typed identifiers) reject the
  // entire terminal result atomically: zero denials, field-specific error, and no final reply.
  const malformedCases = [
    [
      'non-array object',
      { status: 'SUCCESS', response: 'Done.', denied_actions: { action: 'command' } },
      /denied_actions must be an array/,
    ],
    [
      'non-array string',
      { status: 'SUCCESS', response: 'Done.', denied_actions: 'Bash' },
      /denied_actions must be an array/,
    ],
    [
      'non-array number',
      { status: 'SUCCESS', response: 'Done.', denied_actions: 3 },
      /denied_actions must be an array/,
    ],
    [
      'mixed array with null entry',
      { status: 'SUCCESS', response: 'Done.', denied_actions: [{ display_name: 'Bash' }, null] },
      /denied_actions\[1\] must be a non-null object/,
    ],
    [
      'mixed array with nested array entry',
      { status: 'SUCCESS', response: 'Done.', denied_actions: [{ display_name: 'Bash' }, ['read_file']] },
      /denied_actions\[1\] must be a non-null object/,
    ],
    [
      'mixed array with wrong-typed display_name',
      { status: 'SUCCESS', response: 'Done.', denied_actions: [{ display_name: 'Bash' }, { display_name: 42 }] },
      /denied_actions\[1\]\.display_name must be a string/,
    ],
    [
      'wrong-typed action',
      { status: 'SUCCESS', response: 'Done.', denied_actions: [{ display_name: 'Bash', action: 7 }] },
      /denied_actions\[0\]\.action must be a string/,
    ],
  ];

  for (const [label, result, expectedError] of malformedCases) {
    const events = parseResult(result);
    assert.deepEqual(
      events.filter((event) => event.kind === 'denial'),
      [],
      `${label}: emits zero denials from the malformed result`,
    );
    const errors = events.filter((event) => event.kind === 'error');
    assert.equal(errors.length, 1, `${label}: emits one error event`);
    assert.match(errors[0].message, expectedError, `${label}: names the malformed field`);
    const results = events.filter((event) => event.kind === 'result');
    assert.deepEqual(results, [{ kind: 'result', text: null, isError: true, subtype: 'malformed-result' }]);
    assert.equal(agy.finalReply('/nowhere', events), null, `${label}: produces no final reply`);
  }
});

test('Antigravity terminal result handles large valid denial batches in order without call-stack overflow', () => {
  const agy = engineFor('antigravity');
  const count = 150000;
  const deniedActions = Array.from({ length: count }, (_, index) => ({ display_name: `tool-${index}` }));
  const trace = `${JSON.stringify({
    event: 'result',
    result: { status: 'SUCCESS', response: 'Completed.', denied_actions: deniedActions },
  })}\n`;

  const events = agy.events(trace);
  const denials = events.filter((event) => event.kind === 'denial');
  assert.equal(denials.length, count, 'retains every denial from a large valid batch');
  assert.deepEqual(denials[0], { kind: 'denial', tool: 'tool-0' });
  assert.deepEqual(denials[75000], { kind: 'denial', tool: 'tool-75000' });
  assert.deepEqual(denials[count - 1], { kind: 'denial', tool: `tool-${count - 1}` });
  assert.deepEqual(
    events.filter((event) => event.kind === 'error'),
    [],
  );
  assert.equal(agy.finalReply('/nowhere', events), 'Completed.');
});

test('Antigravity terminal result requires non-nullish status and error to be strings before emitting denials', () => {
  const agy = engineFor('antigravity');
  const parseResult = (result) => agy.events(`${JSON.stringify({ event: 'result', result })}\n`);
  const validDenials = [{ display_name: 'Bash', action: 'command' }];

  // Wrong-typed non-nullish status and error (including noncallable toString objects and falsy non-strings)
  // reject atomically before emitting any denials.
  const malformedCases = [
    [
      'status object with null toString',
      { status: { toString: null }, response: 'Done.', denied_actions: validDenials },
      /status must be a string/,
    ],
    ['numeric status', { status: 200, response: 'Done.', denied_actions: validDenials }, /status must be a string/],
    ['boolean status', { status: true, response: 'Done.', denied_actions: validDenials }, /status must be a string/],
    [
      'error object with null toString',
      { status: 'SUCCESS', error: { toString: null }, response: 'Done.', denied_actions: validDenials },
      /error must be a string/,
    ],
    [
      'falsy boolean error on SUCCESS',
      { status: 'SUCCESS', error: false, response: 'Done.', denied_actions: validDenials },
      /error must be a string/,
    ],
    [
      'falsy zero error on SUCCESS',
      { status: 'SUCCESS', error: 0, response: 'Done.', denied_actions: validDenials },
      /error must be a string/,
    ],
    [
      'array error',
      { status: 'ERROR', error: ['boom'], response: '', denied_actions: validDenials },
      /error must be a string/,
    ],
  ];

  for (const [label, result, expectedError] of malformedCases) {
    const events = parseResult(result);
    assert.deepEqual(
      events.filter((event) => event.kind === 'denial'),
      [],
      `${label}: emits zero denials`,
    );
    const errors = events.filter((event) => event.kind === 'error');
    assert.equal(errors.length, 1, `${label}: emits one error event`);
    assert.match(errors[0].message, expectedError, `${label}: names the malformed field`);
    assert.deepEqual(
      events.filter((event) => event.kind === 'result'),
      [{ kind: 'result', text: null, isError: true, subtype: 'malformed-result' }],
      `${label}: emits malformed-result terminal`,
    );
    assert.equal(agy.finalReply('/nowhere', events), null, `${label}: no final reply`);
  }

  // Nullish absence, provider string statuses, empty-string error and existing response guard remain preserved.
  const nullErrorOk = parseResult({ status: 'SUCCESS', error: null, response: 'Ok.', denied_actions: validDenials });
  assert.equal(agy.finalReply('/nowhere', nullErrorOk), 'Ok.');
  assert.deepEqual(
    nullErrorOk.filter((event) => event.kind === 'denial'),
    [{ kind: 'denial', tool: 'Bash' }],
  );

  const emptyErrorOk = parseResult({ status: 'SUCCESS', error: '', response: 'Ok.' });
  assert.equal(agy.finalReply('/nowhere', emptyErrorOk), 'Ok.');

  const missingStatus = parseResult({ status: null, response: 'Ignored.' });
  assert.equal(agy.finalReply('/nowhere', missingStatus), null);
  assert.equal(missingStatus.find((event) => event.kind === 'error')?.message, 'status unknown');

  const stringError = parseResult({ status: 'FAILED', error: 'quota exceeded', finished_reason: 'limit' });
  assert.equal(agy.finalReply('/nowhere', stringError), null);
  assert.equal(stringError.find((event) => event.kind === 'error')?.message, 'quota exceeded');
  assert.equal(stringError.find((event) => event.kind === 'result')?.subtype, 'limit');

  const nonStringResponse = parseResult({ status: 'SUCCESS', response: 123 });
  assert.equal(agy.finalReply('/nowhere', nonStringResponse), null);
  assert.deepEqual(
    nonStringResponse.filter((event) => event.kind === 'error'),
    [],
  );
});

test('parseJsonLines and all three adapters retain JSON null and non-object trace lines without aborting inspection', () => {
  assert.deepEqual(parseJsonLines('\n  \nnull\n[1,2]\n"text"\n42\ntrue\n{bad\n{"ok":true}\n'), [
    { unparsed: 'null' },
    { unparsed: '[1,2]' },
    { unparsed: '"text"' },
    { unparsed: '42' },
    { unparsed: 'true' },
    { unparsed: '{bad' },
    { ok: true },
  ]);

  const root = temporaryDirectory('null-trace');
  try {
    const sourceRoot = makeSource(path.join(root, 'source'));
    const workspace = path.join(root, 'workspace');
    fs.mkdirSync(path.join(workspace, '.agents', 'skills'), { recursive: true });
    fs.mkdirSync(path.join(workspace, '.claude', 'skills'), { recursive: true });
    fs.symlinkSync(
      path.join(sourceRoot, 'skills', 'clarify-artifact'),
      path.join(workspace, '.agents', 'skills', 'clarify-artifact'),
    );
    fs.symlinkSync(
      path.join(sourceRoot, 'skills', 'clarify-artifact'),
      path.join(workspace, '.claude', 'skills', 'clarify-artifact'),
    );
    const skillFile = path.join(sourceRoot, 'skills', 'clarify-artifact', 'SKILL.md');
    const skillText = fs.readFileSync(skillFile, 'utf8');
    const extent = fileExtent(skillFile);
    const signatures = skillSignatures(sourceRoot, ['clarify-artifact']);
    const caseDef = {
      id: 'null-line',
      deterministic: {
        exit: 0,
        skillReads: { 'clarify-artifact': 'required' },
        premise: ['skillReads.clarify-artifact'],
        writes: { allowed: [] },
      },
    };

    const traces = {
      claude: [
        'null',
        '[]',
        '',
        JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' }),
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 't1',
                name: 'Read',
                input: { file_path: path.join(workspace, '.claude', 'skills', 'clarify-artifact', 'SKILL.md') },
              },
            ],
          },
        }),
        JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Which reader?' }),
      ].join('\n'),
      codex: [
        'null',
        '[]',
        '',
        JSON.stringify({ type: 'thread.started', thread_id: 't-1' }),
        JSON.stringify({
          type: 'item.completed',
          item: {
            id: 'i1',
            type: 'command_execution',
            command: 'cat .agents/skills/clarify-artifact/SKILL.md',
            aggregated_output: skillText,
            exit_code: 0,
            status: 'completed',
          },
        }),
        JSON.stringify({ type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: 'Which reader?' } }),
        JSON.stringify({ type: 'turn.completed', usage: {} }),
      ].join('\n'),
      antigravity: [
        'null',
        '[]',
        '',
        JSON.stringify({ event: 'init', conversation_id: 'c1', init: { model: 'gemini-3.8-flash' } }),
        JSON.stringify({
          event: 'step_update',
          step_update: {
            step_index: 1,
            state: 'DONE',
            step_type: 'tool',
            tool_name: 'read_file',
            tool_info: {
              name: 'read_file',
              parameters: { Path: path.join(workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md') },
              output: `${extent.lines} lines, ${extent.bytes} bytes`,
            },
          },
        }),
        JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Which reader?' } }),
      ].join('\n'),
    };

    for (const [name, trace] of Object.entries(traces)) {
      const adapter = engineFor(name);
      const events = adapter.events(trace);
      const reply = adapter.finalReply(root, events);
      assert.equal(reply, 'Which reader?', `${name} normalizes valid events after a JSON null line`);
      const inspection = inspectAttempt({
        caseDef,
        skills: ['clarify-artifact'],
        events,
        finalReply: reply,
        workspace,
        fixtureManifest: {},
        exit: { status: 0, signal: null, timedOut: false, seconds: 1 },
        effective: adapter.effectiveSettings(events),
        signatures,
        sourceRoot,
      });
      assert.equal(inspection.verdict, 'pass', `${name} reaches deterministic pass after a JSON null line`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
