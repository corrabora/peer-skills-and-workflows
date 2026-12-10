import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  currentSession,
  hook,
  hookConfig,
  initialize,
  lookup,
  readChain,
  register,
  report,
  sessionPointer,
  titles,
  update,
} from '../lib/successor.mjs';
import { decodeHookEvent } from '../lib/successor-hook-events.mjs';
import { isWithin, machineBase } from '../lib/paths.mjs';
import { writeAntigravityRegistry, writeAntigravitySteeringMetadata } from '../test-support/antigravity-fixture.mjs';

// A commit hook exports its repository and index. Keep this test worker and
// the helper's Git subprocesses confined to the temporary fixture repositories.
for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-successor-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const helper = fileURLToPath(new URL('../successor.mjs', import.meta.url));
function fixture() {
  const dir = fs.mkdtempSync(path.join(scratch, 'case-'));
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(workspace);
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  return {
    dir,
    workspace,
    host: { platform: process.platform, home, env: { LOCALAPPDATA: path.join(home, 'AppData', 'Local') } },
  };
}
function session(f, engine = 'codex', n = 2) {
  const id = crypto.randomUUID();
  const log = path.join(f.dir, engine === 'codex' ? `rollout-test-${id}.jsonl` : `${id}.jsonl`);
  const entries =
    engine === 'codex'
      ? [
          { type: 'session_meta', payload: { id, source: 'cli' } },
          ...Array.from({ length: n }, (_, i) => [
            { type: 'event_msg', payload: { type: 'task_started', turn_id: `t-${i}` } },
            {
              type: 'response_item',
              payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `prompt ${i}` }] },
            },
          ]).flat(),
        ]
      : Array.from({ length: n }, (_, i) => ({
          type: 'user',
          sessionId: id,
          uuid: `u-${i}`,
          parentUuid: i ? `u-${i - 1}` : null,
          message: { content: `prompt ${i}` },
        }));
  fs.writeFileSync(log, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return currentSession({ engine, session: id, log, host: f.host });
}
function init(f, caller, extra = {}) {
  return initialize({ caller, workspace: f.workspace, task: 'Preserve corrections', host: f.host, ...extra });
}
function git(f, ...args) {
  const r = spawnSync('git', ['-C', f.workspace, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
function local(f) {
  git(f, 'init', '-q');
  fs.mkdirSync(path.join(f.workspace, '.peer-skills-and-workflows'));
  fs.appendFileSync(path.join(f.workspace, '.git', 'info', 'exclude'), '\n/.peer-skills-and-workflows/\n');
}
function prepare(f, s) {
  update(
    s.root,
    s.owner,
    'capture',
    { fromLine: 1, scope: 'This synthetic root session contains only the test task.' },
    f.host,
  );
  fs.writeFileSync(
    path.join(s.root, 'continuation.md'),
    'The user authorized edits, not publication. Continue the unfinished parser fix.\n',
  );
  return update(s.root, s.owner, 'prepare', {}, f.host);
}
function confirmed() {
  const f = fixture();
  const old = session(f, 'codex', 4);
  const next = session(f, 'claude', 1);
  let s = prepare(f, init(f, old));
  const nonce = s.transfer.nonce;
  s = update(s.root, old, 'yield', { nonce }, f.host);
  fs.writeFileSync(
    path.join(path.dirname(s.transfer.handoff), 'confirmation.md'),
    `Verified successor and handoff. ${s.transfer.instructions.sha256}\n`,
  );
  s = update(s.root, next, 'accept', { nonce }, f.host);
  return {
    f,
    old,
    next,
    s,
    options: { nonce, retiredTitle: titles(s).retired },
    receipt: path.join(path.dirname(s.transfer.handoff), 'retirement.json'),
  };
}

test('partial successor observation publishes no retirement and the same transfer can retry', () => {
  const { f, old, next, s, options, receipt } = confirmed();
  const before = fs.readFileSync(path.join(s.root, 'state.json'), 'utf8');
  const log = fs.readFileSync(next.log, 'utf8');
  fs.appendFileSync(next.log, '{');
  assert.throws(() => update(s.root, old, 'retire', options, f.host), /unterminated/);
  assert.equal(fs.readFileSync(path.join(s.root, 'state.json'), 'utf8'), before);
  assert.equal(fs.existsSync(receipt), false);
  fs.writeFileSync(next.log, log);
  assert.equal(update(s.root, old, 'retire', options, f.host).owner.session, next.session);
});

test('a later succession preserves history and cannot be undone by an older receipt retry', () => {
  const { f, old, next, s, options } = confirmed();
  let current = update(s.root, old, 'retire', options, f.host);
  const third = session(f, 'codex', 2);
  current = prepare(f, current);
  const nonce = current.transfer.nonce;
  const retiredTitle = titles(current).retired;
  update(s.root, next, 'yield', { nonce }, f.host);
  fs.writeFileSync(
    path.join(path.dirname(current.transfer.handoff), 'confirmation.md'),
    `Third context verified. ${current.transfer.instructions.sha256}\n`,
  );
  update(s.root, third, 'accept', { nonce }, f.host);
  current = update(s.root, next, 'retire', { nonce, retiredTitle }, f.host);
  assert.equal(current.generation, 3);
  assert.equal(current.lastRetirement.nonce, nonce);
  assert.equal(current.owner.session, third.session);
  assert.deepEqual(
    current.retired.map((v) => v.session),
    [old.session, next.session],
  );
  assert.equal(report(current).countsReport.turns.count, 2);
  assert.throws(() => update(s.root, old, 'retire', options, f.host), /current owner/);
  assert.equal(readChain(s.root).owner.session, third.session);
});

for (const stage of ['counts', 'state', 'receipt']) {
  test(`retirement ${stage} publication failure preserves one committed owner and permits retry`, () => {
    const { f, old, next, s, options, receipt } = confirmed();
    const destination = { counts: s.counts, state: path.join(s.root, 'state.json'), receipt }[stage];
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to === destination) throw new Error(`injected ${stage} publication failure`);
      return rename(from, to);
    };
    try {
      assert.throws(() => update(s.root, old, 'retire', options, f.host), /injected/);
    } finally {
      fs.renameSync = rename;
    }
    const held = readChain(s.root);
    const committed = stage === 'receipt';
    assert.equal(held.owner.session, committed ? next.session : old.session);
    assert.equal(held.generation, committed ? 2 : 1);
    assert.equal(held.transfer?.phase ?? null, committed ? null : 'confirmed');
    assert.equal(report(held).countsReport.session, held.owner.session);
    assert.equal(
      report(held).countsReport.earlierSessions.some((v) => v.session === next.session),
      false,
    );
    assert.equal(fs.existsSync(receipt), false);
    if (stage === 'state') assert.equal(JSON.parse(fs.readFileSync(s.counts)).current, next.session);
    const done = update(s.root, old, 'retire', options, f.host);
    assert.equal(done.owner.session, next.session);
    assert.equal(done.generation, 2);
    assert.equal(done.retired.length, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(receipt)), done.lastRetirement);
    const stateBytes = fs.readFileSync(path.join(s.root, 'state.json'), 'utf8');
    const countsBytes = fs.readFileSync(s.counts, 'utf8');
    fs.appendFileSync(next.log, '{'); // A committed receipt retry needs no fresh observation.
    update(s.root, old, 'retire', options, f.host);
    assert.equal(fs.readFileSync(path.join(s.root, 'state.json'), 'utf8'), stateBytes);
    assert.equal(fs.readFileSync(s.counts, 'utf8'), countsBytes);
    assert.throws(() => update(s.root, next, 'retire', options, f.host), /committed predecessor/);
    assert.throws(
      () => update(s.root, old, 'retire', { ...options, retiredTitle: 'other' }, f.host),
      /committed RETIRED title/,
    );
    assert.throws(() => update(s.root, old, 'retire', { ...options, nonce: 'other' }, f.host), /current owner/);
  });

  test(`process exit after ${stage} publication can be reconciled without a second transfer`, () => {
    const { f, old, next, s, options, receipt } = confirmed();
    const destination = { counts: s.counts, state: path.join(s.root, 'state.json'), receipt }[stage];
    const moduleUrl = new URL('../lib/successor.mjs', import.meta.url).href;
    const code = `import fs from 'node:fs';
      import { update } from ${JSON.stringify(moduleUrl)};
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => { rename(from, to); if (to === ${JSON.stringify(destination)}) process.exit(73); };
      update(${JSON.stringify(s.root)}, ${JSON.stringify(old)}, 'retire', ${JSON.stringify(options)}, ${JSON.stringify(f.host)});`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
    assert.equal(r.status, 73, r.stderr);
    const held = readChain(s.root);
    assert.equal(held.owner.session, stage === 'counts' ? old.session : next.session);
    assert.equal(report(held).countsReport.session, held.owner.session);
    assert.equal(fs.existsSync(receipt), stage === 'receipt');
    const lock = path.join(s.root, '.lock');
    assert.equal(Number(fs.readFileSync(lock, 'utf8')), r.pid);
    // This child is positively known to have exited on this host; recover its lock.
    fs.unlinkSync(lock);
    const done = update(s.root, old, 'retire', options, f.host);
    assert.equal(done.generation, 2);
    assert.equal(done.retired.length, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(receipt)), done.lastRetirement);
  });
}

test('late activation observes existing history; reactivation does not reset policy or counts', () => {
  const f = fixture();
  const c = session(f, 'codex', 4);
  const s = init(f, c, { turns: 3 });
  assert.equal(report(s).countsReport.due, true);
  assert.equal(report(s).countsReport.turns.count, 4);
  assert.equal(init(f, c, { turns: 99 }).thresholds['turn-threshold'], 3);
  assert.equal(lookup(c.engine, c.session, f.host).id, s.id);
  assert.ok(!fs.existsSync(path.join(f.workspace, '.peer-skills-and-workflows')));
  const base = machineBase(f.host);
  assert.ok(
    isWithin(path.join(base, 'successions'), s.root) && !isWithin(path.join(base, 'scratch'), s.root),
    'external chains are retained beside scratch, not in it',
  );
  assert.equal(report(update(s.root, c, 'observe', {}, f.host)).countsReport.turns.count, 4);
});

test('local and Run storage reuse established locations; explicit external storage leaves the checkout alone', () => {
  const f = fixture();
  local(f);
  const s = init(f, session(f));
  assert.equal(s.root, path.join(f.workspace, '.peer-skills-and-workflows', 'successions', s.id));
  const external = init(f, session(f), { storage: 'external' });
  assert.ok(!external.root.startsWith(f.workspace));
  const runRoot = path.join(f.workspace, '.peer-skills-and-workflows', 'runs', 'run-existing');
  fs.mkdirSync(runRoot, { recursive: true });
  const run = init(f, session(f), { runRoot });
  assert.equal(run.root, path.join(runRoot, 'control', 'successor'));
  assert.equal(run.counts, path.join(runRoot, 'control', 'coordinator-counts.json'));
  assert.throws(() => init(f, session(f), { runRoot }), /already exists/);
});

test('conflicting local storage and symlinks are refused before records are written', () => {
  const f = fixture();
  git(f, 'init', '-q');
  fs.mkdirSync(path.join(f.workspace, '.peer-skills-and-workflows'));
  assert.throws(() => init(f, session(f)), /wholly untracked/);
  fs.writeFileSync(path.join(f.workspace, '.peer-skills-and-workflows', 'tracked'), 'owned by repository');
  git(f, 'add', '.peer-skills-and-workflows/tracked');
  fs.appendFileSync(path.join(f.workspace, '.git', 'info', 'exclude'), '\n/.peer-skills-and-workflows/\n');
  assert.throws(() => init(f, session(f)), /wholly untracked/);
  assert.deepEqual(fs.readdirSync(path.join(f.workspace, '.peer-skills-and-workflows')), ['tracked']);
});

test('policy changes check current history and reject invalid limits without overwriting state', () => {
  const f = fixture();
  const c = session(f);
  const s = init(f, c);
  assert.equal(report(update(s.root, c, 'policy', { turns: 1 }, f.host)).countsReport.due, true);
  const before = fs.readFileSync(path.join(s.root, 'state.json'), 'utf8');
  for (const turns of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => update(s.root, c, 'policy', { turns }, f.host), /positive/);
  assert.equal(fs.readFileSync(path.join(s.root, 'state.json'), 'utf8'), before);
});

test('transfer requires yield, fresh identity, confirmation and RETIRED title; one owner resumes with new counts', () => {
  const f = fixture();
  const old = session(f, 'codex', 4);
  const next = session(f, 'claude', 1);
  let s = prepare(f, init(f, old));
  const nonce = s.transfer.nonce;
  assert.match(titles(s).successor, /STARTING.*#2$/);
  assert.throws(() => update(s.root, next, 'accept', { nonce }, f.host), /yielded/);
  s = update(s.root, old, 'yield', { nonce }, f.host);
  assert.throws(() => update(s.root, old, 'observe', {}, f.host), /transferring/);
  assert.throws(() => update(s.root, old, 'retire', { nonce }, f.host), /confirmation/);
  assert.throws(() => update(s.root, old, 'accept', { nonce }, f.host), /fresh session/);
  assert.throws(() => update(s.root, next, 'accept', { nonce: 'wrong' }, f.host), /matching nonce/);
  fs.writeFileSync(
    path.join(path.dirname(s.transfer.handoff), 'confirmation.md'),
    `Verified nonce, settings, ownership, and STARTING title through the isolated runtime. ${s.transfer.instructions.sha256}\n`,
  );
  s = update(s.root, next, 'accept', { nonce }, f.host);
  assert.equal(s.owner.session, old.session);
  assert.throws(() => update(s.root, old, 'retire', { nonce, retiredTitle: 'idle' }, f.host), /RETIRED title/);
  s = update(s.root, old, 'retire', { nonce, retiredTitle: titles(s).retired }, f.host);
  assert.equal(s.owner.session, next.session);
  assert.equal(s.generation, 2);
  assert.equal(report(s).countsReport.turns.count, 1);
  assert.equal(report(s).countsReport.earlierSessions[0].turns, 4);
  assert.match(titles(s).current, /CURRENT.*#2$/);
  assert.throws(() => update(s.root, old, 'prepare', {}, f.host), /current owner/);
  assert.equal(lookup(next.engine, next.session, f.host).owner.session, next.session);
  assert.ok(fs.existsSync(path.join(s.root, 'handoffs', nonce, 'retirement.json')));
  assert.match(
    hook(old.engine, { hook_event_name: 'SessionStart', session_id: old.session }, { host: f.host, skill: '/skill' })
      .hookSpecificOutput.additionalContext,
    /retired/,
  );
});

test('historical DEAD receipts remain readable and retryable, but new retirements require RETIRED', () => {
  const { f, old, next, s, options } = confirmed();
  const legacyTitle = options.retiredTitle.replace(/^RETIRED — /, 'DEAD — ');
  assert.throws(
    () => update(s.root, old, 'retire', { ...options, retiredTitle: legacyTitle }, f.host),
    /exact RETIRED title/,
  );
  const committed = update(s.root, old, 'retire', options, f.host);
  committed.lastRetirement.title = legacyTitle;
  fs.writeFileSync(path.join(s.root, 'state.json'), JSON.stringify(committed));
  assert.equal(readChain(s.root).lastRetirement.title, legacyTitle);
  const replay = update(s.root, old, 'retire', { ...options, retiredTitle: legacyTitle }, f.host);
  assert.equal(replay.owner.session, next.session);
  assert.equal(replay.generation, 2);
  assert.equal(replay.lastRetirement.title, legacyTitle);
  assert.match(titles(replay).retired, /^RETIRED — /);
});

test('both engine hooks restore context, deduplicate observations, guard Stop loops and deactivate on completion', () => {
  for (const engine of ['claude', 'codex']) {
    const f = fixture();
    const c = session(f, engine);
    const s = init(f, c, { turns: 2 });
    const options = { host: f.host, skill: '/skills/successor/SKILL.md' };
    const input = { hook_event_name: 'SessionStart', source: 'compact', session_id: c.session, transcript_path: c.log };
    for (let i = 0; i < 2; i++)
      assert.match(hook(engine, input, options).hookSpecificOutput.additionalContext, /2\/2 turns/);
    assert.equal(hook(engine, { ...input, hook_event_name: 'Stop' }, options).decision, 'block');
    assert.deepEqual(hook(engine, { ...input, hook_event_name: 'Stop', stop_hook_active: true }, options), {});
    update(s.root, c, 'complete', {}, f.host);
    assert.deepEqual(hook(engine, input, options), {});
    assert.ok(fs.existsSync(path.join(s.root, 'counts.json')));
    assert.deepEqual(hook(engine, { ...input, session_id: crypto.randomUUID() }, options), {});
  }
});

test('recorded compaction events are observed; corrupt or truncated observations remain unverified', () => {
  const f = fixture();
  const c = session(f);
  const s = init(f, c, { compactions: 1 });
  fs.appendFileSync(
    c.log,
    JSON.stringify({ type: 'compacted', payload: { compaction_response_id: 'compact-1' } }) + '\n',
  );
  const event = { hook_event_name: 'SessionStart', session_id: c.session };
  const options = { host: f.host, skill: '/skill' };
  assert.match(hook(c.engine, event, options).hookSpecificOutput.additionalContext, /1\/1 compactions/);
  const before = fs.readFileSync(s.counts, 'utf8');
  fs.appendFileSync(c.log, '{');
  assert.match(hook(c.engine, event, options).hookSpecificOutput.additionalContext, /unverified/);
  assert.equal(fs.readFileSync(s.counts, 'utf8'), before);
});

test('pre-persistence hook delivery requests a checkpoint without inventing or replaying event counts', () => {
  for (const engine of ['claude', 'codex'])
    for (const hookName of ['UserPromptSubmit', 'SessionStart']) {
      const f = fixture();
      const c = session(f, engine);
      const s = init(f, c, { turns: 3, compactions: 1 });
      const options = { host: f.host, skill: '/skills/successor/SKILL.md' };
      const event = { hook_event_name: hookName, source: 'compact', session_id: c.session, transcript_path: c.log };
      for (let i = 0; i < 2; i++) {
        const reminder = hook(engine, event, options).hookSpecificOutput.additionalContext;
        assert.match(reminder, /observed in the session log: 0\/1 compactions, 2\/3 turns/);
        assert.match(reminder, /observe check in this session before task work/);
        assert.doesNotMatch(reminder, /Continue the task/);
      }
      const record =
        hookName === 'SessionStart'
          ? engine === 'claude'
            ? {
                type: 'system',
                subtype: 'compact_boundary',
                sessionId: c.session,
                uuid: 'compact',
                parentUuid: null,
                logicalParentUuid: 'u-1',
              }
            : { type: 'compacted', payload: { compaction_response_id: 'compact' } }
          : engine === 'claude'
            ? {
                type: 'user',
                sessionId: c.session,
                uuid: 'u-2',
                parentUuid: 'u-1',
                message: { content: 'Next task prompt.' },
              }
            : { type: 'event_msg', payload: { type: 'task_started', turn_id: 'next-turn' } };
      fs.appendFileSync(c.log, JSON.stringify(record) + '\n');
      const observed = update(s.root, c, 'observe', {}, f.host);
      assert.equal(report(observed).countsReport.due, true);
      for (let i = 0; i < 2; i++)
        assert.match(hook(engine, event, options).hookSpecificOutput.additionalContext, /Succession is due/);
      const counts = report(readChain(s.root)).countsReport;
      assert.equal(counts.turns.count, hookName === 'SessionStart' ? 2 : 3);
      assert.equal(counts.compactions.count, hookName === 'SessionStart' ? 1 : 0);
      assert.equal(hook(engine, { ...event, hook_event_name: 'Stop' }, options).decision, 'block');
      assert.deepEqual(hook(engine, { ...event, hook_event_name: 'Stop', stop_hook_active: true }, options), {});
    }
});

test('state corruption, unsupported versions and concurrent writes never reset records', () => {
  const f = fixture();
  const c = session(f);
  const s = init(f, c);
  const file = path.join(s.root, 'state.json');
  const before = fs.readFileSync(file, 'utf8');
  for (const change of [
    (v) => (v.version = 2),
    (v) => (v.owner = {}),
    (v) => (v.thresholds = {}),
    (v) => (v.counts = '/other/counts.json'),
    (v) => (v.status = 'invented'),
  ]) {
    const value = JSON.parse(before);
    change(value);
    fs.writeFileSync(file, JSON.stringify(value));
    const bad = fs.readFileSync(file, 'utf8');
    assert.throws(() => readChain(s.root));
    assert.throws(() => update(s.root, c, 'observe', {}, f.host));
    assert.equal(fs.readFileSync(file, 'utf8'), bad);
  }
  fs.writeFileSync(file, before);
  fs.writeFileSync(path.join(s.root, '.lock'), 'unknown');
  assert.throws(() => update(s.root, c, 'observe', {}, f.host), /another state update/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('missing session pointer can be repaired without losing chain history', () => {
  const f = fixture();
  const c = session(f);
  const s = init(f, c);
  fs.unlinkSync(sessionPointer(c.engine, c.session, f.host));
  register(s, c, f.host);
  assert.equal(lookup(c.engine, c.session, f.host).id, s.id);
  assert.equal(report(s).countsReport.turns.count, 2);
});

test('re-enabling the same disabled task preserves its chain, policy and observations', () => {
  const f = fixture();
  const c = session(f);
  const s = init(f, c, { turns: 12 });
  update(s.root, c, 'disable', {}, f.host);
  const resumed = init(f, c);
  assert.equal(resumed.id, s.id);
  assert.equal(resumed.status, 'active');
  assert.equal(resumed.thresholds['turn-threshold'], 12);
  assert.equal(report(resumed).countsReport.turns.count, 2);
});

test('foreign and native subagent logs cannot establish the current context', () => {
  const f = fixture();
  const c = session(f);
  assert.throws(() => currentSession({ ...c, session: crypto.randomUUID(), host: f.host }), /cannot establish/);
  const lines = fs.readFileSync(c.log, 'utf8').trim().split('\n');
  lines[0] = JSON.stringify({
    type: 'session_meta',
    payload: { id: c.session, parent_thread_id: crypto.randomUUID(), source: { subagent: 'review' } },
  });
  fs.writeFileSync(c.log, lines.join('\n') + '\n');
  assert.throws(() => currentSession({ ...c, host: f.host }), /cannot establish/);
});

test('hook configuration quotes paths, produces parseable protocol output and rejects unsafe Windows paths', () => {
  const config = hookConfig('codex', "/path/it's $(unsafe)/helper.mjs", '/node path/node', 'darwin');
  assert.equal(Object.keys(config.hooks).length, 3);
  assert.match(config.hooks.Stop[0].hooks[0].command, /'\\''/);
  assert.throws(() => hookConfig('codex', 'C:\\a%PATH%\\helper.mjs', 'C:\\node.exe', 'win32'), /metacharacters/);
  const r = spawnSync(process.execPath, [helper, 'hook-config', '--engine', 'claude'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(JSON.parse(r.stdout).hooks.SessionStart);
  const h = spawnSync(process.execPath, [helper, 'hook', '--engine', 'codex'], {
    encoding: 'utf8',
    input: JSON.stringify({ session_id: crypto.randomUUID(), hook_event_name: 'SessionStart' }),
  });
  assert.equal(h.status, 0, h.stderr);
  assert.deepEqual(JSON.parse(h.stdout), {});
});

test('antigravity hooks restore context, deduplicate PreInvocation per turn, and guard Stop continuation across executionNum and continuationActive', () => {
  const f = fixture();
  const sessionId = '42b81769-b87f-4497-8307-a2314ca9a6d4';
  const appData = path.join(f.host.home, '.gemini', 'antigravity-cli');
  const logsDir = path.join(appData, 'brain', sessionId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  writeAntigravityRegistry(appData, [[sessionId, '', 0]]);
  writeAntigravitySteeringMetadata(appData, sessionId, [
    { step_index: 0, created_at: '2026-12-07T03:06:01Z' },
    { step_index: 2, created_at: '2026-12-07T03:06:20Z' },
  ]);
  const primaryLog = path.join(logsDir, 'transcript.jsonl');
  const fullLog = path.join(logsDir, 'transcript_full.jsonl');
  const records = [
    {
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-07T03:06:01Z',
    },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE' },
    {
      step_index: 2,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-07T03:06:20Z',
    },
  ];
  const encoded = records.map(JSON.stringify).join('\n') + '\n';
  fs.writeFileSync(primaryLog, encoded);
  fs.writeFileSync(fullLog, encoded);

  const caller = { engine: 'antigravity', session: sessionId, log: primaryLog };
  const chain = initialize({ caller, workspace: f.workspace, task: 'Antigravity hook check', turns: 2, host: f.host });

  const start = hook(
    'antigravity',
    {
      hookEventName: 'SessionStart',
      conversationId: sessionId,
      rootConversationId: sessionId,
      transcriptPath: fullLog,
    },
    { host: f.host, skill: '/skill/SKILL.md' },
  );
  assert.equal(start.injectSteps?.length, 1);
  assert.match(start.injectSteps[0].systemMessage?.systemMessage ?? '', /2\/2 turns.*Succession is due/);

  const pre0 = hook(
    'antigravity',
    {
      hookEventName: 'PreInvocation',
      conversationId: sessionId,
      rootConversationId: sessionId,
      transcriptPath: fullLog,
      invocationNum: 0,
      initialNumSteps: 3,
    },
    { host: f.host, skill: '/skill/SKILL.md' },
  );
  assert.equal(pre0.injectSteps?.length, 1);
  assert.match(pre0.injectSteps[0].systemMessage?.systemMessage ?? '', /2\/2 turns.*Succession is due/);

  assert.deepEqual(
    hook(
      'antigravity',
      {
        hookEventName: 'PreInvocation',
        conversationId: sessionId,
        rootConversationId: sessionId,
        transcriptPath: fullLog,
        invocationNum: 1,
        initialNumSteps: 5,
      },
      { host: f.host, skill: '/skill/SKILL.md' },
    ),
    {},
  );
  assert.deepEqual(
    hook(
      'antigravity',
      {
        hookEventName: 'PreInvocation',
        conversationId: sessionId,
        rootConversationId: sessionId,
        transcriptPath: fullLog,
        invocationNum: 0,
        initialNumSteps: 3,
      },
      { host: f.host, skill: '/skill/SKILL.md' },
    ),
    {},
  );

  for (const stopEvent of [
    { continuationActive: false, executionNum: 1, fullyIdle: true },
    { continuationActive: true, executionNum: 0, fullyIdle: true },
  ]) {
    assert.deepEqual(
      hook(
        'antigravity',
        {
          hookEventName: 'Stop',
          conversationId: sessionId,
          rootConversationId: sessionId,
          transcriptPath: fullLog,
          ...stopEvent,
        },
        { host: f.host, skill: '/skill/SKILL.md' },
      ),
      {},
    );
  }

  const stop0 = hook(
    'antigravity',
    {
      hookEventName: 'Stop',
      conversationId: sessionId,
      rootConversationId: sessionId,
      transcriptPath: fullLog,
      continuationActive: false,
      executionNum: 0,
      fullyIdle: true,
    },
    { host: f.host, skill: '/skill/SKILL.md' },
  );
  assert.equal(stop0.decision, 'continue');
  assert.match(stop0.reason, /Succession is due/);

  assert.deepEqual(
    hook(
      'antigravity',
      {
        hookEventName: 'Stop',
        conversationId: sessionId,
        rootConversationId: sessionId,
        transcriptPath: fullLog,
        continuationActive: false,
        executionNum: 0,
        fullyIdle: true,
      },
      { host: f.host, skill: '/skill/SKILL.md' },
    ),
    {},
  );

  assert.deepEqual(
    hook(
      'antigravity',
      {
        hookEventName: 'SessionStart',
        conversationId: crypto.randomUUID(),
        rootConversationId: sessionId,
        transcriptPath: fullLog,
      },
      { host: f.host, skill: '/skill/SKILL.md' },
    ),
    {},
  );

  // The next prompt has flushed, but its steering metadata has not. The
  // native first invocation still distinguishes this Stop from the first one.
  const unverifiedInput = `${JSON.stringify({
    step_index: 3,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: '2026-12-07T03:06:40Z',
  })}\n`;
  for (const file of [primaryLog, fullLog]) fs.appendFileSync(file, unverifiedInput);
  const rootEvent = { conversationId: sessionId, rootConversationId: sessionId, transcriptPath: fullLog };
  const options = { host: f.host, skill: '/skill/SKILL.md' };
  const pre = hook(
    'antigravity',
    { ...rootEvent, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 4 },
    options,
  );
  assert.match(pre.injectSteps?.[0]?.systemMessage?.systemMessage ?? '', /observation is unverified/);
  const laterStop = {
    ...rootEvent,
    hookEventName: 'Stop',
    continuationActive: false,
    executionNum: 0,
    fullyIdle: true,
  };
  const continued = hook('antigravity', laterStop, options);
  assert.equal(continued.decision, 'continue');
  assert.match(continued.reason, /observation is unverified/);
  assert.deepEqual(hook('antigravity', laterStop, options), {});
  assert.equal(report(readChain(chain.root)).countsReport.turns.count, 2);
});

test('antigravity PreInvocation delivers explicit observation reminders before prompt flush and after a newly due checkpoint while suppressing overlap', () => {
  const f = fixture();
  const sessionId = '9d0a1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b';
  const appData = path.join(f.host.home, '.gemini', 'antigravity-cli');
  const logsDir = path.join(appData, 'brain', sessionId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  writeAntigravityRegistry(appData, [[sessionId, '', 0]]);
  writeAntigravitySteeringMetadata(appData, sessionId, [{ step_index: 0, created_at: '2026-12-07T03:10:01Z' }]);
  const primaryLog = path.join(logsDir, 'transcript.jsonl');
  const fullLog = path.join(logsDir, 'transcript_full.jsonl');
  const initialRecords = [
    {
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-07T03:10:01Z',
    },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE' },
    { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE' },
  ];
  const encoded = initialRecords.map(JSON.stringify).join('\n') + '\n';
  fs.writeFileSync(primaryLog, encoded);
  fs.writeFileSync(fullLog, encoded);

  const caller = { engine: 'antigravity', session: sessionId, log: primaryLog };
  const chain = initialize({
    caller,
    workspace: f.workspace,
    task: 'Antigravity PreInvocation transitions',
    turns: 5,
    compactions: 1,
    host: f.host,
  });
  const rootEvent = { conversationId: sessionId, rootConversationId: sessionId, transcriptPath: fullLog };
  const options = { host: f.host, skill: '/skill/SKILL.md' };

  const pre1 = hook(
    'antigravity',
    { ...rootEvent, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 1 },
    options,
  );
  assert.match(pre1.injectSteps?.[0]?.systemMessage?.systemMessage ?? '', /0\/1 compactions, 1\/5 turns/);

  // A corroborated fresh first invocation arrives before the new prompt flushes
  // to transcript.jsonl (lastStep is still 2, initialNumSteps is 3).
  const preFlush = hook(
    'antigravity',
    { ...rootEvent, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 3 },
    options,
  );
  assert.match(preFlush.injectSteps?.[0]?.systemMessage?.systemMessage ?? '', /Run the helper observe check/);
  assert.equal(report(readChain(chain.root)).countsReport.turns.count, 1);
  assert.deepEqual(
    hook(
      'antigravity',
      { ...rootEvent, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 3 },
      options,
    ),
    {},
  );
  assert.deepEqual(
    hook(
      'antigravity',
      { ...rootEvent, hookEventName: 'PreInvocation', invocationNum: 1, initialNumSteps: 4 },
      options,
    ),
    {},
  );

  // A completed compaction makes the chain due without adding a new turn.
  // A later model record has already flushed when this hook reads the log.
  const checkpoint = `${JSON.stringify({
    step_index: 3,
    source: 'SYSTEM',
    type: 'CHECKPOINT',
    status: 'DONE',
    created_at: '2026-12-07T03:11:00Z',
  })}\n`;
  const modelRecord = `${JSON.stringify({
    step_index: 4,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
  })}\n`;
  for (const file of [primaryLog, fullLog]) fs.appendFileSync(file, checkpoint + modelRecord);

  const preDueCompaction = hook(
    'antigravity',
    { ...rootEvent, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 4 },
    options,
  );
  assert.match(
    preDueCompaction.injectSteps?.[0]?.systemMessage?.systemMessage ?? '',
    /1\/1 compactions, 1\/5 turns.*Succession is due/,
  );
  assert.deepEqual(
    hook(
      'antigravity',
      { ...rootEvent, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 4 },
      options,
    ),
    {},
  );
  assert.equal(report(readChain(chain.root)).countsReport.compactions.count, 1);
  assert.equal(report(readChain(chain.root)).countsReport.turns.count, 1);
});

test('antigravity hook suppresses Stop continuation and writes no stale state when the chain settles before lock acquisition', (t) => {
  const f = fixture();
  const sessionId = 'e10a1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2e';
  const appData = path.join(f.host.home, '.gemini', 'antigravity-cli');
  const logsDir = path.join(appData, 'brain', sessionId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  writeAntigravityRegistry(appData, [[sessionId, '', 0]]);
  writeAntigravitySteeringMetadata(appData, sessionId, [{ step_index: 0, created_at: '2026-12-07T03:15:01Z' }]);
  const primaryLog = path.join(logsDir, 'transcript.jsonl');
  const fullLog = path.join(logsDir, 'transcript_full.jsonl');
  const encoded = `${JSON.stringify({
    step_index: 0,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: '2026-12-07T03:15:01Z',
  })}\n`;
  fs.writeFileSync(primaryLog, encoded);
  fs.writeFileSync(fullLog, encoded);

  const caller = { engine: 'antigravity', session: sessionId, log: primaryLog };
  const chain = initialize({ caller, workspace: f.workspace, task: 'Settlement overlap', turns: 1, host: f.host });
  const lockFile = path.join(chain.root, '.lock');
  const stateFile = path.join(chain.root, 'state.json');
  const origOpen = fs.openSync;
  let settledDuringOverlap = false;
  let settledBytes = null;
  t.mock.method(fs, 'openSync', (target, ...options) => {
    if (!settledDuringOverlap && String(target) === lockFile) {
      settledDuringOverlap = true;
      update(chain.root, caller, 'complete', {}, f.host);
      settledBytes = fs.readFileSync(stateFile, 'utf8');
    }
    return origOpen(target, ...options);
  });

  const stop = hook(
    'antigravity',
    {
      hookEventName: 'Stop',
      conversationId: sessionId,
      rootConversationId: sessionId,
      transcriptPath: fullLog,
      continuationActive: false,
      executionNum: 0,
      fullyIdle: true,
    },
    { host: f.host, skill: '/skill/SKILL.md' },
  );
  assert.equal(settledDuringOverlap, true);
  assert.deepEqual(stop, {});
  assert.equal(readChain(chain.root).status, 'complete');
  assert.equal(fs.readFileSync(stateFile, 'utf8'), settledBytes);
});

test('antigravity legacy v1 delivery history stays readable and conservative until a later boundary is corroborated', () => {
  const f = fixture();
  const sessionId = 'f20a1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2f';
  const appData = path.join(f.host.home, '.gemini', 'antigravity-cli');
  const logsDir = path.join(appData, 'brain', sessionId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  writeAntigravityRegistry(appData, [[sessionId, '', 0]]);
  writeAntigravitySteeringMetadata(appData, sessionId, [
    { step_index: 0, created_at: '2026-12-07T03:20:01Z' },
    { step_index: 2, created_at: '2026-12-07T03:20:20Z' },
  ]);
  const primaryLog = path.join(logsDir, 'transcript.jsonl');
  const fullLog = path.join(logsDir, 'transcript_full.jsonl');
  const encoded =
    [
      {
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-07T03:20:01Z',
      },
      { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE' },
      {
        step_index: 2,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-07T03:20:20Z',
      },
    ]
      .map(JSON.stringify)
      .join('\n') + '\n';
  fs.writeFileSync(primaryLog, encoded);
  fs.writeFileSync(fullLog, encoded);

  const caller = { engine: 'antigravity', session: sessionId, log: primaryLog };
  const chain = initialize({ caller, workspace: f.workspace, task: 'Legacy v1 delivery', turns: 2, host: f.host });
  const stateFile = path.join(chain.root, 'state.json');
  const legacy = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  legacy.antigravityHookDelivery = {
    [sessionId]: { invocationStepCount: 3, remindedTurn: 2, continuedTurn: 2 },
  };
  fs.writeFileSync(stateFile, `${JSON.stringify(legacy, null, 2)}\n`);
  assert.deepEqual(readChain(chain.root).antigravityHookDelivery[sessionId], {
    invocationStepCount: 3,
    remindedTurn: 2,
    continuedTurn: 2,
  });

  const rootEvent = { conversationId: sessionId, rootConversationId: sessionId, transcriptPath: fullLog };
  const options = { host: f.host, skill: '/skill/SKILL.md' };
  const stopEvent = {
    ...rootEvent,
    hookEventName: 'Stop',
    continuationActive: false,
    executionNum: 0,
    fullyIdle: true,
  };
  assert.deepEqual(hook('antigravity', stopEvent, options), {});

  // Unverified input without a corroborated fresh first invocation stays suppressed.
  const unverifiedInput = `${JSON.stringify({
    step_index: 3,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: '2026-12-07T03:20:40Z',
  })}\n`;
  for (const file of [primaryLog, fullLog]) fs.appendFileSync(file, unverifiedInput);
  assert.deepEqual(hook('antigravity', stopEvent, options), {});

  // A corroborated fresh first invocation migrates the legacy boundary and allows one Stop.
  const pre = hook(
    'antigravity',
    { ...rootEvent, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 4 },
    options,
  );
  assert.match(pre.injectSteps?.[0]?.systemMessage?.systemMessage ?? '', /observation is unverified/);
  const continued = hook('antigravity', stopEvent, options);
  assert.equal(continued.decision, 'continue');
  assert.deepEqual(hook('antigravity', stopEvent, options), {});
  assert.equal(report(readChain(chain.root)).countsReport.turns.count, 2);
});

function antigravityRoot(f, { version = '1.5.25', inputs = [0, 2] } = {}) {
  const sessionId = crypto.randomUUID();
  const appData = path.join(f.host.home, '.gemini', 'antigravity-cli');
  const logsDir = path.join(appData, 'brain', sessionId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  writeAntigravityRegistry(appData, [[sessionId, '', 0]]);
  const at = (step) => new Date(Date.parse('2026-12-07T04:00:00Z') + step * 10_000).toISOString();
  const steps = inputs.map((step_index) => ({ step_index, created_at: at(step_index) }));
  const metadata = writeAntigravitySteeringMetadata(appData, sessionId, steps, { version });
  const records = inputs.flatMap((step_index) => [
    {
      step_index,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: at(step_index),
      content: `<USER_REQUEST>\nRequest ${step_index}.\n</USER_REQUEST>`,
    },
    { step_index: step_index + 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE' },
  ]);
  const primaryLog = path.join(logsDir, 'transcript.jsonl');
  const fullLog = path.join(logsDir, 'transcript_full.jsonl');
  const encoded = records.map((record) => JSON.stringify(record)).join('\n') + '\n';
  fs.writeFileSync(primaryLog, encoded);
  fs.writeFileSync(fullLog, encoded);
  const event = { conversationId: sessionId, rootConversationId: sessionId, transcriptPath: fullLog };
  return { sessionId, appData, primaryLog, fullLog, event, at, ...metadata };
}

test('antigravity registers a fresh root and delivers its first PreInvocation reminder when the producer version is unverified', () => {
  const f = fixture();
  const root = antigravityRoot(f, { version: '9.9.9' });
  const options = { host: f.host, skill: '/skill/SKILL.md' };
  const caller = currentSession({ engine: 'antigravity', session: root.sessionId, log: root.primaryLog, host: f.host });
  const chain = initialize({ caller, workspace: f.workspace, task: 'Unverified producer', turns: 2, host: f.host });
  assert.equal(lookup('antigravity', root.sessionId, f.host).id, chain.id);

  const counts = report(readChain(chain.root)).countsReport;
  assert.equal(counts.turns.count, 0);
  assert.match(counts.turns.unverified, /producer version '9\.9\.9' is not in verified versions/);
  assert.equal(counts.due, false);

  const pre = hook(
    'antigravity',
    { ...root.event, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 4 },
    options,
  );
  const message = pre.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
  assert.match(message, new RegExp(`Succession ${chain.id}`));
  assert.match(message, /turn observation is unverified/);
  assert.doesNotMatch(message, /Succession is due/);
});

test('antigravity unverified Stop continues once before PreInvocation and once after a corroborated resumed PreInvocation without establishing due status', () => {
  const f = fixture();
  const root = antigravityRoot(f, { version: '9.9.9' });
  const options = { host: f.host, skill: '/skill/SKILL.md' };
  const caller = currentSession({ engine: 'antigravity', session: root.sessionId, log: root.primaryLog, host: f.host });
  const chain = initialize({ caller, workspace: f.workspace, task: 'Unverified Stop policy', turns: 2, host: f.host });
  const stopEvent = {
    ...root.event,
    hookEventName: 'Stop',
    continuationActive: false,
    executionNum: 0,
    fullyIdle: true,
  };

  const firstStop = hook('antigravity', stopEvent, options);
  assert.equal(firstStop.decision, 'continue');
  assert.match(firstStop.reason, /turn observation is unverified/);
  assert.match(firstStop.reason, /establishes no due status and authorizes no transfer/);
  assert.doesNotMatch(firstStop.reason, /Succession is due/);
  assert.deepEqual(hook('antigravity', stopEvent, options), {});
  assert.equal(report(readChain(chain.root)).countsReport.due, false);

  const resumedPre = hook(
    'antigravity',
    { ...root.event, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 4 },
    options,
  );
  assert.match(resumedPre.injectSteps?.[0]?.systemMessage?.systemMessage ?? '', /turn observation is unverified/);
  assert.deepEqual(
    hook(
      'antigravity',
      { ...root.event, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 4 },
      options,
    ),
    {},
  );

  const secondStop = hook('antigravity', stopEvent, options);
  assert.equal(secondStop.decision, 'continue');
  assert.match(secondStop.reason, /turn observation is unverified/);
  assert.doesNotMatch(secondStop.reason, /Succession is due/);
  assert.deepEqual(hook('antigravity', stopEvent, options), {});
  assert.equal(report(readChain(chain.root)).countsReport.due, false);
});

test('antigravity CLI keeps an established turn count across loss and recovery of steering verification', () => {
  const f = fixture();
  const root = antigravityRoot(f, { inputs: [0, 2] });
  const env = { ...process.env, HOME: f.host.home };
  const run = (args, input) => {
    const r = spawnSync(process.execPath, [helper, ...args], { encoding: 'utf8', env, input });
    return { status: r.status, stderr: r.stderr, json: r.stdout.trim() ? JSON.parse(r.stdout) : null };
  };
  const id = ['--engine', 'antigravity', '--session', root.sessionId];
  const init = run([
    'init',
    ...id,
    '--log',
    root.primaryLog,
    '--workspace',
    f.workspace,
    '--task',
    'CLI loss',
    '--turns',
    '3',
  ]);
  assert.equal(init.status, 0, init.stderr);
  const chainRoot = init.json.root;
  assert.equal(init.json.countsReport.turns.count, 2);
  assert.equal(init.json.countsReport.turns.unverified, undefined);

  // A third prompt arrives, then the private conversation database is unavailable.
  const third = { step_index: 4, created_at: root.at(4) };
  writeAntigravitySteeringMetadata(root.appData, root.sessionId, [
    { step_index: 0, created_at: root.at(0) },
    { step_index: 2, created_at: root.at(2) },
    third,
  ]);
  const record = `${JSON.stringify({ ...third, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>\nRequest 4.\n</USER_REQUEST>' })}\n`;
  for (const file of [root.primaryLog, root.fullLog]) fs.appendFileSync(file, record);
  const hidden = `${root.dbFile}.hidden`;
  fs.renameSync(root.dbFile, hidden);

  const lost = run(['observe', '--root', chainRoot, ...id]);
  assert.equal(lost.status, 0, lost.stderr);
  assert.equal(lost.json.countsReport.turns.count, 2);
  assert.match(lost.json.countsReport.turns.unverified, /conversation metadata database .* is unavailable/);
  assert.equal(lost.json.countsReport.due, false);
  const status = run(['status', '--root', chainRoot]);
  assert.match(status.json.countsReport.turns.unverified, /unavailable/);
  const pre = run(
    ['hook', '--engine', 'antigravity'],
    JSON.stringify({ ...root.event, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 6 }),
  );
  assert.equal(pre.status, 0, pre.stderr);
  assert.match(
    pre.json.injectSteps[0].systemMessage.systemMessage,
    /2\/3 established turns \(turn observation is unverified: .*unavailable/,
  );
  const show = spawnSync(
    process.execPath,
    [
      path.join(path.dirname(helper), 'succession.mjs'),
      'show',
      '--counts',
      init.json.counts,
      '--compaction-threshold',
      '3',
      '--turn-threshold',
      '3',
    ],
    { encoding: 'utf8', env },
  );
  assert.equal(show.status, 0, show.stderr);
  assert.match(JSON.parse(show.stdout).turns.unverified, /unavailable/);

  fs.renameSync(hidden, root.dbFile);
  const recovered = run(['observe', '--root', chainRoot, ...id]);
  assert.equal(recovered.status, 3, recovered.stderr);
  assert.equal(recovered.json.countsReport.turns.count, 3);
  assert.equal(recovered.json.countsReport.turns.unverified, undefined);
  assert.equal(recovered.json.countsReport.due, true);
  assert.equal(run(['observe', '--root', chainRoot, ...id]).json.countsReport.turns.count, 3);
});

test('antigravity keeps established-count due reminders, CLI exit 3, one Stop continuation, and quiet replay when verification is lost at threshold', () => {
  const f = fixture();
  const root = antigravityRoot(f, { inputs: [0, 2] });
  const env = { ...process.env, HOME: f.host.home };
  const run = (args, input) => {
    const r = spawnSync(process.execPath, [helper, ...args], { encoding: 'utf8', env, input });
    return { status: r.status, stderr: r.stderr, json: r.stdout.trim() ? JSON.parse(r.stdout) : null };
  };
  const id = ['--engine', 'antigravity', '--session', root.sessionId];
  const init = run([
    'init',
    ...id,
    '--log',
    root.primaryLog,
    '--workspace',
    f.workspace,
    '--task',
    'Due at outage',
    '--turns',
    '2',
  ]);
  assert.equal(init.status, 3, init.stderr);
  const chainRoot = init.json.root;
  assert.equal(init.json.countsReport.due, true);
  assert.equal(init.json.countsReport.turns.count, 2);
  assert.equal(init.json.countsReport.turns.unverified, undefined);
  const turnIds = () => JSON.parse(fs.readFileSync(init.json.counts, 'utf8')).sessions[0].turns.ids;
  const established = turnIds();
  assert.equal(established.length, 2);

  // A third prompt arrives, then the private conversation database is unavailable.
  const third = { step_index: 4, created_at: root.at(4) };
  const record = `${JSON.stringify({ ...third, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>\nRequest 4.\n</USER_REQUEST>' })}\n`;
  for (const file of [root.primaryLog, root.fullLog]) fs.appendFileSync(file, record);
  fs.renameSync(root.dbFile, `${root.dbFile}.hidden`);

  const lost = run(['observe', '--root', chainRoot, ...id]);
  assert.equal(lost.status, 3, lost.stderr);
  assert.equal(lost.json.countsReport.due, true);
  assert.deepEqual(lost.json.countsReport.reasons, ['turns 2 of 2']);
  assert.equal(lost.json.countsReport.turns.count, 2);
  assert.equal(lost.json.countsReport.turns.verified, false);
  assert.match(lost.json.countsReport.turns.unverified, /conversation metadata database .* is unavailable/);
  assert.deepEqual(turnIds(), established);

  const established2of2 = /2\/2 established turns \(turn observation is unverified: .*unavailable/;
  const pre = run(
    ['hook', '--engine', 'antigravity'],
    JSON.stringify({ ...root.event, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 6 }),
  );
  assert.equal(pre.status, 0, pre.stderr);
  const reminder = pre.json.injectSteps[0].systemMessage.systemMessage;
  assert.match(reminder, established2of2);
  assert.match(reminder, /Succession is due from established counts\./);

  const stopInput = JSON.stringify({
    ...root.event,
    hookEventName: 'Stop',
    continuationActive: false,
    executionNum: 0,
    fullyIdle: true,
  });
  const stop = run(['hook', '--engine', 'antigravity'], stopInput);
  assert.equal(stop.status, 0, stop.stderr);
  assert.equal(stop.json.decision, 'continue');
  assert.match(stop.json.reason, established2of2);
  assert.match(stop.json.reason, /Succession is due from established counts\./);
  const replay = run(['hook', '--engine', 'antigravity'], stopInput);
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(replay.json, {});
  assert.deepEqual(turnIds(), established);
});

test('antigravity with an unverified producer still refuses failed identity, invalid source and wrong roots, and keeps unregistered roots quiet', () => {
  const options = (f) => ({ host: f.host, skill: '/skill/SKILL.md' });
  const start = (f, root) =>
    initialize({
      caller: { engine: 'antigravity', session: root.sessionId, log: root.primaryLog },
      workspace: f.workspace,
      task: 'Unverified refusal',
      host: f.host,
    });

  // An unregistered root stays quiet.
  const quiet = fixture();
  const unregistered = antigravityRoot(quiet, { version: '9.9.9' });
  for (const hookEventName of ['SessionStart', 'PreInvocation', 'Stop'])
    assert.deepEqual(
      hook(
        'antigravity',
        {
          ...unregistered.event,
          hookEventName,
          invocationNum: 0,
          initialNumSteps: 4,
          executionNum: 0,
          continuationActive: false,
          fullyIdle: true,
        },
        options(quiet),
      ),
      {},
    );

  // A native child conversation and a missing registry row are not roots.
  for (const row of [(id) => [id, crypto.randomUUID(), 1], () => [crypto.randomUUID(), '', 0]]) {
    const f = fixture();
    const root = antigravityRoot(f, { version: '9.9.9' });
    fs.unlinkSync(path.join(root.appData, 'conversation_summaries.db'));
    writeAntigravityRegistry(root.appData, [row(root.sessionId)]);
    assert.throws(
      () => currentSession({ engine: 'antigravity', session: root.sessionId, log: root.primaryLog, host: f.host }),
      /cannot establish/,
    );
    assert.throws(() => start(f, root), /sub-agent|cannot corroborate root identity/);
    assert.equal(lookup('antigravity', root.sessionId, f.host), null);
  }

  // A partial transcript record is invalid source evidence.
  const partial = fixture();
  const cut = antigravityRoot(partial, { version: '9.9.9' });
  fs.appendFileSync(cut.primaryLog, '{"step_index": 4, "source": "USER_EXPLICIT"');
  assert.throws(() => start(partial, cut), /unterminated final fragment/);
  assert.equal(lookup('antigravity', cut.sessionId, partial.host), null);

  // A registered root's hook with another conversation's transcript reports the blocker.
  const f = fixture();
  const root = antigravityRoot(f, { version: '9.9.9' });
  const other = antigravityRoot(f, { version: '9.9.9' });
  const chain = start(f, root);
  const pre = hook(
    'antigravity',
    {
      ...root.event,
      transcriptPath: other.fullLog,
      hookEventName: 'PreInvocation',
      invocationNum: 0,
      initialNumSteps: 4,
    },
    options(f),
  );
  assert.match(
    pre.injectSteps[0].systemMessage.systemMessage,
    /Succession observation is unverified: hook transcript differs .* report the blocker/,
  );
  assert.equal(report(readChain(chain.root)).countsReport.turns.count, 0);
});

test('antigravity decodeHookEvent enforces identifier, root-before-event, and Stop fullyIdle guards', () => {
  const rootId = 'root-conv';
  const childId = 'child-conv';
  const unsupportedEvent = 'UnknownEvent';
  const transcriptPath = '/tmp/antigravity/transcript_full.jsonl';

  assert.equal(
    decodeHookEvent('antigravity', {
      conversationId: childId,
      rootConversationId: rootId,
      hookEventName: 'SessionStart',
      transcriptPath,
    }),
    null,
  );

  assert.equal(
    decodeHookEvent('antigravity', {
      conversationId: childId,
      rootConversationId: rootId,
      hookEventName: unsupportedEvent,
      transcriptPath,
    }),
    null,
  );

  assert.throws(
    () =>
      decodeHookEvent('antigravity', {
        conversationId: rootId,
        rootConversationId: rootId,
        hookEventName: unsupportedEvent,
        transcriptPath,
      }),
    /unsupported hook event UnknownEvent$/,
  );

  for (const invalidInput of [
    { rootConversationId: rootId, hookEventName: 'SessionStart' },
    { conversationId: '   ', rootConversationId: rootId, hookEventName: 'SessionStart' },
    null,
    [],
  ]) {
    assert.throws(() => decodeHookEvent('antigravity', invalidInput), /Antigravity hook input needs conversationId/);
  }

  const stopBase = {
    conversationId: rootId,
    rootConversationId: rootId,
    hookEventName: 'Stop',
    transcriptPath,
    executionNum: 0,
    continuationActive: false,
  };
  assert.equal(decodeHookEvent('antigravity', { ...stopBase, fullyIdle: false }), null);

  const normalizedStop = decodeHookEvent('antigravity', { ...stopBase, fullyIdle: true });
  assert.equal(normalizedStop?.name, 'Stop');
  assert.equal(normalizedStop?.session, rootId);
  assert.equal(normalizedStop?.transcript, transcriptPath);
  assert.equal(normalizedStop?.persistent, true);
  assert.deepEqual(normalizedStop?.output('handoff due', true), {
    decision: 'continue',
    reason: 'handoff due',
  });
  assert.deepEqual(normalizedStop?.output('handoff due', false), {});
});
