// Deterministic release-archive packaging, structural/payload preflight,
// destination safety, canonical mode rules and fail-closed release parity.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as pluginArchive from '../lib/plugin-archive.mjs';
import {
  buildPluginArchiveBytes,
  checkReleaseParity,
  updateArchiveCatalogs,
  writePluginArchive,
} from '../lib/plugin-archive.mjs';
import { archiveFileName, archiveReleaseUrl, parseArchiveReleaseUrl } from '../lib/plugin-archive-format.mjs';
import { checkPluginPackage } from '../lib/plugin-package.mjs';
import { checkPluginPayload, generatePluginPayload, PAYLOAD_DIRECTORY, PAYLOAD_PARTS } from '../lib/plugin-payload.mjs';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'peer archive é-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const silentOut = { info() {}, error() {} };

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
  generatePluginPayload(dir);
  return dir;
}

/** Parse central-directory entries and verify local-header decompression for a ZIP buffer. */
function parseZipEntries(buffer) {
  const eocdOffset = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocdOffset >= 0, 'ZIP must carry an End of Central Directory record');
  const count = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entries = [];
  let cursor = cdOffset;
  for (let i = 0; i < count; i += 1) {
    assert.equal(buffer.readUInt32LE(cursor), 0x02014b50, 'central directory header signature');
    const method = buffer.readUInt16LE(cursor + 10);
    const dosTime = buffer.readUInt16LE(cursor + 12);
    const dosDate = buffer.readUInt16LE(cursor + 14);
    const compSize = buffer.readUInt32LE(cursor + 20);
    const uncompSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const extAttrs = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50, `local header for ${name}`);
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const bodyStart = localOffset + 30 + localNameLen + localExtraLen;
    const rawBody = buffer.subarray(bodyStart, bodyStart + compSize);
    const content = method === 8 ? zlib.inflateRawSync(rawBody) : rawBody;
    assert.equal(content.length, uncompSize, `uncompressed length for ${name}`);
    entries.push({ name, method, dosTime, dosDate, unixMode: (extAttrs >>> 16) & 0o7777, content });
  }
  return entries;
}

test('deterministic ZIP builder produces byte-identical archives with normalized headers and package-owned modes', () => {
  const first = buildPluginArchiveBytes(root);
  const second = buildPluginArchiveBytes(root);
  assert.equal(first.bytes.equals(second.bytes), true, 'repeated builds of actual tree are byte-for-byte identical');
  assert.equal(first.sha256, second.sha256);
  assert.equal(first.fileName, archiveFileName(first.version));

  const entries = parseZipEntries(first.bytes);
  assert.equal(entries[0].name, 'peer/', 'wraps payload under a single peer/ root directory');
  assert.ok(
    entries.every((entry) => entry.dosTime === 0 && entry.dosDate === 0x0021),
    'every entry uses the fixed 1980-01-01 timestamp',
  );
  const agyManifest = entries.find((entry) => entry.name === 'peer/.antigravity-plugin/plugin.json');
  assert.ok(agyManifest, 'archive includes .antigravity-plugin/plugin.json');
  assert.equal(JSON.parse(agyManifest.content.toString('utf8')).version, first.version);
  const claudeManifest = entries.find((entry) => entry.name === 'peer/.claude-plugin/plugin.json');
  assert.ok(claudeManifest, 'archive includes .claude-plugin/plugin.json');
  assert.equal(JSON.parse(claudeManifest.content.toString('utf8')).version, first.version);
  const readme = entries.find((entry) => entry.name === 'peer/README.md');
  assert.equal(readme.unixMode, 0o644, 'regular files normalize to 0644');

  // Executable-mode policy stays private to plugin-archive.mjs; independently verify
  // the bundled YAML executable path and emitted mode.
  assert.equal('ARCHIVE_EXECUTABLES' in pluginArchive, false, 'executable-mode Set must remain private');
  const yamlBinPath = 'peer/tools/vendor/node_modules/yaml/bin.mjs';
  const yamlBin = entries.find((candidate) => candidate.name === yamlBinPath);
  assert.ok(yamlBin, `archive includes bundled YAML executable ${yamlBinPath}`);
  assert.equal(yamlBin.unixMode, 0o755, 'bundled YAML executable emits 0755');
  const otherExecutableFiles = entries.filter(
    (entry) => !entry.name.endsWith('/') && entry.name !== yamlBinPath && entry.unixMode !== 0o644,
  );
  assert.deepEqual(otherExecutableFiles, [], 'all other payload files emit 0644');
});

test('checkout-mode perturbation leaves archive bytes and SHA-256 unchanged, and .gitattributes enforces LF inputs', () => {
  const dir = makeFixture('mode-perturbation');
  const baseline = buildPluginArchiveBytes(dir);

  if (process.platform !== 'win32') {
    const readme = path.join(dir, 'README.md');
    const yamlBin = path.join(dir, 'tools', 'vendor', 'node_modules', 'yaml', 'bin.mjs');
    fs.chmodSync(readme, 0o755);
    fs.chmodSync(yamlBin, 0o644);
    generatePluginPayload(dir);
  }

  const perturbed = buildPluginArchiveBytes(dir);
  assert.equal(perturbed.bytes.equals(baseline.bytes), true, 'mode perturbation must not change archive bytes');
  assert.equal(perturbed.sha256, baseline.sha256);

  const entries = parseZipEntries(perturbed.bytes);
  assert.equal(entries.find((e) => e.name === 'peer/README.md').unixMode, 0o644);
  assert.equal(entries.find((e) => e.name === 'peer/tools/vendor/node_modules/yaml/bin.mjs').unixMode, 0o755);

  const attrs = fs.readFileSync(path.join(root, '.gitattributes'), 'utf8');
  assert.match(attrs, /^plugins\/peer\/\*\*.*text\s+eol=lf/m);
  for (const source of ['README.md', 'skills/**', 'workflow/**', 'tools/**', 'docs/**']) {
    assert.ok(
      attrs.split(/\r?\n/).some((line) => line.startsWith(`${source} `) && line.includes('eol=lf')),
      `.gitattributes enforces LF checkout for ${source}`,
    );
  }
});

test('archive URL parser accepts only HTTPS GitHub Release URLs for peer-v<semver>.zip', () => {
  for (const valid of ['0.1.0', '1.2.3-rc.1', '1.2.3-0.alpha', '1.2.3-01a', '1.2.3+001', '1.2.3-rc.1+001.build.2']) {
    assert.deepEqual(parseArchiveReleaseUrl(archiveReleaseUrl(valid)), { version: valid }, `accepts valid ${valid}`);
  }
  for (const invalid of [
    '01.2.3',
    '1.02.3',
    '1.2.03',
    '1.2.3-01',
    '1.2.3-rc.01',
    '1.2.3-',
    '1.2.3-rc..1',
    '1.2.3-.rc',
    '1.2.3-rc.',
    '1.2.3+',
    '1.2.3+build..1',
    '1.2.3+.build',
    '1.2.3+build.',
  ]) {
    assert.equal(parseArchiveReleaseUrl(archiveReleaseUrl(invalid)), null, `rejects malformed semver ${invalid}`);
  }
  assert.equal(
    parseArchiveReleaseUrl(
      'http://github.com/corrabora/peer-skills-and-workflows/releases/download/v0.1.0/peer-v0.1.0.zip',
    ),
    null,
  );
  assert.equal(
    parseArchiveReleaseUrl(
      'https://github.com/corrabora/peer-skills-and-workflows/releases/download/v0.1.0/peer-v0.2.0.zip',
    ),
    null,
  );
  assert.equal(parseArchiveReleaseUrl('https://example.com/peer-v0.1.0.zip'), null);
  assert.equal(parseArchiveReleaseUrl('./plugins/peer'), null);
});

test('both writers refuse a synchronized but structurally invalid package before emitting any output', () => {
  const dir = makeFixture('synchronized-invalid');
  // Add a stray skill and regenerate payload so payload parity passes while package validation fails.
  const strayDir = path.join(dir, 'skills', 'stray-skill');
  fs.mkdirSync(strayDir, { recursive: true });
  fs.writeFileSync(path.join(strayDir, 'SKILL.md'), '---\nname: stray-skill\ndescription: invalid\n---\n');
  generatePluginPayload(dir);

  const silent = { info() {}, error() {} };
  assert.equal(checkPluginPayload({ sourceRoot: dir, out: silent }), true, 'payload is synchronized');
  assert.equal(checkPluginPackage({ sourceRoot: dir, out: silent }), false, 'package structure is invalid');

  const outZip = path.join(scratch, 'should-not-exist.zip');
  const outSums = path.join(scratch, 'should-not-exist.sums');
  assert.throws(
    () => writePluginArchive({ sourceRoot: dir, outFile: outZip, sumsFile: outSums }),
    /plugin package|plugin membership/,
  );
  assert.equal(fs.existsSync(outZip), false, 'archive writer must not write zip on invalid package');
  assert.equal(fs.existsSync(outSums), false, 'archive writer must not write sums on invalid package');

  const agyCatalog = path.join(dir, '.antigravity-plugin', 'marketplace.json');
  const claudeCatalog = path.join(dir, '.claude-plugin', 'marketplace.json');
  const beforeAgy = fs.readFileSync(agyCatalog, 'utf8');
  const beforeClaude = fs.readFileSync(claudeCatalog, 'utf8');
  assert.throws(() => updateArchiveCatalogs({ sourceRoot: dir, out: silentOut }), /plugin package|plugin membership/);
  assert.equal(fs.readFileSync(agyCatalog, 'utf8'), beforeAgy, 'antigravity catalog untouched on failure');
  assert.equal(fs.readFileSync(claudeCatalog, 'utf8'), beforeClaude, 'claude catalog untouched on failure');
});

test('writePluginArchive preflights both destinations together, refuses collisions, nonregular targets, payload aliases, and reports partial writes', (t) => {
  const dir = makeFixture('destinations');
  const outside = path.join(scratch, 'legal-dest');

  // Legal outside destination succeeds.
  const legalZip = path.join(outside, 'peer-v0.1.0.zip');
  const legalSums = path.join(outside, 'SHA256SUMS');
  const written = writePluginArchive({ sourceRoot: dir, outFile: legalZip, sumsFile: legalSums });
  assert.equal(fs.existsSync(written.outFile), true);
  assert.equal(fs.existsSync(written.sumsFile), true);

  // Direct payload root and descendants refused for both outputs.
  const payloadRoot = path.join(dir, PAYLOAD_DIRECTORY);
  assert.throws(
    () => writePluginArchive({ sourceRoot: dir, outFile: payloadRoot }),
    /regular file|must not lie inside/,
  );
  assert.throws(
    () => writePluginArchive({ sourceRoot: dir, outFile: path.join(payloadRoot, 'nested', 'out.zip') }),
    /must not lie inside plugins\/peer/,
  );
  const untouchedOut = path.join(outside, 'untouched-by-bad-sums.zip');
  assert.throws(
    () =>
      writePluginArchive({
        sourceRoot: dir,
        outFile: untouchedOut,
        sumsFile: path.join(payloadRoot, 'nested', 'SHA256SUMS'),
      }),
    /must not lie inside plugins\/peer/,
  );
  assert.equal(fs.existsSync(untouchedOut), false, 'bad sums destination refuses before writing archive');

  // Same-identity collision refused before writing either file.
  const samePath = path.join(outside, 'same-target.zip');
  assert.throws(
    () => writePluginArchive({ sourceRoot: dir, outFile: samePath, sumsFile: samePath }),
    /must be distinct/,
  );
  assert.equal(fs.existsSync(samePath), false, 'same-path collision writes nothing');

  // Ancestor-related absent output pairs refused in both orderings with zero writes/dirs.
  const ancestorBaseA = path.join(outside, 'ancestor-a');
  assert.throws(
    () =>
      writePluginArchive({
        sourceRoot: dir,
        outFile: path.join(ancestorBaseA, 'node'),
        sumsFile: path.join(ancestorBaseA, 'node', 'SHA256SUMS'),
      }),
    /ancestor and descendant/,
  );
  assert.equal(fs.existsSync(ancestorBaseA), false, 'out-as-ancestor creates neither directory nor file');

  const ancestorBaseB = path.join(outside, 'ancestor-b');
  assert.throws(
    () =>
      writePluginArchive({
        sourceRoot: dir,
        outFile: path.join(ancestorBaseB, 'node', 'peer.zip'),
        sumsFile: path.join(ancestorBaseB, 'node'),
      }),
    /ancestor and descendant/,
  );
  assert.equal(fs.existsSync(ancestorBaseB), false, 'sums-as-ancestor creates neither directory nor file');

  // Case-equivalent destinations (same directory and missing parent spelling) refused before writing.
  const caseDir = path.join(outside, 'case-collisions');
  assert.throws(
    () =>
      writePluginArchive({
        sourceRoot: dir,
        outFile: path.join(caseDir, 'Peer.zip'),
        sumsFile: path.join(caseDir, 'peer.zip'),
        isDestinationCaseSensitive: () => false,
      }),
    /names that differ by more than case/,
  );
  assert.equal(fs.existsSync(caseDir), false, 'case-insensitive collision creates no directory or file');

  const missingParentCase = path.join(outside, 'case-missing-parent');
  assert.throws(
    () =>
      writePluginArchive({
        sourceRoot: dir,
        outFile: path.join(missingParentCase, 'SubDir', 'peer.zip'),
        sumsFile: path.join(missingParentCase, 'subdir', 'peer.zip'),
        isDestinationCaseSensitive: () => null,
      }),
    /names that differ by more than case/,
  );
  assert.equal(fs.existsSync(missingParentCase), false, 'inconclusive case-only parent spelling creates nothing');

  // Known-distinct case-only names succeed when destination case sensitivity is established.
  const memoryFiles = new Map();
  const memoryFs = {
    mkdirSync() {},
    writeFileSync(file, data) {
      memoryFiles.set(file, Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(String(data)));
    },
  };
  const csOut = path.join(outside, 'cs-dest', 'Peer.zip');
  const csSums = path.join(outside, 'cs-dest', 'peer.zip');
  const csReceipt = writePluginArchive({
    sourceRoot: dir,
    outFile: csOut,
    sumsFile: csSums,
    fsOps: memoryFs,
    isDestinationCaseSensitive: () => true,
  });
  assert.equal(memoryFiles.size, 2, 'case-sensitive destination keeps both case-distinct outputs');
  assert.equal(memoryFiles.get(csSums).toString('utf8'), `${csReceipt.sha256}  Peer.zip\n`);

  // Hard-link alias to a packaged payload file refused for both archive and checksum outputs.
  const payloadReadme = path.join(payloadRoot, 'README.md');
  const readmeBefore = fs.readFileSync(payloadReadme);
  const hardLinkOut = path.join(outside, 'hardlink-out.zip');
  const hardLinkSums = path.join(outside, 'hardlink-sums.txt');
  let hardLinksAllowed = true;
  try {
    fs.linkSync(payloadReadme, hardLinkOut);
    fs.linkSync(payloadReadme, hardLinkSums);
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EXDEV') {
      hardLinksAllowed = false;
      t.diagnostic(`hard links unavailable: ${error.message}`);
    } else throw error;
  }
  if (hardLinksAllowed) {
    assert.throws(
      () => writePluginArchive({ sourceRoot: dir, outFile: hardLinkOut }),
      /must not share file identity with a plugins\/peer file/,
    );
    const untouchedHardLinkZip = path.join(outside, 'untouched-hardlink-sums.zip');
    assert.throws(
      () => writePluginArchive({ sourceRoot: dir, outFile: untouchedHardLinkZip, sumsFile: hardLinkSums }),
      /must not share file identity with a plugins\/peer file/,
    );
    assert.equal(fs.existsSync(untouchedHardLinkZip), false, 'hard-link sums refuses before writing archive');
    assert.equal(fs.readFileSync(payloadReadme).equals(readmeBefore), true, 'payload README remains intact');
  }

  // Nonregular second destination (directory or file ancestor) refused before writing archive.
  const existingDir = path.join(outside, 'a-directory');
  fs.mkdirSync(existingDir, { recursive: true });
  const untouchedDirCase = path.join(outside, 'untouched-dir-case.zip');
  assert.throws(
    () => writePluginArchive({ sourceRoot: dir, outFile: untouchedDirCase, sumsFile: existingDir }),
    /must be a regular file/,
  );
  assert.equal(fs.existsSync(untouchedDirCase), false);

  const blockingFile = path.join(outside, 'blocking-file');
  fs.writeFileSync(blockingFile, 'not a dir\n');
  const untouchedAncestorCase = path.join(outside, 'untouched-ancestor.zip');
  assert.throws(
    () =>
      writePluginArchive({
        sourceRoot: dir,
        outFile: untouchedAncestorCase,
        sumsFile: path.join(blockingFile, 'missing', 'SHA256SUMS'),
      }),
    /non-directory ancestor/,
  );
  assert.equal(fs.existsSync(untouchedAncestorCase), false);

  // Symlinked parent alias into plugins/peer with missing descendants and final-entry symlink refusal.
  let symlinksAllowed = true;
  const linkOut = path.join(outside, 'symlink-out.zip');
  try {
    fs.symlinkSync(path.join(outside, 'target.zip'), linkOut);
  } catch (error) {
    if (error.code === 'EPERM') {
      symlinksAllowed = false;
      t.diagnostic(`symlinks unavailable: ${error.message}`);
    } else throw error;
  }
  if (symlinksAllowed) {
    assert.throws(() => writePluginArchive({ sourceRoot: dir, outFile: linkOut }), /must not be a symlink/);

    const payloadAlias = path.join(outside, 'alias-to-payload');
    fs.symlinkSync(payloadRoot, payloadAlias, 'junction');
    assert.throws(
      () =>
        writePluginArchive({
          sourceRoot: dir,
          outFile: path.join(payloadAlias, 'missing', 'sub', 'out.zip'),
        }),
      /must not lie inside plugins\/peer/,
    );
    const untouchedAliasSums = path.join(outside, 'untouched-alias-sums.zip');
    assert.throws(
      () =>
        writePluginArchive({
          sourceRoot: dir,
          outFile: untouchedAliasSums,
          sumsFile: path.join(payloadAlias, 'missing', 'sub', 'SHA256SUMS'),
        }),
      /must not lie inside plugins\/peer/,
    );
    assert.equal(fs.existsSync(untouchedAliasSums), false);

    // Same destination via parent alias refused before writing either file.
    const realDir = path.join(outside, 'real-dir');
    fs.mkdirSync(realDir, { recursive: true });
    const dirAlias = path.join(outside, 'dir-alias');
    fs.symlinkSync(realDir, dirAlias, 'junction');
    assert.throws(
      () =>
        writePluginArchive({
          sourceRoot: dir,
          outFile: path.join(realDir, 'colliding.out'),
          sumsFile: path.join(dirAlias, 'colliding.out'),
        }),
      /must be distinct/,
    );
    assert.equal(fs.existsSync(path.join(realDir, 'colliding.out')), false);
  }

  // Subsequent I/O failure on sums write reports failure and names the archive already written.
  const partialZip = path.join(outside, 'partial-ok.zip');
  const partialSums = path.join(outside, 'partial-fail.sums');
  let writes = 0;
  const failingFs = {
    mkdirSync: (...args) => fs.mkdirSync(...args),
    writeFileSync: (...args) => {
      writes += 1;
      if (writes === 2) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      return fs.writeFileSync(...args);
    },
  };
  assert.throws(
    () => writePluginArchive({ sourceRoot: dir, outFile: partialZip, sumsFile: partialSums, fsOps: failingFs }),
    (error) =>
      error.message.includes('disk full') &&
      error.message.includes('archive already written to') &&
      error.message.includes(partialZip),
  );
  assert.equal(fs.existsSync(partialZip), true, 'archive was written before second write failed');

  // Stale payload refusal.
  fs.appendFileSync(path.join(dir, PAYLOAD_DIRECTORY, 'README.md'), '\ndrift\n');
  assert.throws(() => buildPluginArchiveBytes(dir), /content differs/);
});

test('writePluginArchive refuses native case-equivalent and Unicode normalization-equivalent leaf and ancestor pairs before writing', (t) => {
  const dir = makeFixture('unicode-aliases');
  const base = path.join(scratch, 'unicode-dest');
  fs.mkdirSync(base, { recursive: true });

  const volumeAliases = (label, aName, bName) => {
    const probeDir = path.join(base, `probe-${label}`);
    fs.mkdirSync(probeDir, { recursive: true });
    const aPath = path.join(probeDir, aName);
    fs.writeFileSync(aPath, 'probe');
    try {
      const a = fs.lstatSync(aPath);
      const b = fs.lstatSync(path.join(probeDir, bName));
      return a.dev === b.dev && a.ino === b.ino;
    } catch {
      return false;
    }
  };

  // Run leaf (both orderings) and ancestor (both directions) zero-write checks,
  // both in a clean absent parent and in a directory seeded with dotless `ı` (\u0131)
  // so an unrelated spelling can never clear a screened alias.
  const assertCaseRefusals = (group, aName, bName, { seedDotlessI = false } = {}) => {
    const cases = [
      ['leaf-ab', [`${aName}.zip`], [`${bName}.zip`]],
      ['leaf-ba', [`${bName}.zip`], [`${aName}.zip`]],
      ['anc-out-ab', [aName, 'peer.zip'], [bName]],
      ['anc-out-ba', [bName, 'peer.zip'], [aName]],
      ['anc-sums-ab', [aName], [bName, 'SHA256SUMS']],
      ['anc-sums-ba', [bName], [aName, 'SHA256SUMS']],
    ];
    for (const [label, outParts, sumsParts] of cases) {
      const caseParent = path.join(base, `${group}-${label}`);
      if (seedDotlessI) {
        fs.mkdirSync(caseParent, { recursive: true });
        fs.writeFileSync(path.join(caseParent, '\u0131'), 'unrelated seed');
      }
      assert.throws(
        () =>
          writePluginArchive({
            sourceRoot: dir,
            outFile: path.join(caseParent, ...outParts),
            sumsFile: path.join(caseParent, ...sumsParts),
          }),
        /names that differ by more than case/,
        `${group} ${label} must be refused`,
      );
      if (seedDotlessI) {
        assert.deepEqual(
          fs.readdirSync(caseParent),
          ['\u0131'],
          `${group} ${label} must create no new output or parent beside the dotless-ı seed`,
        );
      } else {
        assert.equal(fs.existsSync(caseParent), false, `${group} ${label} must create neither parent nor files`);
      }
    }
  };

  // 1. Greek sigma (Σ / ς): native + dotless-ı seeded regressions.
  if (volumeAliases('sigma', 'Σ', 'ς')) {
    assertCaseRefusals('native-sigma', 'Σ', 'ς');
    assertCaseRefusals('seeded-sigma', 'Σ', 'ς', { seedDotlessI: true });
  } else {
    t.diagnostic('test volume distinguishes Σ and ς; running conservative refusal controls');
    assertCaseRefusals('conservative-sigma', 'Σ', 'ς', { seedDotlessI: true });
  }

  // 2. German sharp-s (ß / ẞ): native NFC lower-upper-lower case folding regressions.
  if (volumeAliases('sharp-s', 'ß', 'ẞ')) {
    assertCaseRefusals('native-sharp-s', 'ß', 'ẞ');
  } else {
    t.diagnostic('test volume distinguishes ß and ẞ; running conservative refusal controls');
    assertCaseRefusals('conservative-sharp-s', 'ß', 'ẞ');
  }

  // 3. Ordinary ASCII case pair with dotless-ı seed: unrelated entry must never clear ASCII case collisions.
  if (volumeAliases('ascii', 'Peer', 'peer')) {
    assertCaseRefusals('seeded-ascii', 'Peer', 'peer', { seedDotlessI: true });
  } else {
    t.diagnostic('test volume distinguishes Peer and peer; running conservative refusal controls');
    assertCaseRefusals('conservative-ascii', 'Peer', 'peer', { seedDotlessI: true });
  }

  // 4. Unicode normalization-equivalent leaf and ancestor pairs (NFC vs NFD) refused before creating parents/outputs.
  const nfc = 'caf\u00e9';
  const nfd = 'cafe\u0301';
  const normCases = [
    ['leaf-ab', [`${nfc}.zip`], [`${nfd}.zip`]],
    ['leaf-ba', [`${nfd}.zip`], [`${nfc}.zip`]],
    ['anc-out', [nfc, 'peer.zip'], [nfd]],
    ['anc-sums', [nfc], [nfd, 'SHA256SUMS']],
  ];
  for (const [label, outParts, sumsParts] of normCases) {
    const caseParent = path.join(base, `native-norm-${label}`);
    assert.throws(
      () =>
        writePluginArchive({
          sourceRoot: dir,
          outFile: path.join(caseParent, ...outParts),
          sumsFile: path.join(caseParent, ...sumsParts),
        }),
      /differ beyond Unicode normalization/,
      `normalization ${label} must be refused`,
    );
    assert.equal(fs.existsSync(caseParent), false, `normalization ${label} must create neither parent nor files`);
  }

  // Proven normalization-sensitive and case-sensitive destination permits distinct NFC/NFD outputs.
  const normMem = new Map();
  const normFs = {
    mkdirSync() {},
    writeFileSync(file, data) {
      normMem.set(file, Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(String(data)));
    },
  };
  const distinctNormReceipt = writePluginArchive({
    sourceRoot: dir,
    outFile: path.join(base, 'norm-sensitive', `${nfc}.zip`),
    sumsFile: path.join(base, 'norm-sensitive', `${nfd}.zip`),
    fsOps: normFs,
    isDestinationCaseSensitive: () => true,
    isDestinationNormalizationSensitive: () => true,
  });
  assert.equal(normMem.size, 2);
  assert.equal(
    normMem.get(path.join(base, 'norm-sensitive', `${nfd}.zip`)).toString('utf8'),
    `${distinctNormReceipt.sha256}  ${nfc}.zip\n`,
  );
});

test('ordinary synchronized edits with old consistent pins pass baseline checks while --check-release refuses them', () => {
  const dir = makeFixture('ordinary-edit');
  const initial = updateArchiveCatalogs({ sourceRoot: dir, out: silentOut });
  const cliPath = path.join(dir, 'tools', 'package-plugin.mjs');

  // Matching fixture passes CLI --check-release.
  const matched = spawnSync(process.execPath, [cliPath, '--check-release'], { encoding: 'utf8' });
  assert.equal(matched.status, 0, matched.stderr);
  assert.ok(matched.stdout.includes(initial.sha256));

  // Ordinary non-release edit: update README.md and regenerate plugins/peer without changing catalogs.
  fs.appendFileSync(path.join(dir, 'README.md'), '\nOrdinary non-release note.\n');
  generatePluginPayload(dir);

  const errors = [];
  const out = { info() {}, error: (line) => errors.push(line) };
  assert.equal(checkPluginPayload({ sourceRoot: dir, out }), true, errors.join('\n'));
  assert.equal(checkPluginPackage({ sourceRoot: dir, out }), true, errors.join('\n'));
  const rebuiltA = buildPluginArchiveBytes(dir);
  const rebuiltB = buildPluginArchiveBytes(dir);
  assert.equal(rebuiltA.bytes.equals(rebuiltB.bytes), true, 'ordinary edit remains buildable and deterministic');
  assert.notEqual(rebuiltA.sha256, initial.sha256);

  // Explicit release parity refuses the changed digest against the old consistent pins.
  errors.length = 0;
  assert.equal(checkReleaseParity({ sourceRoot: dir, out }), false);
  assert.match(errors[0], /does not match rebuilt/);

  const refused = spawnSync(process.execPath, [cliPath, '--check-release'], { encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /does not match rebuilt/);
});

test('updateArchiveCatalogs and checkReleaseParity enforce fail-closed tag, URL and digest equality', () => {
  const dir = makeFixture('parity');
  const updated = updateArchiveCatalogs({ sourceRoot: dir, out: silentOut });
  const errors = [];
  const infos = [];
  const out = { info: (line) => infos.push(line), error: (line) => errors.push(line) };

  assert.equal(
    checkReleaseParity({ sourceRoot: dir, expectedTag: `v${updated.version}`, out }),
    true,
    errors.join('\n'),
  );
  assert.ok(infos.some((line) => line.includes(updated.sha256)));

  errors.length = 0;
  assert.equal(checkReleaseParity({ sourceRoot: dir, expectedTag: 'v9.9.9', out }), false);
  assert.match(errors[0], /does not match manifest version/);

  // Mutating the archive sha256 in one catalog fails structural package validation.
  const agyCatalog = path.join(dir, '.antigravity-plugin', 'marketplace.json');
  const claudeCatalog = path.join(dir, '.claude-plugin', 'marketplace.json');
  const agyParsed = JSON.parse(fs.readFileSync(agyCatalog, 'utf8'));
  agyParsed.plugins[0].source.sha256 = 'a'.repeat(64);
  fs.writeFileSync(agyCatalog, JSON.stringify(agyParsed, null, 2));
  errors.length = 0;
  assert.equal(checkReleaseParity({ sourceRoot: dir, out }), false);
  assert.match(errors[0], /archive url and sha256 must match/);

  // Mutating both catalogs to the same wrong sha256 fails rebuilt-digest parity.
  const claudeParsed = JSON.parse(fs.readFileSync(claudeCatalog, 'utf8'));
  claudeParsed.plugins[0].source.sha256 = 'a'.repeat(64);
  fs.writeFileSync(claudeCatalog, JSON.stringify(claudeParsed, null, 2));
  errors.length = 0;
  assert.equal(checkReleaseParity({ sourceRoot: dir, out }), false);
  assert.match(errors[0], /does not match rebuilt/);
});

test('updateArchiveCatalogs verifies preparation refusal, rollback and retry, incomplete recovery, cleanup failures and readback after restore exceptions', () => {
  // Operational export boundary: plugin-archive.mjs no longer re-exports format internals.
  assert.deepEqual(
    Object.keys(pluginArchive).sort(),
    ['buildPluginArchiveBytes', 'checkReleaseParity', 'updateArchiveCatalogs', 'writePluginArchive'],
    'plugin-archive.mjs exports only its operational builder and release helpers',
  );

  const sha256Of = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

  // Helper that seeds matching old pins with distinct valid local JSON formatting (4-space indent,
  // extra trailing newline) so HEAD and index cannot substitute for the actual starting bytes.
  function seedCustomFormattedPair(name) {
    const dir = makeFixture(name);
    const agyFile = path.join(dir, '.antigravity-plugin', 'marketplace.json');
    const claudeFile = path.join(dir, '.claude-plugin', 'marketplace.json');
    const oldSha = '1'.repeat(64);
    const agyData = JSON.parse(fs.readFileSync(agyFile, 'utf8'));
    const claudeData = JSON.parse(fs.readFileSync(claudeFile, 'utf8'));
    agyData.plugins[0].source.sha256 = oldSha;
    claudeData.plugins[0].source.sha256 = oldSha;
    const agyOriginal = Buffer.from(`${JSON.stringify(agyData, null, 4)}\n\n`, 'utf8');
    const claudeOriginal = Buffer.from(`${JSON.stringify(claudeData, null, 4)}\n\n`, 'utf8');
    fs.writeFileSync(agyFile, agyOriginal);
    fs.writeFileSync(claudeFile, claudeOriginal);
    return {
      dir,
      agyFile,
      claudeFile,
      agyOriginal,
      claudeOriginal,
      agySha: sha256Of(agyOriginal),
      claudeSha: sha256Of(claudeOriginal),
    };
  }

  // Reporter precondition: absent or invalid `out` throws TypeError at entry before touching catalogs or tmpRoot.
  {
    const fx = seedCustomFormattedPair('catalog-recovery-bad-reporter');
    const tmpRoot = path.join(scratch, 'tmp-bad-reporter');
    fs.mkdirSync(tmpRoot, { recursive: true });
    for (const badOut of [undefined, null, {}, { error: 'not-a-function' }]) {
      assert.throws(
        () => updateArchiveCatalogs({ sourceRoot: fx.dir, tmpRoot, out: badOut }),
        (error) => error instanceof TypeError && /callable `error` method/.test(error.message),
      );
    }
    assert.equal(fs.readFileSync(fx.agyFile).equals(fx.agyOriginal), true, 'Antigravity catalog untouched');
    assert.equal(fs.readFileSync(fx.claudeFile).equals(fx.claudeOriginal), true, 'Claude catalog untouched');
    assert.deepEqual(fs.readdirSync(tmpRoot), [], 'no recovery directory created on invalid reporter');
  }

  // Branch 1: Failing creation/verification of the second recovery copy leaves both catalogs untouched
  // and cleans up incomplete recovery artifacts.
  {
    const fx = seedCustomFormattedPair('catalog-recovery-prep-fail');
    const tmpRoot = path.join(scratch, 'tmp-prep-fail');
    fs.mkdirSync(tmpRoot, { recursive: true });
    let recoveryCopyWrites = 0;
    const prepFailFs = {
      ...fs,
      writeFileSync(file, data, options) {
        if (file.startsWith(tmpRoot)) {
          recoveryCopyWrites += 1;
          if (recoveryCopyWrites === 2) {
            throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
          }
        }
        return fs.writeFileSync(file, data, options);
      },
    };
    assert.throws(
      () => updateArchiveCatalogs({ sourceRoot: fx.dir, fsOps: prepFailFs, tmpRoot, out: silentOut }),
      (error) => {
        assert.match(error.message, /failed preparing verified recovery copies/);
        assert.match(error.message, /neither catalog was modified/);
        assert.equal(error.message.includes(fx.agyFile), true);
        assert.equal(error.message.includes(fx.claudeFile), true);
        assert.equal(error.cause?.code, 'ENOSPC');
        return true;
      },
    );
    assert.equal(fs.readFileSync(fx.agyFile).equals(fx.agyOriginal), true, 'Antigravity catalog untouched');
    assert.equal(fs.readFileSync(fx.claudeFile).equals(fx.claudeOriginal), true, 'Claude catalog untouched');
    assert.deepEqual(fs.readdirSync(tmpRoot), [], 'incomplete recovery directory cleaned up');

    // Verification mismatch on second copy also aborts before touching either catalog.
    let recoveryCopyReads = 0;
    const verifyFailFs = {
      ...fs,
      readFileSync(file, options) {
        const result = fs.readFileSync(file, options);
        if (file.startsWith(tmpRoot)) {
          recoveryCopyReads += 1;
          if (recoveryCopyReads === 2) return Buffer.from('corrupted');
        }
        return result;
      },
    };
    assert.throws(
      () => updateArchiveCatalogs({ sourceRoot: fx.dir, fsOps: verifyFailFs, tmpRoot, out: silentOut }),
      /recovery copy byte verification failed/,
    );
    assert.equal(fs.readFileSync(fx.agyFile).equals(fx.agyOriginal), true);
    assert.equal(fs.readFileSync(fx.claudeFile).equals(fx.claudeOriginal), true);
    assert.deepEqual(fs.readdirSync(tmpRoot), []);
  }

  // Branch 2: First catalog updates, second catalog takes a 10-byte partial write then throws EIO;
  // restoration succeeds, recovery copies are removed, and normal retry updates both pins cleanly.
  {
    const fx = seedCustomFormattedPair('catalog-recovery-partial-restore');
    const tmpRoot = path.join(scratch, 'tmp-partial-restore');
    fs.mkdirSync(tmpRoot, { recursive: true });
    let faultInjected = false;
    const partialWriteFs = {
      ...fs,
      writeFileSync(file, data, options) {
        if (file === fx.claudeFile && !faultInjected) {
          faultInjected = true;
          const partial = Buffer.from(data).subarray(0, 10);
          fs.writeFileSync(file, partial);
          throw Object.assign(new Error('input/output error during second catalog write'), { code: 'EIO' });
        }
        return fs.writeFileSync(file, data, options);
      },
    };
    assert.throws(
      () => updateArchiveCatalogs({ sourceRoot: fx.dir, fsOps: partialWriteFs, tmpRoot, out: silentOut }),
      (error) => {
        assert.match(error.message, /failed updating catalog/);
        assert.match(error.message, /verified restored/);
        assert.equal(error.message.includes(fx.agyFile), true);
        assert.equal(error.message.includes(fx.claudeFile), true);
        assert.equal(error.cause?.code, 'EIO');
        return true;
      },
    );
    assert.equal(fs.readFileSync(fx.agyFile).equals(fx.agyOriginal), true, 'first catalog restored byte-for-byte');
    assert.equal(
      fs.readFileSync(fx.claudeFile).equals(fx.claudeOriginal),
      true,
      'second catalog restored byte-for-byte',
    );
    assert.deepEqual(fs.readdirSync(tmpRoot), [], 'recovery directory removed after verified complete restoration');

    // Fault cleared: normal retry updates both catalogs to the current rebuilt digest and passes parity.
    const retried = updateArchiveCatalogs({ sourceRoot: fx.dir, tmpRoot, out: silentOut });
    assert.equal(JSON.parse(fs.readFileSync(fx.agyFile, 'utf8')).plugins[0].source.sha256, retried.sha256);
    assert.equal(JSON.parse(fs.readFileSync(fx.claudeFile, 'utf8')).plugins[0].source.sha256, retried.sha256);
    const errors = [];
    assert.equal(
      checkReleaseParity({ sourceRoot: fx.dir, out: { info() {}, error: (line) => errors.push(line) } }),
      true,
      errors.join('\n'),
    );
    assert.deepEqual(fs.readdirSync(tmpRoot), [], 'recovery directory removed after successful update');
  }

  // Branch 3: Partial second write AND failed restoration of the altered target retains BOTH verified
  // starting copies with exact paths, hashes, per-target states, both errors, and recovery steps.
  {
    const fx = seedCustomFormattedPair('catalog-recovery-incomplete');
    const tmpRoot = path.join(scratch, 'tmp-incomplete');
    fs.mkdirSync(tmpRoot, { recursive: true });
    let claudeWrites = 0;
    const incompleteFs = {
      ...fs,
      writeFileSync(file, data, options) {
        if (file === fx.claudeFile) {
          claudeWrites += 1;
          if (claudeWrites === 1) {
            fs.writeFileSync(file, Buffer.from(data).subarray(0, 10));
            throw Object.assign(new Error('disk I/O error on update'), { code: 'EIO' });
          }
          throw Object.assign(new Error('permission denied on restore'), { code: 'EACCES' });
        }
        return fs.writeFileSync(file, data, options);
      },
    };
    let caught = null;
    try {
      updateArchiveCatalogs({ sourceRoot: fx.dir, fsOps: incompleteFs, tmpRoot, out: silentOut });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught, 'incomplete restoration must throw');
    assert.equal(caught.cause?.code, 'EIO');
    assert.match(caught.message, /disk I\/O error on update/);
    assert.match(caught.message, /permission denied on restore/);
    assert.match(caught.message, /catalog restoration incomplete/);
    assert.equal(caught.message.includes(fx.agyFile), true);
    assert.equal(caught.message.includes(fx.claudeFile), true);
    assert.match(caught.message, /verified restored/);
    assert.match(caught.message, /altered/);
    assert.equal(caught.message.includes(fx.agySha), true, 'diagnostic reports Antigravity starting sha256');
    assert.equal(caught.message.includes(fx.claudeSha), true, 'diagnostic reports Claude starting sha256');
    assert.match(caught.message, /confirm no subsequent edits/);
    assert.match(caught.message, /preserving file permissions/);
    assert.match(caught.message, /node tools\/package-plugin\.mjs --update-catalogs/);

    // First catalog was restored, second remained partially written; strict package/parity checks refuse the pair.
    assert.equal(fs.readFileSync(fx.agyFile).equals(fx.agyOriginal), true);
    assert.equal(fs.readFileSync(fx.claudeFile).length, 10);
    const parityErrors = [];
    assert.equal(
      checkReleaseParity({ sourceRoot: fx.dir, out: { info() {}, error: (line) => parityErrors.push(line) } }),
      false,
    );
    assert.equal(
      checkPluginPackage({ sourceRoot: fx.dir, out: { info() {}, error: (line) => parityErrors.push(line) } }),
      false,
    );

    // Extract both retained recovery copy paths from the diagnostic and verify them byte-for-byte.
    const matches = [...caught.message.matchAll(/retained recovery copy for (.+?): (.+?) \(sha256 ([0-9a-f]{64})\)/g)];
    assert.equal(matches.length, 2, 'diagnostic must name both retained recovery copies');
    const byCatalog = new Map(matches.map((m) => [m[1], { recoveryCopyFile: m[2], sha256: m[3] }]));
    const agyCopy = byCatalog.get(fx.agyFile);
    const claudeCopy = byCatalog.get(fx.claudeFile);
    assert.ok(agyCopy && claudeCopy);
    assert.equal(agyCopy.sha256, fx.agySha);
    assert.equal(claudeCopy.sha256, fx.claudeSha);
    assert.equal(
      fs.readFileSync(agyCopy.recoveryCopyFile).equals(fx.agyOriginal),
      true,
      'Antigravity copy matches original',
    );
    assert.equal(
      fs.readFileSync(claudeCopy.recoveryCopyFile).equals(fx.claudeOriginal),
      true,
      'Claude copy matches original',
    );
  }

  // Branch 4: Failed cleanup after a successful refresh keeps the successful JSON result on stdout
  // and warns on stderr naming the remaining directory, cause and manual cleanup action.
  {
    const fx = seedCustomFormattedPair('catalog-recovery-success-cleanup-fail');
    const tmpRoot = path.join(scratch, 'tmp-success-cleanup-fail');
    fs.mkdirSync(tmpRoot, { recursive: true });
    let createdRecoveryDir = null;
    const cleanupFailFs = {
      ...fs,
      mkdtempSync(prefix) {
        createdRecoveryDir = fs.mkdtempSync(prefix);
        return createdRecoveryDir;
      },
      rmSync(target, options) {
        if (target === createdRecoveryDir) {
          throw Object.assign(new Error('device or resource busy'), { code: 'EBUSY' });
        }
        return fs.rmSync(target, options);
      },
    };
    const stdoutLines = [];
    const stderrLines = [];
    const out = {
      info: (line) => stdoutLines.push(line),
      error: (line) => stderrLines.push(line),
    };
    const updated = updateArchiveCatalogs({ sourceRoot: fx.dir, fsOps: cleanupFailFs, tmpRoot, out });
    assert.equal(JSON.parse(JSON.stringify(updated)).sha256, updated.sha256);
    assert.equal(JSON.parse(fs.readFileSync(fx.agyFile, 'utf8')).plugins[0].source.sha256, updated.sha256);
    assert.equal(JSON.parse(fs.readFileSync(fx.claudeFile, 'utf8')).plugins[0].source.sha256, updated.sha256);
    assert.deepEqual(stdoutLines, [], 'cleanup warning must not write to stdout');
    assert.equal(stderrLines.length, 1);
    assert.equal(stderrLines[0].includes(createdRecoveryDir), true, 'warning names remaining directory');
    assert.match(stderrLines[0], /device or resource busy/);
    assert.match(stderrLines[0], /remove .* manually/);
    assert.equal(fs.existsSync(createdRecoveryDir), true, 'remaining recovery directory still exists on disk');
  }

  // Branch 5: Failed cleanup after verified full restoration surfaces the remaining directory,
  // cause and cleanup action instead of claiming the recovery copies were removed.
  {
    const fx = seedCustomFormattedPair('catalog-recovery-rollback-cleanup-fail');
    const tmpRoot = path.join(scratch, 'tmp-rollback-cleanup-fail');
    fs.mkdirSync(tmpRoot, { recursive: true });
    let createdRecoveryDir = null;
    let faultInjected = false;
    const rollbackCleanupFailFs = {
      ...fs,
      mkdtempSync(prefix) {
        createdRecoveryDir = fs.mkdtempSync(prefix);
        return createdRecoveryDir;
      },
      writeFileSync(file, data, options) {
        if (file === fx.claudeFile && !faultInjected) {
          faultInjected = true;
          fs.writeFileSync(file, Buffer.from(data).subarray(0, 10));
          throw Object.assign(new Error('input/output error during second catalog write'), { code: 'EIO' });
        }
        return fs.writeFileSync(file, data, options);
      },
      rmSync(target, options) {
        if (target === createdRecoveryDir) {
          throw Object.assign(new Error('operation not permitted removing recovery dir'), { code: 'EPERM' });
        }
        return fs.rmSync(target, options);
      },
    };
    assert.throws(
      () => updateArchiveCatalogs({ sourceRoot: fx.dir, fsOps: rollbackCleanupFailFs, tmpRoot, out: silentOut }),
      (error) => {
        assert.equal(error.cause?.code, 'EIO');
        assert.match(error.message, /both starting catalogs verified intact/);
        assert.doesNotMatch(error.message, /temporary recovery copies removed/);
        assert.doesNotMatch(error.message, /catalog restoration incomplete/);
        assert.equal(error.message.includes(createdRecoveryDir), true, 'names remaining recovery directory');
        assert.match(error.message, /operation not permitted removing recovery dir/);
        assert.match(error.message, /remove remaining temporary recovery directory .* manually/);
        assert.match(error.message, /node tools\/package-plugin\.mjs --update-catalogs/);
        return true;
      },
    );
    assert.equal(fs.readFileSync(fx.agyFile).equals(fx.agyOriginal), true);
    assert.equal(fs.readFileSync(fx.claudeFile).equals(fx.claudeOriginal), true);
    assert.equal(fs.existsSync(createdRecoveryDir), true);
  }

  // Branch 6: Restore write throws AFTER writing all requested original bytes; final byte readback
  // verifies both catalogs intact, records the restore exception separately, cleans up recovery copies,
  // and directs normal retry rather than claiming incomplete restoration.
  {
    const fx = seedCustomFormattedPair('catalog-recovery-write-throw-verified');
    const tmpRoot = path.join(scratch, 'tmp-write-throw-verified');
    fs.mkdirSync(tmpRoot, { recursive: true });
    let claudeWrites = 0;
    const writeThrowAfterFullWriteFs = {
      ...fs,
      writeFileSync(file, data, options) {
        if (file === fx.claudeFile) {
          claudeWrites += 1;
          if (claudeWrites === 1) {
            fs.writeFileSync(file, Buffer.from(data).subarray(0, 10));
            throw Object.assign(new Error('initial second-catalog write failed'), { code: 'EIO' });
          }
          // Write all requested original bytes, then throw a post-write flush error.
          fs.writeFileSync(file, data, options);
          throw Object.assign(new Error('flush error after writing original bytes'), { code: 'EIO' });
        }
        return fs.writeFileSync(file, data, options);
      },
    };
    assert.throws(
      () => updateArchiveCatalogs({ sourceRoot: fx.dir, fsOps: writeThrowAfterFullWriteFs, tmpRoot, out: silentOut }),
      (error) => {
        assert.equal(error.cause?.code, 'EIO');
        assert.match(error.message, /initial second-catalog write failed/);
        assert.match(error.message, /both starting catalogs verified intact; temporary recovery copies removed/);
        assert.match(error.message, /restoration exception for .*flush error after writing original bytes/);
        assert.doesNotMatch(error.message, /catalog restoration incomplete/);
        assert.doesNotMatch(error.message, /retained recovery copy/);
        assert.match(error.message, /node tools\/package-plugin\.mjs --update-catalogs/);
        return true;
      },
    );
    assert.equal(fs.readFileSync(fx.agyFile).equals(fx.agyOriginal), true);
    assert.equal(fs.readFileSync(fx.claudeFile).equals(fx.claudeOriginal), true);
    assert.deepEqual(fs.readdirSync(tmpRoot), [], 'recovery directory cleaned up after verified readback');

    // Normal retry after fault clears succeeds cleanly.
    const retried = updateArchiveCatalogs({ sourceRoot: fx.dir, tmpRoot, out: silentOut });
    assert.equal(JSON.parse(fs.readFileSync(fx.agyFile, 'utf8')).plugins[0].source.sha256, retried.sha256);
    assert.equal(JSON.parse(fs.readFileSync(fx.claudeFile, 'utf8')).plugins[0].source.sha256, retried.sha256);
  }
});

test('package-plugin CLI --update-catalogs --json warns on stderr while preserving exit 0 and JSON stdout on cleanup failure', () => {
  const dir = makeFixture('cli-cleanup-warning');
  const agyFile = path.join(dir, '.antigravity-plugin', 'marketplace.json');
  const claudeFile = path.join(dir, '.claude-plugin', 'marketplace.json');
  const staleSha = '2'.repeat(64);
  for (const file of [agyFile, claudeFile]) {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    parsed.plugins[0].source.sha256 = staleSha;
    fs.writeFileSync(file, `${JSON.stringify(parsed, null, 4)}\n\n`);
  }
  const agyOriginal = fs.readFileSync(agyFile);
  const claudeOriginal = fs.readFileSync(claudeFile);

  const cliTmpRoot = path.join(scratch, 'cli-cleanup-tmp');
  fs.mkdirSync(cliTmpRoot, { recursive: true });
  const preloadFile = path.join(scratch, 'cli-cleanup-preload.mjs');
  fs.writeFileSync(
    preloadFile,
    [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      'const expectedTmpRoot = fs.realpathSync.native(process.env.PEER_TEST_RECOVERY_TMP);',
      'let createdDir = null;',
      'const origMkdtempSync = fs.mkdtempSync;',
      'const origRmSync = fs.rmSync;',
      'fs.mkdtempSync = function patchedMkdtempSync(prefix, options) {',
      '  const result = origMkdtempSync.call(this, prefix, options);',
      '  if (',
      '    fs.realpathSync.native(path.dirname(result)) === expectedTmpRoot &&',
      "    path.basename(result).startsWith('peer-catalog-recovery-')",
      '  ) {',
      '    createdDir = result;',
      '  }',
      '  return result;',
      '};',
      'fs.rmSync = function patchedRmSync(target, options) {',
      '  if (createdDir !== null && target === createdDir) {',
      "    throw Object.assign(new Error('injected recovery cleanup failure'), { code: 'EBUSY' });",
      '  }',
      '  return origRmSync.call(this, target, options);',
      '};',
      '',
    ].join('\n'),
  );

  const cliPath = path.join(dir, 'tools', 'package-plugin.mjs');
  const res = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(preloadFile).href, cliPath, '--update-catalogs', '--json'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        TMPDIR: cliTmpRoot,
        TMP: cliTmpRoot,
        TEMP: cliTmpRoot,
        PEER_TEST_RECOVERY_TMP: cliTmpRoot,
      },
    },
  );

  let remainingDir = null;
  try {
    assert.equal(res.signal, null, 'CLI must exit cleanly without a signal');
    assert.equal(res.status, 0, res.stderr);

    const built = buildPluginArchiveBytes(dir);
    const expectedUrl = archiveReleaseUrl(built.version);
    const expectedResult = {
      version: built.version,
      url: expectedUrl,
      sha256: built.sha256,
      fileName: built.fileName,
      catalogs: ['.antigravity-plugin/marketplace.json', '.claude-plugin/marketplace.json'],
    };

    const parsed = JSON.parse(res.stdout);
    assert.deepEqual(
      parsed,
      expectedResult,
      'CLI stdout JSON must strictly match independently built release metadata',
    );
    for (const [label, file] of [
      ['.antigravity-plugin/marketplace.json', agyFile],
      ['.claude-plugin/marketplace.json', claudeFile],
    ]) {
      const source = JSON.parse(fs.readFileSync(file, 'utf8')).plugins[0].source;
      assert.equal(source.url, expectedUrl, `${label} plugins[0].source.url must match expected release URL`);
      assert.equal(source.sha256, built.sha256, `${label} plugins[0].source.sha256 must match rebuilt archive digest`);
    }

    const entries = fs.readdirSync(cliTmpRoot);
    assert.equal(entries.length, 1, 'exactly one recovery directory remains in private temp root');
    remainingDir = path.join(cliTmpRoot, entries[0]);

    const stderrLines = res.stderr.trim().split(/\r?\n/).filter(Boolean);
    assert.equal(stderrLines.length, 1, `expected one stderr warning line, got: ${res.stderr}`);
    assert.equal(stderrLines[0].includes(remainingDir), true, 'stderr warning names remaining recovery directory');
    assert.match(stderrLines[0], /injected recovery cleanup failure/);
    assert.match(stderrLines[0], /remove .* manually/);

    assert.equal(
      fs.readFileSync(path.join(remainingDir, '.antigravity-plugin_marketplace.json')).equals(agyOriginal),
      true,
      'retained Antigravity copy matches starting catalog bytes',
    );
    assert.equal(
      fs.readFileSync(path.join(remainingDir, '.claude-plugin_marketplace.json')).equals(claudeOriginal),
      true,
      'retained Claude copy matches starting catalog bytes',
    );
  } finally {
    if (remainingDir) fs.rmSync(remainingDir, { recursive: true, force: true });
    fs.rmSync(cliTmpRoot, { recursive: true, force: true });
    fs.rmSync(preloadFile, { force: true });
  }
});

test('package-plugin CLI builds archive + SHA256SUMS on actual tree and rejects bad flags with exit 2', () => {
  const cliPath = path.join(root, 'tools', 'package-plugin.mjs');
  const outZip = path.join(scratch, 'cli-out', 'peer-v0.1.0.zip');
  const outSums = path.join(scratch, 'cli-out', 'SHA256SUMS');

  const built = spawnSync(process.execPath, [cliPath, '--out', outZip, '--sums', outSums, '--json'], {
    encoding: 'utf8',
  });
  assert.equal(built.status, 0, built.stderr);
  const receipt = JSON.parse(built.stdout);
  assert.equal(fs.existsSync(outZip), true);
  assert.equal(fs.readFileSync(outSums, 'utf8'), `${receipt.sha256}  peer-v0.1.0.zip\n`);

  const bad = spawnSync(process.execPath, [cliPath, '--bogus'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);

  const badJsonParity = spawnSync(process.execPath, [cliPath, '--check-release', '--json'], { encoding: 'utf8' });
  assert.equal(badJsonParity.status, 2);
});
