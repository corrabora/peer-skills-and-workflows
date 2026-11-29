import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCheckSuite } from './runner.mjs';

function harness() {
  const logged = [];
  const spawned = [];
  return {
    logged,
    spawned,
    io: {
      log: (line) => logged.push(line),
      spawn: (command, args) => {
        spawned.push([command, ...args]);
        return { status: 0 };
      },
    },
  };
}

test('selecting an unregistered check is an error and runs nothing', () => {
  const { logged, spawned, io } = harness();
  const registry = [{ name: 'eslint', command: 'node', args: ['tools/lint.mjs'] }];
  const status = runCheckSuite(registry, ['--only=eslnt'], io);
  assert.equal(status, 1);
  assert.deepEqual(spawned, []);
  assert.ok(
    logged.some((line) => line.includes('eslnt')),
    logged.join('\n'),
  );
});

test('a valid selection executes only the selected registered check with its declared arguments', () => {
  const { spawned, io } = harness();
  const registry = [
    { name: 'eslint', command: 'node', args: ['tools/lint.mjs'] },
    { name: 'metadata', command: 'node', args: ['tools/validate.mjs'] },
  ];
  assert.equal(runCheckSuite(registry, ['--only=metadata'], io), 0);
  assert.deepEqual(spawned, [['node', 'tools/validate.mjs']]);
});

test('a failing check fails the suite after every later independent check still runs', () => {
  const { logged, spawned, io } = harness();
  io.spawn = (command, args) => {
    spawned.push([command, ...args]);
    return { status: args[0] === 'tools/validate.mjs' ? 1 : 0 };
  };
  const registry = [
    { name: 'metadata', command: 'node', args: ['tools/validate.mjs'] },
    { name: 'references', command: 'node', args: ['tools/references.mjs'] },
  ];
  assert.equal(runCheckSuite(registry, [], io), 1);
  assert.deepEqual(spawned, [
    ['node', 'tools/validate.mjs'],
    ['node', 'tools/references.mjs'],
  ]);
  assert.ok(
    logged.some((line) => line.includes('metadata') && line.includes('failed')),
    logged.join('\n'),
  );
});

for (const { label, verdict, status, diagnostic } of [
  {
    label: 'with a specific rationale',
    verdict: { applies: false, rationale: 'no module roots or library entry points exist' },
    status: 0,
    diagnostic: /no module roots or library entry points exist/u,
  },
  {
    label: 'without a rationale',
    verdict: { applies: false },
    status: 1,
    diagnostic: /rationale/u,
  },
  {
    label: 'with an empty rationale',
    verdict: { applies: false, rationale: '   ' },
    status: 1,
    diagnostic: /rationale/u,
  },
  {
    label: 'as an unexplained boolean',
    verdict: false,
    status: 1,
    diagnostic: /rationale/u,
  },
]) {
  test(`an inapplicable check ${label} is not executed and has an auditable disposition`, () => {
    const { logged, spawned, io } = harness();
    const registry = [{ name: 'roots', command: 'node', args: ['roots.mjs'], applies: () => verdict }];
    assert.equal(runCheckSuite(registry, [], io), status);
    assert.deepEqual(spawned, []);
    assert.ok(
      logged.some((line) => line.includes('roots') && diagnostic.test(line)),
      logged.join('\n'),
    );
  });
}

for (const { label, advisory, result, status, diagnostic } of [
  {
    label: 'a required check that cannot start fails the suite and names the spawn error',
    advisory: false,
    result: { status: null, error: new Error('spawn node ENOENT') },
    status: 1,
    diagnostic: /spawn node ENOENT/u,
  },
  {
    label: 'an advisory check that reports problems warns without failing the suite',
    advisory: true,
    result: { status: 1 },
    status: 0,
    diagnostic: /advisory/u,
  },
  {
    label: 'an advisory check that cannot start warns with the spawn error without failing the suite',
    advisory: true,
    result: { status: null, error: new Error('spawn node ENOENT') },
    status: 0,
    diagnostic: /spawn node ENOENT.*advisory|advisory.*spawn node ENOENT/u,
  },
]) {
  test(label, () => {
    const { logged, spawned, io } = harness();
    io.spawn = (command, args) => {
      spawned.push([command, ...args]);
      return args[0] === 'state.mjs' ? result : { status: 0 };
    };
    const registry = [
      { name: 'build-state', command: 'node', args: ['state.mjs'], advisory },
      { name: 'metadata', command: 'node', args: ['tools/validate.mjs'] },
    ];
    assert.equal(runCheckSuite(registry, [], io), status);
    assert.deepEqual(spawned, [
      ['node', 'state.mjs'],
      ['node', 'tools/validate.mjs'],
    ]);
    assert.ok(
      logged.some((line) => line.includes('build-state') && diagnostic.test(line)),
      logged.join('\n'),
    );
  });
}

test('explicit skips execute the remaining checks and explain the requested scope', () => {
  const { logged, spawned, io } = harness();
  const registry = [
    { name: 'format', command: 'node', args: ['format.mjs'] },
    { name: 'metadata', command: 'node', args: ['metadata.mjs'] },
  ];
  assert.equal(runCheckSuite(registry, ['--skip=format'], io), 0);
  assert.deepEqual(spawned, [['node', 'metadata.mjs']]);
  assert.ok(logged.some((line) => line.includes('format') && line.includes('--skip')));
});

for (const argv of [['--skip=typo'], ['--onyl=format']]) {
  test(`invalid selection ${argv[0]} fails before executing anything`, () => {
    const { logged, spawned, io } = harness();
    const registry = [{ name: 'format', command: 'node', args: ['format.mjs'] }];
    assert.equal(runCheckSuite(registry, argv, io), 1);
    assert.deepEqual(spawned, []);
    assert.ok(logged.some((line) => line.includes(argv[0].includes('typo') ? 'typo' : '--onyl')));
  });
}

test('all independent registry defects are reported before any check is executed', () => {
  const { logged, spawned, io } = harness();
  const registry = [
    { name: '', command: 'node' },
    { name: 'duplicate', command: 'node' },
    { name: 'duplicate', command: 'node' },
    { name: 'missing-command' },
    { name: 'bad-arguments', command: 'node', args: 'not-an-argument-array' },
  ];
  assert.equal(runCheckSuite(registry, [], io), 1);
  assert.deepEqual(spawned, []);
  // Each defect is reported by its own line, so a rule that stopped reporting
  // cannot hide behind another rule's message.
  for (const diagnostic of [
    'lint: registry entry 1 needs a non-empty name',
    'lint: duplicate check name duplicate',
    'lint: check missing-command needs a command',
    'lint: check bad-arguments needs args to be an array of strings',
  ]) {
    assert.ok(logged.includes(diagnostic), `${diagnostic}\n${logged.join('\n')}`);
  }
});

test('malformed prerequisite shapes and independent registry defects are reported together', () => {
  const { logged, spawned, io } = harness();
  const registry = [
    { name: 'toolchain', command: 'node' },
    { name: 'numeric-prerequisite', command: 'node', requires: 42 },
    { name: 'string-prerequisite', command: 'node', requires: 'toolchain' },
    { name: 'missing-command' },
  ];
  assert.equal(runCheckSuite(registry, [], io), 1);
  assert.deepEqual(spawned, []);
  assert.deepEqual(logged, [
    'lint: check numeric-prerequisite needs requires to be an array of check names',
    'lint: check string-prerequisite needs requires to be an array of check names',
    'lint: check missing-command needs a command',
  ]);
});

test('a hole in the registry or in supplied args is a registry defect reported with an independent defect', () => {
  const { logged, spawned, io } = harness();
  // Assigning past the end leaves a hole, which no array literal may hold under the lint.
  const args = ['first.mjs'];
  args[2] = 'third.mjs';
  const registry = [{ name: 'gapped-arguments', command: 'node', args }];
  registry[2] = { name: 'missing-command' };
  assert.equal(runCheckSuite(registry, [], io), 1);
  assert.deepEqual(spawned, []);
  assert.deepEqual(logged, [
    'lint: check gapped-arguments needs args to be an array of strings',
    'lint: registry entry 2 needs a non-empty name',
    'lint: check entry 2 needs a command',
    'lint: check missing-command needs a command',
  ]);
});

test('a nonboolean advisory flag is a registry defect reported with an independent defect', () => {
  const { logged, spawned, io } = harness();
  // Only `advisory: true` downgrades a failure; the string "false" would be truthy.
  const registry = [{ name: 'string-advisory', command: 'node', advisory: 'false' }, { name: 'missing-command' }];
  assert.equal(runCheckSuite(registry, [], io), 1);
  assert.deepEqual(spawned, []);
  assert.deepEqual(logged, [
    'lint: check string-advisory needs advisory to be a boolean',
    'lint: check missing-command needs a command',
  ]);
});

// A prerequisite must be a check registered before its dependent, so that it
// has run, or been skipped, by the time the dependent is considered.
test('a check that requires a later or an unregistered check is a registry defect and nothing runs', () => {
  const { logged, spawned, io } = harness();
  const registry = [
    { name: 'early', command: 'node', requires: ['late'] },
    { name: 'late', command: 'node' },
    { name: 'misspelled', command: 'node', requires: ['unknown'] },
  ];
  assert.equal(runCheckSuite(registry, [], io), 1);
  assert.deepEqual(spawned, [], 'no check runs');
  for (const diagnostic of [
    'lint: check early requires late, which is not registered before it',
    'lint: check misspelled requires unknown, which is not registered before it',
  ]) {
    assert.ok(logged.includes(diagnostic), `${diagnostic}\n${logged.join('\n')}`);
  }
});

for (const site of ['applicability', 'spawn']) {
  test(`an exception during ${site} is reported while a later independent check still runs`, () => {
    const { logged, spawned, io } = harness();
    const broken = { name: 'broken', command: 'node', args: ['broken.mjs'] };
    if (site === 'applicability') {
      broken.applies = () => {
        throw new Error('scope cannot be read');
      };
    } else {
      io.spawn = (command, args) => {
        spawned.push([command, ...args]);
        if (args[0] === 'broken.mjs') throw new Error('execution cannot start');
        return { status: 0 };
      };
    }
    const registry = [broken, { name: 'metadata', command: 'node', args: ['metadata.mjs'] }];
    assert.equal(runCheckSuite(registry, [], io), 1);
    assert.ok(spawned.some((entry) => entry[1] === 'metadata.mjs'));
    assert.ok(logged.some((line) => line.includes('broken') && line.includes('cannot')));
  });
}

test('a failed prerequisite blocks only its declared dependents and names why they did not run', () => {
  const { logged, spawned, io } = harness();
  io.spawn = (command, args) => {
    spawned.push([command, ...args]);
    return { status: args[0] === 'toolchain.mjs' ? 1 : 0 };
  };
  const registry = [
    { name: 'toolchain', command: 'node', args: ['toolchain.mjs'] },
    { name: 'ast', command: 'node', args: ['ast.mjs'], requires: ['toolchain'] },
    { name: 'metadata', command: 'node', args: ['metadata.mjs'] },
  ];
  assert.equal(runCheckSuite(registry, [], io), 1);
  assert.deepEqual(spawned, [
    ['node', 'toolchain.mjs'],
    ['node', 'metadata.mjs'],
  ]);
  assert.ok(logged.some((line) => line.includes('ast') && line.includes('toolchain') && /not run|blocked/u.test(line)));
});

test('a blocked prerequisite blocks its dependent while an independent check and a selected leaf can run', () => {
  const registry = [
    {
      name: 'root',
      command: 'node',
      args: ['root.mjs'],
      applies: () => {
        throw new Error('scope cannot be read');
      },
    },
    { name: 'middle', command: 'node', args: ['middle.mjs'], requires: ['root'] },
    { name: 'leaf', command: 'node', args: ['leaf.mjs'], requires: ['middle'] },
    { name: 'independent', command: 'node', args: ['independent.mjs'] },
  ];
  const run = (argv) => {
    const { spawned, io } = harness();
    const outcomes = [];
    io.observe = ({ name, outcome }) => outcomes.push([name, outcome]);
    return { status: runCheckSuite(registry, argv, io), spawned, outcomes };
  };
  assert.deepEqual(run([]), {
    status: 1,
    spawned: [['node', 'independent.mjs']],
    outcomes: [
      ['root', 'failed'],
      ['middle', 'blocked'],
      ['leaf', 'blocked'],
      ['independent', 'passed'],
    ],
  });
  assert.deepEqual(run(['--only=leaf']), {
    status: 0,
    spawned: [['node', 'leaf.mjs']],
    outcomes: [['leaf', 'passed']],
  });
});

test('the completion summary accounts for checks that actually ran', () => {
  const { logged, io } = harness();
  const registry = [
    { name: 'format', command: 'node', args: ['format.mjs'] },
    { name: 'metadata', command: 'node', args: ['metadata.mjs'] },
  ];
  assert.equal(runCheckSuite(registry, [], io), 0);
  assert.ok(
    logged.some((line) => /2.*(?:ran|executed|checked|registered)/u.test(line)),
    logged.join('\n'),
  );
});

test('an observer receives every considered outcome while injected stdio preserves the default verdict and text', () => {
  const registry = [
    { name: 'pass', command: 'node', args: ['pass.mjs'] },
    { name: 'fail', command: 'node', args: ['fail.mjs'] },
    { name: 'blocked', command: 'node', requires: ['fail'] },
    { name: 'skip', command: 'node', applies: () => ({ applies: false, rationale: 'no applicable inputs' }) },
    { name: 'advice', command: 'node', args: ['advice.mjs'], advisory: true },
  ];
  const execute = (observed) => {
    const logged = [];
    const events = [];
    const stdio = [];
    const io = {
      log: (line) => logged.push(line),
      spawn: (command, args, options) => {
        stdio.push(options.stdio);
        return { status: args[0] === 'pass.mjs' ? 0 : 2, signal: null };
      },
    };
    if (observed) {
      io.observe = (event) => events.push(event);
      io.stdio = () => ['ignore', 91, 92];
    }
    return { status: runCheckSuite(registry, [], io), logged, events, stdio };
  };
  const normal = execute(false);
  const observed = execute(true);
  assert.equal(observed.status, normal.status);
  assert.deepEqual(observed.logged, normal.logged);
  assert.deepEqual(
    observed.events.map(({ name, outcome }) => ({ name, outcome })),
    [
      { name: 'pass', outcome: 'passed' },
      { name: 'fail', outcome: 'failed' },
      { name: 'blocked', outcome: 'blocked' },
      { name: 'skip', outcome: 'skipped' },
      { name: 'advice', outcome: 'failed' },
    ],
  );
  assert.deepEqual(
    observed.stdio,
    Array.from({ length: 3 }, () => ['ignore', 91, 92]),
  );
  assert.deepEqual(
    observed.events.map(({ status }) => status),
    [0, 2, null, null, 2],
  );
  assert.equal(observed.events[3].rationale, 'no applicable inputs');
  assert.equal(observed.events[4].advisory, true);
  for (const event of observed.events) {
    assert.equal(event.signal, null);
    assert.ok(Number.isFinite(event.durationMs) && event.durationMs >= 0);
  }
});
