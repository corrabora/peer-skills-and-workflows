import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectModuleRoots, moduleRootFindings } from './module-root.mjs';

test('a module root permits imports and re-exports but reports an implementation', () => {
  const source = [
    "import { readFile } from 'node:fs/promises';",
    "export { writeFile } from 'node:fs/promises';",
    'function hiddenImplementation() { return 1; }',
    'export { readFile };',
  ].join('\n');
  const findings = moduleRootFindings(source, 'index.mjs');
  assert.deepEqual(
    findings.map(({ code, path, line }) => ({ code, path, line })),
    [{ code: 'module-root-definition', path: 'index.mjs', line: 3 }],
  );
});

test('each module-root finding names the kind and name of the definition it reports', () => {
  const source = [
    'function helper() {}',
    'class Store {}',
    'const limit = 4;',
    'export const shared = 1;',
    'export function exposed() {}',
  ].join('\n');
  const findings = moduleRootFindings(source, 'index.mjs');
  assert.deepEqual(
    findings.map(({ line }) => line),
    [1, 2, 3, 4, 5],
  );
  const named = ['function `helper`', 'class `Store`', 'variable `limit`', 'variable `shared`', 'function `exposed`'];
  for (const [index, description] of named.entries()) {
    assert.ok(findings[index].message.includes(description), `${description} in ${findings[index].message}`);
  }
});

test('invalid JavaScript produces a located parse finding instead of crashing root analysis', () => {
  const findings = moduleRootFindings('export const = 1;', 'index.mjs');
  assert.deepEqual(
    findings.map(({ code, path, line }) => ({ code, path, line })),
    [{ code: 'javascript-parse-error', path: 'index.mjs', line: 1 }],
  );
  assert.match(findings[0].message, /Parsing error|Unexpected token/u);
});

for (const { label, path, source, lines } of [
  {
    label: 'a directive and a default export of an imported binding declare surface',
    path: 'index.mjs',
    source: ["'use strict';", "import run from './run.mjs';", 'export default run;'],
    lines: [],
  },
  {
    label: 'a default export defining a function implements behavior',
    path: 'index.mjs',
    source: ["import run from './run.mjs';", 'export default function () {}'],
    lines: [2],
  },
  {
    label: 'a default export defining a class implements behavior',
    path: 'index.mjs',
    source: ["import run from './run.mjs';", 'export default class {}'],
    lines: [2],
  },
  {
    label: 'a default export defining a value implements behavior',
    path: 'index.mjs',
    source: ["import run from './run.mjs';", 'export default { run };'],
    lines: [2],
  },
  {
    label: 'a CommonJS root that requires and re-exports declares surface',
    path: 'index.cjs',
    source: [
      "'use strict';",
      "const run = require('./run.cjs');",
      "const { start, stop } = require('./lifecycle.cjs');",
      "module.exports = { run, start, stop, other: require('./other.cjs') };",
      "module.exports.helper = require('./helper.cjs');",
      "exports.extra = require('./extra.cjs');",
    ],
    lines: [],
  },
  {
    label: 'a CommonJS root that defines values or functions implements behavior',
    path: 'index.cjs',
    source: [
      "const run = require('./run.cjs');",
      'const limit = 4;',
      'module.exports = { run, start() {} };',
      'module.exports.extra = function () {};',
      'console.log(run);',
    ],
    lines: [2, 3, 4, 5],
  },
  {
    label: 'a CommonJS array pattern binding a required module declares surface',
    path: 'index.cjs',
    source: ["const [first, , third] = require('./parts.cjs');", 'module.exports = { first, third };'],
    lines: [],
  },
  {
    label: 'a CommonJS rest element binding a required module declares surface',
    path: 'index.cjs',
    source: ["const { run, ...rest } = require('./parts.cjs');", 'module.exports = { run, rest };'],
    lines: [],
  },
  {
    label: 'a CommonJS computed key binding a required module implements behavior',
    path: 'index.cjs',
    source: ["const { ['run']: run } = require('./parts.cjs');"],
    lines: [1],
  },
]) {
  test(`module-root classification: ${label}`, () => {
    const findings = moduleRootFindings(source.join('\n'), path);
    assert.deepEqual(
      findings.map(({ code, line }) => ({ code, line })),
      lines.map((line) => ({ code: 'module-root-definition', line })),
    );
  });
}

test('the lint examines index modules outside test trees and aggregates every root finding', () => {
  const sources = {
    'tools/feature/index.mjs': "import { run } from './run.mjs';\nexport { run };\nfunction stray() {}\n",
    'tools/legacy/index.cjs': "const run = require('./run.cjs');\nmodule.exports = { run, extra() {} };\n",
    'tools/clean/index.mjs': "export * from './parts.mjs';\n",
    'tests/fixtures/index.mjs': 'function fixture() {}\n',
    'tools/test/helpers/index.mjs': 'function helper() {}\n',
    'tools/lib/other.mjs': 'function notARoot() {}\n',
  };
  const outcome = collectModuleRoots({ files: Object.keys(sources), read: (file) => sources[file] });
  assert.equal(outcome.lint, 'module-root-lint');
  assert.equal(outcome.skipped, null);
  assert.deepEqual(
    outcome.findings.map(({ code, path, line }) => ({ code, path, line })),
    [
      { code: 'module-root-definition', path: 'tools/feature/index.mjs', line: 3 },
      { code: 'module-root-definition', path: 'tools/legacy/index.cjs', line: 2 },
    ],
  );
  assert.match(outcome.summary, /3 module root/u);
});

test('the lint reports an auditable skip naming the absent signals when no root exists', () => {
  const outcome = collectModuleRoots({ files: ['tools/lib/other.mjs', 'tests/fixtures/index.mjs'], read: () => '' });
  assert.deepEqual(outcome.findings, []);
  assert.match(outcome.skipped ?? '', /index/u);
  assert.match(outcome.skipped ?? '', /test/u);
});

test('package main and exports do not turn topical modules into declaration-only roots', () => {
  const sources = {
    'package.json': JSON.stringify({
      main: './lib/main.mjs',
      exports: { '.': './lib/main.mjs', './feature/*': './lib/*.mjs' },
    }),
    'lib/main.mjs': 'export function implementation() {}',
    'lib/feature.mjs': 'export class Feature {}',
    'surface/index.mjs': 'export const misplaced = 1;',
  };
  const reads = [];
  const outcome = collectModuleRoots({
    files: Object.keys(sources),
    read: (file) => {
      reads.push(file);
      return sources[file];
    },
  });
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })),
    [{ code: 'module-root-definition', path: 'surface/index.mjs' }],
  );
  assert.equal(reads.includes('lib/main.mjs'), false);
  assert.equal(reads.includes('lib/feature.mjs'), false);
  assert.match(outcome.summary, /1 module root/u);
});

test('an index.ts root is parsed as TypeScript: type re-exports declare surface and an interface is a definition', () => {
  const sources = {
    'src/index.ts': [
      "import type { Shape } from './shape.js';",
      'export type { Shape };',
      "export type { Size } from './size.js';",
      "export { type Color, paint } from './color.js';",
      'export interface Local { size: number }',
    ].join('\n'),
  };
  const outcome = collectModuleRoots({ files: Object.keys(sources), read: (file) => sources[file] });
  assert.deepEqual(
    outcome.findings.map(({ code, path, line }) => ({ code, path, line })),
    [{ code: 'module-root-definition', path: 'src/index.ts', line: 5 }],
  );
  assert.ok(outcome.findings.some(({ message }) => message.includes('interface `Local`')));
  assert.match(outcome.summary, /1 module root/u);
});

test('TypeScript import-equals and an export assignment of that import declare surface', () => {
  const source = "import run = require('./run.js');\nexport = run;";
  assert.deepEqual(moduleRootFindings(source, 'index.ts'), []);
});

test('an exported TypeScript import-equals of a module re-exports it, while an exported namespace alias is a definition', () => {
  const source = "export import run = require('./run.js');\nexport import alias = Local.Member;";
  assert.deepEqual(
    moduleRootFindings(source, 'index.ts').map(({ code, line }) => ({ code, line })),
    [{ code: 'module-root-definition', line: 2 }],
  );
});

test('TypeScript definition diagnostics name the alias, enum, namespace and declared function', () => {
  const source = [
    'export type Shape = { size: number };',
    'export enum Color { Red }',
    'export namespace Local { export const value = 1; }',
    'export declare function compute(): void;',
  ].join('\n');
  const findings = moduleRootFindings(source, 'index.ts');
  assert.deepEqual(
    findings.map(({ code, line }) => ({ code, line })),
    [1, 2, 3, 4].map((line) => ({ code: 'module-root-definition', line })),
  );
  const descriptions = ['type alias `Shape`', 'enum `Color`', 'namespace `Local`', 'function `compute`'];
  for (const [index, description] of descriptions.entries()) {
    assert.ok(findings[index].message.startsWith(description), findings[index].message);
  }
});

test('a TypeScript export assignment of a local value is a definition', () => {
  const findings = moduleRootFindings('const run = 1;\nexport = run;', 'index.ts');
  assert.deepEqual(
    findings.map(({ code, line }) => ({ code, line })),
    [1, 2].map((line) => ({ code: 'module-root-definition', line })),
  );
});

test('a TypeScript syntax error is reported at the line the compiler diagnoses', () => {
  const source = ["import a from './a.js';", 'export { a };', 'export interface = {};'].join('\n');
  const findings = moduleRootFindings(source, 'index.ts');
  assert.deepEqual(
    findings.map(({ code, path, line }) => ({ code, path, line })),
    [{ code: 'typescript-parse-error', path: 'index.ts', line: 3 }],
  );
  assert.ok(findings[0].message.length > 0, 'the compiler diagnostic text is carried');
});

test('a TypeScript default export declares surface only when it exports an imported binding', () => {
  assert.deepEqual(moduleRootFindings("import a from './a.js';\nexport default a;", 'index.ts'), []);
  const findings = moduleRootFindings('const b = 1;\nexport default b;\nexport default 1;', 'index.ts');
  assert.deepEqual(
    findings.map(({ code, line }) => ({ code, line })),
    [1, 2, 3].map((line) => ({ code: 'module-root-definition', line })),
  );
});

// Parentheses group an expression without defining anything, so a
// parenthesized imported binding still declares the surface; a local binding,
// a member access or an assertion inside them remains a definition.
for (const { label, source, lines } of [
  {
    label: 'a parenthesized default export of an import',
    source: "import a from './a.js';\nexport default (a);",
    lines: [],
  },
  {
    label: 'a nested parenthesized default export of an import',
    source: "import a from './a.js';\nexport default ((a));",
    lines: [],
  },
  {
    label: 'a parenthesized export assignment of an import',
    source: "import run = require('./run.js');\nexport = (run);",
    lines: [],
  },
  {
    label: 'a nested parenthesized export assignment of an import',
    source: "import run = require('./run.js');\nexport = ((run));",
    lines: [],
  },
  { label: 'a parenthesized local default export', source: 'const b = 1;\nexport default (b);', lines: [1, 2] },
  { label: 'a parenthesized local export assignment', source: 'const run = 1;\nexport = (run);', lines: [1, 2] },
  {
    label: 'a parenthesized member of an import',
    source: "import a from './a.js';\nexport default (a.b);",
    lines: [2],
  },
  {
    label: 'a parenthesized computed member of an import',
    source: "import a from './a.js';\nexport = (a['b']);",
    lines: [2],
  },
  {
    label: 'a parenthesized assertion of an import',
    source: "import a from './a.js';\nexport default (a as unknown);",
    lines: [2],
  },
]) {
  test(`TypeScript root classification: ${label}`, () => {
    assert.deepEqual(
      moduleRootFindings(source, 'index.ts').map(({ code, line }) => ({ code, line })),
      lines.map((line) => ({ code: 'module-root-definition', line })),
    );
  });
}

test('TypeScript namespace and default imports re-exported under any name declare surface; an unimported name does not', () => {
  const source = [
    "import * as ns from './n.js';",
    "import d from './d.js';",
    'export { ns, d as other };',
    'export {};',
  ].join('\n');
  assert.deepEqual(moduleRootFindings(source, 'index.ts'), []);
  assert.deepEqual(
    moduleRootFindings('export { missing };', 'index.ts').map(({ code, line }) => ({ code, line })),
    [{ code: 'module-root-definition', line: 1 }],
  );
});

test('TypeScript directives declare surface only in the prologue, and leading comments do not move a finding', () => {
  const findings = moduleRootFindings('"use strict";\nrun();\n"late";', 'index.ts');
  assert.deepEqual(
    findings.map(({ code, line }) => ({ code, line })),
    [2, 3].map((line) => ({ code: 'module-root-definition', line })),
  );
  assert.deepEqual(
    moduleRootFindings('// note\n/* block */\nexport const x = 1;', 'index.ts').map(({ line }) => line),
    [3],
  );
});

test('TypeScript diagnostics name a dotted namespace, a global augmentation and an ambient module', () => {
  const source = [
    'namespace A.B.C { export const value = 1; }',
    'declare global { interface Window { peer: string } }',
    "declare module 'peer' { export const value: number; }",
  ].join('\n');
  const descriptions = moduleRootFindings(source, 'index.ts').map(({ message }) => message.split(' implements')[0]);
  assert.deepEqual(descriptions, ['namespace `A.B.C`', 'global augmentation', 'module `peer`']);
});

test('an index.ts root is parsed as a module whatever its package type declares', () => {
  const sources = {
    'package.json': JSON.stringify({ type: 'commonjs' }),
    'index.ts': "export { run } from './run.js';\nexport type { Shape } from './shape.js';",
  };
  const outcome = collectModuleRoots({ files: Object.keys(sources), read: (file) => sources[file] });
  assert.deepEqual(outcome.findings, []);
  assert.match(outcome.summary, /1 module root/u);
});

test('index files with extensions outside the root set are not selected or read', () => {
  const files = ['index.d.ts', 'types/index.d.ts', 'index.mts', 'index.cts', 'index.tsx', 'index.jsx', 'main.ts'];
  const reads = [];
  const outcome = collectModuleRoots({
    files,
    read: (file) => {
      reads.push(file);
      return 'export const implementation = 1;';
    },
  });
  assert.deepEqual(outcome.findings, []);
  assert.deepEqual(reads, []);
  assert.match(outcome.skipped ?? '', /index/u);
});

test('JavaScript roots use the nearest package type, while mjs and cjs keep their explicit modes', () => {
  const sources = {
    'package.json': JSON.stringify({ type: 'module' }),
    'index.js': 'import run from "./run.js"; export default run;',
    'common/package.json': JSON.stringify({ type: 'commonjs' }),
    'common/index.js': 'const run = require("./run.js"); module.exports = run;',
    'common/esm/package.json': JSON.stringify({ type: 'module' }),
    'common/esm/index.js': 'export { run } from "./run.js";',
    'reset/package.json': JSON.stringify({ private: true }),
    'reset/index.js': 'const run = require("./run.js"); module.exports = run;',
    'index.cjs': 'const run = require("./run.cjs"); module.exports = run;',
    'common/index.mjs': 'export { run } from "./run.mjs";',
  };
  const outcome = collectModuleRoots({ files: Object.keys(sources), read: (file) => sources[file] });
  assert.deepEqual(outcome.findings, []);
  assert.equal(outcome.skipped, null);
  assert.match(outcome.summary, /6 module root/u);
});

test('a malformed manifest an index.js depends on is reported and its root noted, while independent roots are checked', () => {
  const sources = {
    'package.json': '{',
    'index.js': 'function implementation() {}',
    'nested/package.json': '{',
    'nested/index.js': 'function implementation() {}',
    'valid/package.json': JSON.stringify({ type: 'module' }),
    'valid/index.js': "export { run } from './run.js';",
    'unrelated/package.json': '{',
    'explicit/index.mjs': 'function implementation() {}',
  };
  const reads = [];
  const outcome = collectModuleRoots({
    files: Object.keys(sources),
    read: (file) => {
      reads.push(file);
      return sources[file];
    },
  });
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })).sort((a, b) => a.path.localeCompare(b.path)),
    [
      { code: 'module-root-definition', path: 'explicit/index.mjs' },
      { code: 'manifest-parse-error', path: 'nested/package.json' },
      { code: 'manifest-parse-error', path: 'package.json' },
    ],
  );
  assert.equal(reads.includes('unrelated/package.json'), false);
  assert.ok(reads.includes('valid/package.json'));
  for (const root of ['index.js', 'nested/index.js']) {
    assert.ok(
      outcome.notes.some((note) => note.startsWith(`${root}: not examined`)),
      root,
    );
  }
  assert.ok(outcome.notes.some((note) => /incomplete/u.test(note)));
});

test('an unreadable manifest an index.js depends on is a located failure rather than an inapplicable pass', () => {
  const outcome = collectModuleRoots({
    files: ['package.json', 'index.js'],
    read: (file) => {
      if (file === 'package.json') throw new Error('permission denied');
      return 'function implementation() {}';
    },
  });
  assert.deepEqual(
    outcome.findings.map(({ code, path, line }) => ({ code, path, line })),
    [{ code: 'file-read-error', path: 'package.json', line: 1 }],
  );
  assert.ok(outcome.notes.some((note) => note.startsWith('index.js: not examined')));
  assert.equal(outcome.skipped, null);
});

test('an index filename alone selects a module root', () => {
  const outcome = collectModuleRoots({ files: ['index.mjs'], read: () => 'export { run } from "./run.mjs";' });
  assert.deepEqual(outcome.findings, []);
  assert.match(outcome.summary, /1 module root/u);
  assert.equal(
    outcome.notes.some((note) => /weak/u.test(note)),
    false,
  );
});

test('package metadata is not read when no index.js needs its parse mode', () => {
  for (const roots of [[], ['index.mjs', 'common/index.cjs', 'typed/index.ts']]) {
    const sources = {
      'package.json': '{',
      'unrelated/package.json': '{',
      ...Object.fromEntries(roots.map((file) => [file, 'function misplaced() {}'])),
    };
    const reads = [];
    const outcome = collectModuleRoots({
      files: Object.keys(sources),
      read: (file) => {
        reads.push(file);
        return sources[file];
      },
    });
    assert.equal(
      reads.some((file) => file.endsWith('package.json')),
      false,
    );
    assert.deepEqual(
      outcome.findings.map(({ code }) => code),
      roots.map(() => 'module-root-definition'),
    );
  }
});

test('a reasoned module-root allowance exempts the root and is echoed on every run', () => {
  const sources = {
    'index.mjs': '// module-root-lint:allow split planned; the layout change lands next\nfunction stray() {}\n',
    'clean/index.mjs': "// module-root-lint:allow no longer needed\nexport * from './parts.mjs';\n",
  };
  const outcome = collectModuleRoots({ files: Object.keys(sources), read: (file) => sources[file] });
  assert.deepEqual(outcome.findings, []);
  assert.ok(outcome.notes.some((note) => note.includes('index.mjs') && note.includes('split planned')));
  assert.ok(outcome.notes.some((note) => note.includes('clean/index.mjs') && note.includes('no longer needed')));
});

test('a reasonless or late module-root allowance grants nothing', () => {
  const sources = {
    'bare/index.mjs': '// module-root-lint:allow\nfunction stray() {}\n',
    'late/index.mjs': `${'\n'.repeat(40)}// module-root-lint:allow too late\nfunction stray() {}\n`,
  };
  const outcome = collectModuleRoots({ files: Object.keys(sources), read: (file) => sources[file] });
  assert.deepEqual(
    outcome.findings
      .map(({ code, path, line }) => ({ code, path, line }))
      .sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line),
    [
      { code: 'allowance-reason-missing', path: 'bare/index.mjs', line: 1 },
      { code: 'module-root-definition', path: 'bare/index.mjs', line: 2 },
      { code: 'module-root-definition', path: 'late/index.mjs', line: 42 },
    ],
  );
});
