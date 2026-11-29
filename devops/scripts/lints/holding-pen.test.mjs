import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectHoldingPens, holdingPenFindings } from './holding-pen.mjs';

const names = ['Anchor', 'Beacon', 'Compass', 'Delta', 'Echo'];
const independent = names.map((name) => `export class ${name} {}`);

for (const { label, path = 'domain.mjs', source, options, expected } of [
  {
    label: 'five disconnected exported concepts exceed the default bound',
    source: independent,
    expected: ['holding-pen-concerns'],
  },
  {
    label: 'four disconnected concepts meet the default boundary',
    source: independent.slice(0, 4),
    expected: [],
  },
  {
    label: 'a generic filename needs more than two disconnected concepts',
    path: 'types.mjs',
    source: independent.slice(0, 3),
    expected: ['holding-pen-container'],
  },
  {
    label: 'a generic name alone does not establish a holding pen',
    path: 'types.mjs',
    source: independent.slice(0, 2),
    expected: [],
  },
  {
    label: 'a shared semantic word stem binds the concepts',
    source: ['Request', 'RequestBuilder', 'RequestError', 'RequestOptions', 'RequestResult'].map(
      (name) => `export class ${name} {}`,
    ),
    expected: [],
  },
  {
    label: 'a whole common prefix ending at a case boundary binds without the bare stem',
    source: ['RequestBuilder', 'RequestError', 'RequestHandler', 'RequestQueue', 'RequestTimeout'].map(
      (name) => `export class ${name} {}`,
    ),
    expected: [],
  },
  {
    label: 'a whole common prefix ending in an underscore binds without the bare stem',
    source: ['PATH_TOKEN', 'PATH_LIMIT', 'PATH_MODE', 'PATH_ROOT', 'PATH_STYLE'].map(
      (name) => `export class ${name} {}`,
    ),
    expected: [],
  },
  {
    label: 'a whole common prefix followed by a digit or an underscore in either name binds',
    source: ['Matrix2', 'Matrix3', 'Matrix_Row', 'MatrixColumn', 'Matrix4'].map((name) => `export class ${name} {}`),
    expected: [],
  },
  {
    label: 'a digit after the common prefix binds Matrix2 and MatrixColumn',
    source: ['export class Matrix2 {}', 'export class MatrixColumn {}'],
    options: { maxConcerns: 1 },
    expected: [],
  },
  {
    label: 'an underscore after the common prefix binds Matrix_Row and MatrixColumn',
    source: ['export class Matrix_Row {}', 'export class MatrixColumn {}'],
    options: { maxConcerns: 1 },
    expected: [],
  },
  {
    label: 'a short common prefix before an underscore still leaves separate concerns',
    source: ['MAX_TOKEN', 'MAX_LIMIT', 'MAX_MODE', 'MAX_ROOT', 'MAX_STYLE'].map((name) => `export class ${name} {}`),
    expected: ['holding-pen-concerns'],
  },
  {
    label: 'an exact READ prefix inside uppercase words trims back to REA and leaves separate concerns',
    source: ['READABLE', 'READONLY', 'READEPT', 'READFAST', 'READJUST'].map((name) => `export class ${name} {}`),
    expected: ['holding-pen-concerns'],
  },
  {
    label: 'a longer CONTE prefix inside uppercase words trims back to CONT and binds the concepts',
    source: ['CONTENT_TYPE', 'CONTEXT_ROOT', 'CONTEST_ID', 'CONTEMPT_LEVEL', 'CONTEND_FLAG'].map(
      (name) => `export class ${name} {}`,
    ),
    expected: [],
  },
  {
    label: 'definition mentions bind a chain of exported concepts',
    source: names.map(
      (name, index) =>
        `export class ${name} { next() { return ${index < 4 ? `new ${names[index + 1]}()` : 'null'}; } }`,
    ),
    expected: [],
  },
  {
    label: 'a private collaborator can demonstrate the shared concern',
    source: [...independent, `function assemble() { return [${names.map((name) => `new ${name}()`).join(', ')}]; }`],
    expected: [],
  },
  {
    label: 'shadowed names do not invent relations between exported concepts',
    source: [...independent, `function assemble(${names.join(', ')}) { return [${names.join(', ')}]; }`],
    expected: ['holding-pen-concerns'],
  },
  {
    label: 'an export list does not manufacture semantic cohesion',
    source: [...names.map((name) => `class ${name} {}`), `export { ${names.join(', ')} };`],
    expected: ['holding-pen-concerns'],
  },
  {
    label: 'exported functions are public concepts in JavaScript',
    source: ['anchor', 'beacon', 'compass', 'delta', 'echo'].map((name) => `export function ${name}() {}`),
    expected: ['holding-pen-concerns'],
  },
  {
    label: 'CommonJS export assembly also does not manufacture cohesion',
    path: 'domain.cjs',
    source: [...names.map((name) => `class ${name} {}`), `module.exports = { ${names.join(', ')} };`],
    expected: ['holding-pen-concerns'],
  },
  {
    label: 'an explicitly configured concern bound is respected',
    source: independent.slice(0, 3),
    options: { maxConcerns: 2 },
    expected: ['holding-pen-concerns'],
  },
  {
    label: 'consumer vocabulary can declare an additional generic container name',
    path: 'catalog.mjs',
    source: independent.slice(0, 3),
    options: { containerStems: ['catalog'] },
    expected: ['holding-pen-container'],
  },
]) {
  test(`holding-pen cohesion: ${label}`, () => {
    const findings = holdingPenFindings(source.join('\n'), path, options);
    assert.deepEqual(
      findings.map(({ code }) => code),
      expected,
    );
    for (const finding of findings) {
      assert.equal(finding.path, path);
      assert.ok(Number.isInteger(finding.line) && finding.line > 0);
      assert.equal(typeof finding.message, 'string');
    }
  });
}

for (const { label, path, source } of [
  {
    label: 'an ES module re-exporting an imported binding',
    path: 'types.mjs',
    source: [
      "import { Anchor } from './anchor.mjs';",
      'export class Beacon {}',
      'export class Compass {}',
      'export { Anchor };',
    ],
  },
  {
    label: 'a CommonJS module re-exporting a required binding',
    path: 'types.cjs',
    source: [
      "const Anchor = require('./anchor.cjs');",
      'class Beacon {}',
      'class Compass {}',
      'module.exports = { Anchor, Beacon, Compass };',
    ],
  },
]) {
  test(`holding-pen concepts are the module's own definitions: ${label}`, () => {
    assert.deepEqual(holdingPenFindings(source.join('\n'), path), []);
  });
}

const pen = names.map((name) => `export class ${name} {}`).join('\n');
const commonJsPen = `${names.map((name) => `class ${name} {}`).join('\n')}\nmodule.exports = { ${names.join(', ')} };`;
const collect = (sources, options) =>
  collectHoldingPens({ files: Object.keys(sources), read: (file) => sources[file], ...options });

test('the collector examines authored JavaScript outside test trees and reports each pen', () => {
  const outcome = collect({
    'tools/lib/domain.mjs': pen,
    'tools/lib/focused.mjs': 'export class Request {}\nexport class RequestBuilder {}',
    'tools/test/domain.test.mjs': pen,
    'tests/skills/lib/fixture.mjs': pen,
    'tools/lib/domain.test.mjs': pen,
    'docs/notes.md': pen,
  });
  assert.equal(outcome.lint, 'holding-pen-lint');
  assert.equal(outcome.skipped, null);
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })),
    [{ code: 'holding-pen-concerns', path: 'tools/lib/domain.mjs' }],
  );
  assert.match(outcome.summary, /2 file/u);
});

test('module roots and topical modules are both examined, independent of module-root selection', () => {
  const outcome = collect({ 'tools/feature/index.mjs': pen, 'tools/feature/topic.mjs': pen });
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })),
    [
      { code: 'holding-pen-concerns', path: 'tools/feature/index.mjs' },
      { code: 'holding-pen-concerns', path: 'tools/feature/topic.mjs' },
    ],
  );
});

test('invalid JavaScript is a located javascript-parse-error rather than a crash', () => {
  const findings = holdingPenFindings('export const = 1;', 'domain.mjs');
  assert.deepEqual(
    findings.map(({ code, path, line }) => ({ code, path, line })),
    [{ code: 'javascript-parse-error', path: 'domain.mjs', line: 1 }],
  );
});

test('a .js module is read in the mode its nearest package manifest declares', () => {
  const commonjs = collect({ 'package.json': '{}', 'lib/domain.js': commonJsPen });
  assert.deepEqual(
    commonjs.findings.map(({ code }) => code),
    ['holding-pen-concerns'],
  );
  const esm = collect({ 'package.json': '{"type":"module"}', 'lib/domain.js': pen });
  assert.deepEqual(
    esm.findings.map(({ code }) => code),
    ['holding-pen-concerns'],
  );
});

test('a reasoned file allowance exempts a pen and is echoed on every run', () => {
  const outcome = collect({
    'tools/lib/wire.mjs': `// holding-pen-lint:allow mirrors the external wire schema one-to-one\n${pen}`,
  });
  assert.deepEqual(outcome.findings, []);
  assert.ok(outcome.notes.some((note) => note.includes('tools/lib/wire.mjs') && note.includes('wire schema')));
});

test('an allowance without a reason grants nothing and is itself a defect', () => {
  const outcome = collect({ 'tools/lib/wire.mjs': `// holding-pen-lint:allow\n${pen}` });
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })).sort((a, b) => a.code.localeCompare(b.code)),
    [
      { code: 'allowance-reason-missing', path: 'tools/lib/wire.mjs' },
      { code: 'holding-pen-concerns', path: 'tools/lib/wire.mjs' },
    ],
  );
});

test('a reasoned inline allowance remains visible on a cohesive file without a staleness claim', () => {
  const outcome = collect({
    'tools/lib/request.mjs': '// holding-pen-lint:allow once held unrelated helpers\nexport class Request {}',
  });
  assert.deepEqual(outcome.findings, []);
  assert.ok(
    outcome.notes.some(
      (note) => note.includes('tools/lib/request.mjs') && note.includes('once held unrelated helpers'),
    ),
  );
});

test('an unreadable source is a located defect and the remaining files are still examined', () => {
  const outcome = collectHoldingPens({
    files: ['tools/lib/locked.mjs', 'tools/lib/domain.mjs'],
    read: (file) => {
      if (file === 'tools/lib/locked.mjs') throw new Error('permission denied');
      return pen;
    },
  });
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })),
    [
      { code: 'file-read-error', path: 'tools/lib/locked.mjs' },
      { code: 'holding-pen-concerns', path: 'tools/lib/domain.mjs' },
    ],
  );
});

test('the collector reports an auditable skip when no authored JavaScript exists outside test trees', () => {
  const outcome = collect({ 'tests/fixture.mjs': pen, 'docs/notes.md': '' });
  assert.deepEqual(outcome.findings, []);
  assert.match(outcome.skipped ?? '', /JavaScript/u);
  assert.match(outcome.skipped ?? '', /test/u);
});
