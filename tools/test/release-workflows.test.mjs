// Local unit and CLI controls for the PR release-parity gate and pre-publication
// GitHub Release state / tag-target verification.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { archiveReleaseUrl } from '../lib/plugin-archive-format.mjs';
import { buildPluginArchiveBytes, updateArchiveCatalogs } from '../lib/plugin-archive.mjs';
import { generatePluginPayload, PAYLOAD_PARTS } from '../lib/plugin-payload.mjs';
import { checkReleasePr, checkReleaseState, MAX_ARCHIVE_DOWNLOAD_BYTES } from '../lib/release-workflows.mjs';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'peer release wf é-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function makeFixture(name) {
  const dir = path.join(scratch, name);
  for (const part of PAYLOAD_PARTS) {
    fs.cpSync(path.join(root, part), path.join(dir, part), {
      recursive: true,
      filter: (file) => !file.split(path.sep).includes('node_modules') || file.includes(`${path.sep}vendor${path.sep}`),
    });
  }
  for (const catalog of [
    '.agents/plugins/marketplace.json',
    '.antigravity-plugin/marketplace.json',
    '.claude-plugin/marketplace.json',
  ]) {
    const dest = path.join(dir, catalog);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(root, catalog), dest);
  }
  // The synthetic hosted release and base history in these tests start at v0.1.0.
  for (const engine of ['antigravity', 'claude']) {
    const file = path.join(dir, `.${engine}-plugin`, 'plugin.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...manifest, version: '0.1.0' }) + '\n');
  }
  generatePluginPayload(dir);
  updateArchiveCatalogs({ sourceRoot: dir, out: sink().out });
  return dir;
}

function sink() {
  const infos = [];
  const errors = [];
  return {
    infos,
    errors,
    out: { info: (line) => infos.push(line), error: (line) => errors.push(line) },
  };
}

function httpResponse(statusCode, payload) {
  return {
    status: statusCode >= 200 && statusCode < 300 ? 0 : 1,
    stdout: `HTTP/2.0 ${statusCode}\r\ncontent-type: application/json\r\n\r\n${JSON.stringify(payload)}\n`,
    stderr: statusCode >= 400 ? `gh: HTTP ${statusCode}` : '',
    error: null,
  };
}

test('checkReleasePr fails closed on git diff errors, skips only on clean empty diff, and propagates parity failures', () => {
  const dir = makeFixture('pr-diff');
  const baseSha = '1'.repeat(40);

  // Comparison failure must NEVER become a skip.
  const diffFail = sink();
  let parityCalled = false;
  const okFail = checkReleasePr({
    sourceRoot: dir,
    baseSha,
    runGit: () => ({ status: 128, stdout: '', stderr: 'fatal: bad revision', error: null }),
    checkParity: () => {
      parityCalled = true;
      return true;
    },
    out: diffFail.out,
  });
  assert.equal(okFail, false);
  assert.equal(parityCalled, false);
  assert.match(diffFail.errors[0], /git diff failed: fatal: bad revision/);

  // Clean empty diff skips parity cleanly without calling GitHub.
  const cleanSkip = sink();
  let ghCalls = 0;
  const okSkip = checkReleasePr({
    sourceRoot: dir,
    baseSha,
    runGit: () => ({ status: 0, stdout: '', stderr: '', error: null }),
    runGh: () => {
      ghCalls += 1;
      return httpResponse(404, { message: 'Not Found', status: '404' });
    },
    checkParity: () => {
      parityCalled = true;
      return true;
    },
    out: cleanSkip.out,
  });
  assert.equal(okSkip, true);
  assert.equal(parityCalled, false);
  assert.equal(ghCalls, 0, 'ordinary PR skip must not call GitHub API');
  assert.match(cleanSkip.infos[0], /skipping release parity/);

  // Release path changed -> propagates parity failure after confirmed hosted absence.
  const parityFail = sink();
  const okParityFail = checkReleasePr({
    sourceRoot: dir,
    baseSha,
    runGit: (args) => {
      if (args[0] === 'diff')
        return { status: 0, stdout: '.antigravity-plugin/plugin.json\n', stderr: '', error: null };
      if (args[0] === 'ls-tree') return { status: 0, stdout: '', stderr: '', error: null };
      throw new Error(`unexpected git call: ${args.join(' ')}`);
    },
    runGh: () => httpResponse(404, { message: 'Not Found', status: '404' }),
    checkParity: ({ out }) => {
      out.error('FAIL    release parity: mismatch');
      return false;
    },
    out: parityFail.out,
  });
  assert.equal(okParityFail, false);
  assert.match(parityFail.errors[0], /mismatch/);
});

test('checkReleasePr covers bootstrap, unchanged pins, rejected URL reuse with changed digest, hosted release asset checks, and pinned new versions', () => {
  const dir = makeFixture('pr-reuse');
  const baseSha = '2'.repeat(40);
  const agyCatalogPath = path.join(dir, '.antigravity-plugin', 'marketplace.json');
  const claudeCatalogPath = path.join(dir, '.claude-plugin', 'marketplace.json');
  const initialAgy = fs.readFileSync(agyCatalogPath, 'utf8');
  const initialClaude = fs.readFileSync(claudeCatalogPath, 'utf8');
  const initialSha = JSON.parse(initialAgy).plugins[0].source.sha256;
  const absentRelease = () => httpResponse(404, { message: 'Not Found', status: '404' });

  // 1. Bootstrap: antigravity catalog absent at base, claude catalog used legacy local string source.
  const bootstrap = sink();
  const legacyClaude = JSON.stringify({
    name: 'peer',
    owner: { name: 'Corrabora' },
    plugins: [{ name: 'peer', source: './plugins/peer' }],
  });
  const okBootstrap = checkReleasePr({
    sourceRoot: dir,
    baseSha,
    runGit: (args) => {
      if (args[0] === 'diff') {
        return {
          status: 0,
          stdout: '.antigravity-plugin/marketplace.json\n.claude-plugin/marketplace.json\n',
          stderr: '',
          error: null,
        };
      }
      if (args[0] === 'ls-tree') {
        const target = args.at(-1);
        return {
          status: 0,
          stdout: target === '.claude-plugin/marketplace.json' ? `${target}\n` : '',
          stderr: '',
          error: null,
        };
      }
      if (args[0] === 'show' && args[1] === `${baseSha}:.claude-plugin/marketplace.json`) {
        return { status: 0, stdout: legacyClaude, stderr: '', error: null };
      }
      throw new Error(`unexpected git call: ${args.join(' ')}`);
    },
    runGh: absentRelease,
    out: bootstrap.out,
  });
  assert.equal(okBootstrap, true, bootstrap.errors.join('\n'));

  // 2. Unchanged pins: base and head carry identical URL + sha256 matching current build and hosted asset digest.
  const unchanged = sink();
  const okUnchanged = checkReleasePr({
    sourceRoot: dir,
    baseSha,
    runGit: (args) => {
      if (args[0] === 'diff')
        return { status: 0, stdout: '.claude-plugin/marketplace.json\n', stderr: '', error: null };
      if (args[0] === 'ls-tree') return { status: 0, stdout: `${args.at(-1)}\n`, stderr: '', error: null };
      if (args[0] === 'show') {
        return {
          status: 0,
          stdout: args[1].includes('.antigravity-plugin') ? initialAgy : initialClaude,
          stderr: '',
          error: null,
        };
      }
      throw new Error(`unexpected git call: ${args.join(' ')}`);
    },
    runGh: () =>
      httpResponse(200, {
        tag_name: 'v0.1.0',
        assets: [{ id: 101, name: 'peer-v0.1.0.zip', digest: `sha256:${initialSha}` }],
      }),
    out: unchanged.out,
  });
  assert.equal(okUnchanged, true, unchanged.errors.join('\n'));

  // 3. Rejected immediate-base reuse: edit payload and update catalogs to new digest at the SAME v0.1.0 URL.
  fs.appendFileSync(path.join(dir, 'README.md'), '\nPayload change without version bump.\n');
  generatePluginPayload(dir);
  const mutatedV01 = updateArchiveCatalogs({ sourceRoot: dir, out: sink().out });

  const reused = sink();
  const okReused = checkReleasePr({
    sourceRoot: dir,
    baseSha,
    runGit: (args) => {
      if (args[0] === 'diff') {
        return {
          status: 0,
          stdout: '.antigravity-plugin/marketplace.json\n.claude-plugin/marketplace.json\n',
          stderr: '',
          error: null,
        };
      }
      if (args[0] === 'ls-tree') return { status: 0, stdout: `${args.at(-1)}\n`, stderr: '', error: null };
      if (args[0] === 'show') {
        return {
          status: 0,
          stdout: args[1].includes('.antigravity-plugin') ? initialAgy : initialClaude,
          stderr: '',
          error: null,
        };
      }
      throw new Error(`unexpected git call: ${args.join(' ')}`);
    },
    runGh: absentRelease,
    out: reused.out,
  });
  assert.equal(okReused, false, 'changed sha256 at existing URL must be rejected even when catalogs match local build');
  assert.match(reused.errors[0], /reusing existing release URL/);

  // 4. Older published release conflict fixture: immediate base is at v0.2.0, while incoming PR repins
  // older published v0.1.0 to new bytes matching the local build. Hosted lookup refuses the digest mismatch.
  const baseAtV02Agy = JSON.stringify({
    name: 'peer',
    plugins: [{ name: 'peer', source: { url: archiveReleaseUrl('0.2.0'), sha256: 'e'.repeat(64) } }],
  });
  const baseAtV02Claude = JSON.stringify({
    name: 'peer',
    owner: { name: 'Corrabora' },
    plugins: [{ name: 'peer', source: { source: 'archive', url: archiveReleaseUrl('0.2.0'), sha256: 'e'.repeat(64) } }],
  });
  const olderConflictGit = (args) => {
    if (args[0] === 'diff') {
      return {
        status: 0,
        stdout: '.antigravity-plugin/marketplace.json\n.claude-plugin/marketplace.json\n',
        stderr: '',
        error: null,
      };
    }
    if (args[0] === 'ls-tree') return { status: 0, stdout: `${args.at(-1)}\n`, stderr: '', error: null };
    if (args[0] === 'show') {
      return {
        status: 0,
        stdout: args[1].includes('.antigravity-plugin') ? baseAtV02Agy : baseAtV02Claude,
        stderr: '',
        error: null,
      };
    }
    throw new Error(`unexpected git call: ${args.join(' ')}`);
  };

  const olderConflict = sink();
  const okOlderConflict = checkReleasePr({
    sourceRoot: dir,
    baseSha,
    runGit: olderConflictGit,
    runGh: () =>
      httpResponse(200, {
        tag_name: 'v0.1.0',
        assets: [{ id: 201, name: 'peer-v0.1.0.zip', digest: `sha256:${initialSha}` }],
      }),
    out: olderConflict.out,
  });
  assert.equal(okOlderConflict, false, 'older published release asset with conflicting digest must be refused');
  assert.match(
    olderConflict.errors[0],
    new RegExp(`sha256 '${initialSha}'.*refusing catalog pin '${mutatedV01.sha256}'`),
  );

  // Published release missing the expected archive asset must be refused.
  const missingAsset = sink();
  const okMissingAsset = checkReleasePr({
    sourceRoot: dir,
    baseSha,
    runGit: olderConflictGit,
    runGh: () => httpResponse(200, { tag_name: 'v0.1.0', assets: [{ id: 202, name: 'SHA256SUMS' }] }),
    out: missingAsset.out,
  });
  assert.equal(okMissingAsset, false);
  assert.match(missingAsset.errors[0], /no verifiable archive asset 'peer-v0\.1\.0\.zip'/);

  // Published release without digest metadata and failing binary download must be refused.
  const unverifiableAsset = sink();
  const okUnverifiable = checkReleasePr({
    sourceRoot: dir,
    baseSha,
    runGit: olderConflictGit,
    runGh: () => httpResponse(200, { tag_name: 'v0.1.0', assets: [{ id: 203, name: 'peer-v0.1.0.zip' }] }),
    runGhBytes: () => ({ status: 1, stdout: Buffer.alloc(0), stderr: 'HTTP 502', error: null }),
    out: unverifiableAsset.out,
  });
  assert.equal(okUnverifiable, false);
  assert.match(unverifiableAsset.errors[0], /unable to verify published release v0\.1\.0 asset/);

  // Indeterminate hosted lookup (HTTP 500 / network error) must fail closed.
  for (const response of [
    httpResponse(500, { message: 'Internal Server Error' }),
    { status: 1, stdout: '', stderr: 'dial tcp: no such host', error: null },
  ]) {
    const indeterminate = sink();
    const okIndeterminate = checkReleasePr({
      sourceRoot: dir,
      baseSha,
      runGit: olderConflictGit,
      runGh: () => response,
      out: indeterminate.out,
    });
    assert.equal(okIndeterminate, false);
    assert.match(indeterminate.errors[0], /GitHub API/);
  }

  // 5. Correctly pinned new version: bump manifests to 0.2.0, regenerate payload and catalogs (confirmed absent on GitHub).
  for (const manifestRel of ['.antigravity-plugin/plugin.json', '.claude-plugin/plugin.json']) {
    const file = path.join(dir, manifestRel);
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    parsed.version = '0.2.0';
    fs.writeFileSync(file, `${JSON.stringify(parsed, null, 2)}\n`);
  }
  generatePluginPayload(dir);
  const v02 = updateArchiveCatalogs({ sourceRoot: dir, out: sink().out });
  assert.equal(v02.url, archiveReleaseUrl('0.2.0'));

  const bumped = sink();
  const okBumped = checkReleasePr({
    sourceRoot: dir,
    baseSha,
    runGit: (args) => {
      if (args[0] === 'diff') {
        return {
          status: 0,
          stdout: '.antigravity-plugin/marketplace.json\n.claude-plugin/marketplace.json\n',
          stderr: '',
          error: null,
        };
      }
      if (args[0] === 'ls-tree') return { status: 0, stdout: `${args.at(-1)}\n`, stderr: '', error: null };
      if (args[0] === 'show') {
        return {
          status: 0,
          stdout: args[1].includes('.antigravity-plugin') ? initialAgy : initialClaude,
          stderr: '',
          error: null,
        };
      }
      throw new Error(`unexpected git call: ${args.join(' ')}`);
    },
    runGh: absentRelease,
    out: bumped.out,
  });
  assert.equal(okBumped, true, bumped.errors.join('\n'));
});

test('checkReleaseState handles present, absent, lookup-failed, matching-tag recovery and conflicting-tag outcomes', () => {
  const sourceRoot = makeFixture('release-state');
  const expectedSha = 'a'.repeat(40);
  const otherSha = 'b'.repeat(40);
  const tagObjSha = 'c'.repeat(40);
  const repo = 'corrabora/peer-skills-and-workflows';

  // 1. Present release -> clean published no-op.
  const present = sink();
  const resPresent = checkReleaseState({
    sourceRoot,
    expectedSha,
    repository: repo,
    runGh: () => httpResponse(200, { tag_name: 'v0.1.0' }),
    out: present.out,
  });
  assert.deepEqual(resPresent, {
    ok: true,
    published: true,
    version: '0.1.0',
    tag: 'v0.1.0',
    assetName: 'peer-v0.1.0.zip',
    tagState: 'published',
  });

  // 2. Confirmed absent release + confirmed absent tag -> ready to publish.
  const absent = sink();
  const resAbsent = checkReleaseState({
    sourceRoot,
    expectedSha,
    repository: repo,
    runGh: () => httpResponse(404, { message: 'Not Found', status: '404' }),
    out: absent.out,
  });
  assert.deepEqual(resAbsent, {
    ok: true,
    published: false,
    version: '0.1.0',
    tag: 'v0.1.0',
    assetName: 'peer-v0.1.0.zip',
    tagState: 'absent',
  });

  // 3. Lookup failure (HTTP 500, HTTP 403, network error, or tag lookup HTTP 500) -> stop!
  for (const response of [
    httpResponse(500, { message: 'Internal Server Error' }),
    httpResponse(403, { message: 'API rate limit exceeded' }),
    { status: 1, stdout: '', stderr: 'dial tcp: lookup api.github.com: no such host', error: null },
  ]) {
    const failed = sink();
    const resFailed = checkReleaseState({
      sourceRoot,
      expectedSha,
      repository: repo,
      runGh: () => response,
      out: failed.out,
    });
    assert.equal(resFailed.ok, false);
    assert.equal(resFailed.published, null);
    assert.ok(failed.errors.length > 0);
  }

  const tagLookupFail = sink();
  const resTagFail = checkReleaseState({
    sourceRoot,
    expectedSha,
    repository: repo,
    runGh: (args) => {
      if (args[2].includes('/releases/tags/')) return httpResponse(404, { message: 'Not Found', status: '404' });
      return httpResponse(503, { message: 'Service Unavailable' });
    },
    out: tagLookupFail.out,
  });
  assert.equal(resTagFail.ok, false);
  assert.match(tagLookupFail.errors[0], /HTTP 503/);

  // 4a. Matching lightweight tag -> same-target recovery permitted.
  const matchingLight = sink();
  const resMatchLight = checkReleaseState({
    sourceRoot,
    expectedSha,
    repository: repo,
    runGh: (args) => {
      if (args[2].includes('/releases/tags/')) return httpResponse(404, { message: 'Not Found', status: '404' });
      return httpResponse(200, { ref: 'refs/tags/v0.1.0', object: { type: 'commit', sha: expectedSha } });
    },
    out: matchingLight.out,
  });
  assert.deepEqual(resMatchLight, {
    ok: true,
    published: false,
    version: '0.1.0',
    tag: 'v0.1.0',
    assetName: 'peer-v0.1.0.zip',
    tagState: 'matches-target',
  });

  // 4b. Matching annotated tag dereferencing to expectedSha -> same-target recovery permitted.
  const matchingAnnotated = sink();
  const resMatchAnnotated = checkReleaseState({
    sourceRoot,
    expectedSha,
    repository: repo,
    runGh: (args) => {
      if (args[2].includes('/releases/tags/')) return httpResponse(404, { message: 'Not Found', status: '404' });
      if (args[2].includes('/git/ref/tags/')) {
        return httpResponse(200, { ref: 'refs/tags/v0.1.0', object: { type: 'tag', sha: tagObjSha } });
      }
      if (args[2].includes(`/git/tags/${tagObjSha}`)) {
        return httpResponse(200, { sha: tagObjSha, object: { type: 'commit', sha: expectedSha } });
      }
      throw new Error(`unexpected gh call: ${args.join(' ')}`);
    },
    out: matchingAnnotated.out,
  });
  assert.deepEqual(resMatchAnnotated, {
    ok: true,
    published: false,
    version: '0.1.0',
    tag: 'v0.1.0',
    assetName: 'peer-v0.1.0.zip',
    tagState: 'matches-target',
  });

  // 5. Conflicting tag pointing at another commit -> refused.
  const conflicting = sink();
  const resConflict = checkReleaseState({
    sourceRoot,
    expectedSha,
    repository: repo,
    runGh: (args) => {
      if (args[2].includes('/releases/tags/')) return httpResponse(404, { message: 'Not Found', status: '404' });
      return httpResponse(200, { ref: 'refs/tags/v0.1.0', object: { type: 'commit', sha: otherSha } });
    },
    out: conflicting.out,
  });
  assert.equal(resConflict.ok, false);
  assert.match(conflicting.errors[0], new RegExp(`points to ${otherSha}.*expected.*${expectedSha}`));
});

test('production gh adapter handles full-size binary fallback, over-limit refusal, and rejects process errors or signals before 404 classification', (t) => {
  const dir = makeFixture('prod-gh-adapter');
  const built = buildPluginArchiveBytes(dir);
  assert.ok(built.bytes.length > 1024 * 1024, 'retained fixture ZIP exceeds Node spawnSync default 1 MiB maxBuffer');
  assert.ok(MAX_ARCHIVE_DOWNLOAD_BYTES > built.bytes.length, 'named maxBuffer admits current archive size');

  const zipPath = path.join(scratch, 'prod-fallback.zip');
  fs.writeFileSync(zipPath, built.bytes);

  const binDir = path.join(scratch, 'fake-gh-bin');
  fs.mkdirSync(binDir, { recursive: true });
  const fakeScript = path.join(binDir, 'fake-gh.mjs');
  fs.writeFileSync(
    fakeScript,
    `import fs from 'node:fs';
const mode = process.env.FAKE_GH_MODE;
const args = process.argv.slice(2);
const endpoint = args.at(-1) ?? '';
if (mode === 'completed-404') {
  process.stdout.write('HTTP/2.0 404 Not Found\\r\\ncontent-type: application/json\\r\\n\\r\\n{"message":"Not Found","status":"404"}\\n');
  process.exit(1);
}
if (mode === 'signal-404') {
  fs.writeSync(1, 'HTTP/2.0 404 Not Found\\r\\ncontent-type: application/json\\r\\n\\r\\n{"message":"Not Found","status":"404"}\\n');
  process.kill(process.pid, 'SIGTERM');
}
if (endpoint.includes('/releases/tags/')) {
  const body = JSON.stringify({ tag_name: 'v0.1.0', assets: [{ id: 501, name: 'peer-v0.1.0.zip' }] });
  process.stdout.write('HTTP/2.0 200 OK\\r\\ncontent-type: application/json\\r\\n\\r\\n' + body + '\\n');
  process.exit(0);
}
if (endpoint.includes('/releases/assets/501')) {
  if (mode === 'binary-match') {
    fs.writeSync(1, fs.readFileSync(process.env.FAKE_GH_ZIP));
    process.exit(0);
  }
  if (mode === 'binary-overlimit') {
    fs.writeSync(1, Buffer.alloc(128 * 1024, 0x41));
    process.exit(0);
  }
}
process.exit(2);
`,
  );

  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(binDir, 'gh.cmd'), `@echo off\r\n"${process.execPath}" "${fakeScript}" %*\r\n`);
  } else {
    const ghShim = path.join(binDir, 'gh');
    fs.writeFileSync(ghShim, `#!/bin/sh\nexec "${process.execPath}" "${fakeScript}" "$@"\n`);
    fs.chmodSync(ghShim, 0o755);
  }

  const baseSha = '3'.repeat(40);
  const expectedSha = 'd'.repeat(40);
  const bootstrapGit = (args) => {
    if (args[0] === 'diff') {
      return {
        status: 0,
        stdout: '.antigravity-plugin/marketplace.json\n.claude-plugin/marketplace.json\n',
        stderr: '',
        error: null,
      };
    }
    if (args[0] === 'ls-tree') return { status: 0, stdout: '', stderr: '', error: null };
    throw new Error(`unexpected git call: ${args.join(' ')}`);
  };

  // Injected process error and signal termination with parseable 404 stdout must fail closed in both callers.
  const error404 = {
    status: 1,
    signal: null,
    stdout: 'HTTP/2.0 404 Not Found\r\n\r\n{"message":"Not Found","status":"404"}\n',
    stderr: '',
    error: new Error('spawnSync gh ETIMEDOUT'),
  };
  const signal404 = {
    status: null,
    signal: 'SIGTERM',
    stdout: 'HTTP/2.0 404 Not Found\r\n\r\n{"message":"Not Found","status":"404"}\n',
    stderr: '',
    error: null,
  };
  for (const [label, response, pattern] of [
    ['process-error', error404, /process error/],
    ['signal-termination', signal404, /terminated by signal SIGTERM/],
  ]) {
    const prSink = sink();
    assert.equal(
      checkReleasePr({ sourceRoot: dir, baseSha, runGit: bootstrapGit, runGh: () => response, out: prSink.out }),
      false,
      `checkReleasePr must reject ${label} 404`,
    );
    assert.match(prSink.errors[0], pattern);

    const stateSink = sink();
    const stateResult = checkReleaseState({
      sourceRoot: dir,
      expectedSha,
      runGh: () => response,
      out: stateSink.out,
    });
    assert.equal(stateResult.ok, false, `checkReleaseState must reject ${label} 404`);
    assert.match(stateSink.errors[0], pattern);
  }

  const savedPath = process.env.PATH;
  const savedMode = process.env.FAKE_GH_MODE;
  const savedZip = process.env.FAKE_GH_ZIP;
  process.env.PATH = `${binDir}${path.delimiter}${savedPath ?? ''}`;
  process.env.FAKE_GH_ZIP = zipPath;
  try {
    // 1. Production binary runner admits full ~1.1 MiB matching ZIP without digest metadata.
    process.env.FAKE_GH_MODE = 'binary-match';
    const matchSink = sink();
    assert.equal(
      checkReleasePr({ sourceRoot: dir, baseSha, runGit: bootstrapGit, out: matchSink.out }),
      true,
      matchSink.errors.join('\n'),
    );

    // 2. Production binary runner refuses an over-limit transfer.
    process.env.FAKE_GH_MODE = 'binary-overlimit';
    const overSink = sink();
    assert.equal(
      checkReleasePr({
        sourceRoot: dir,
        baseSha,
        runGit: bootstrapGit,
        maxArchiveBytes: 64 * 1024,
        out: overSink.out,
      }),
      false,
    );
    assert.match(overSink.errors[0], /unable to verify published release v0\.1\.0 asset|exceeds/);

    // 3. Completed 404 Not Found with nonzero gh exit remains confirmed absence in both callers.
    process.env.FAKE_GH_MODE = 'completed-404';
    const pr404 = sink();
    assert.equal(
      checkReleasePr({ sourceRoot: dir, baseSha, runGit: bootstrapGit, out: pr404.out }),
      true,
      pr404.errors.join('\n'),
    );
    const state404 = sink();
    const res404 = checkReleaseState({ sourceRoot: dir, expectedSha, out: state404.out });
    assert.deepEqual(res404, {
      ok: true,
      published: false,
      version: '0.1.0',
      tag: 'v0.1.0',
      assetName: 'peer-v0.1.0.zip',
      tagState: 'absent',
    });

    // 3b. check-release-state CLI emits canonical version, tag, asset and published outputs to --github-output.
    const ghOutputFile = path.join(scratch, 'github-output.txt');
    const cliState = spawnSync(
      process.execPath,
      [path.join(dir, 'tools', 'check-release-state.mjs'), '--sha', expectedSha, '--github-output', ghOutputFile],
      { encoding: 'utf8' },
    );
    assert.equal(cliState.status, 0, cliState.stderr);
    assert.equal(
      fs.readFileSync(ghOutputFile, 'utf8'),
      'version=0.1.0\ntag=v0.1.0\nasset=peer-v0.1.0.zip\npublished=false\n',
    );

    // 4. Signal-terminated 404 is rejected before HTTP classification through real spawnSync on POSIX.
    if (process.platform !== 'win32') {
      process.env.FAKE_GH_MODE = 'signal-404';
      const prSig = sink();
      assert.equal(checkReleasePr({ sourceRoot: dir, baseSha, runGit: bootstrapGit, out: prSig.out }), false);
      assert.match(prSig.errors[0], /terminated by signal SIGTERM/);

      const stateSig = sink();
      const resSig = checkReleaseState({ sourceRoot: dir, expectedSha, out: stateSig.out });
      assert.equal(resSig.ok, false);
      assert.match(stateSig.errors[0], /terminated by signal SIGTERM/);
    } else {
      t.diagnostic('POSIX SIGTERM self-kill subprocess test skipped on win32; injected signal coverage ran above');
    }
  } finally {
    process.env.PATH = savedPath;
    if (savedMode === undefined) delete process.env.FAKE_GH_MODE;
    else process.env.FAKE_GH_MODE = savedMode;
    if (savedZip === undefined) delete process.env.FAKE_GH_ZIP;
    else process.env.FAKE_GH_ZIP = savedZip;
  }
});

test('release workflow CLIs reject missing or invalid flags with exit 2', () => {
  const badPr = spawnSync(process.execPath, [path.join(root, 'tools', 'check-release-pr.mjs')], { encoding: 'utf8' });
  assert.equal(badPr.status, 2);

  const badState = spawnSync(process.execPath, [path.join(root, 'tools', 'check-release-state.mjs')], {
    encoding: 'utf8',
  });
  assert.equal(badState.status, 2);
});
