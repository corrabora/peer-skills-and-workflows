import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SPAWN_LIMIT_MS, spawnLimited } from './test-spawn.mjs';

// A spawned child that is killed, at its limit or otherwise, returns no status
// and no output, which a test would report as an unrelated `null !== 0`. The
// helper throws instead, naming the command, the limit and the cause, so the
// failure says what happened. The limit guards against a hung child; it does
// not bound a slow run, and it is long enough for a loaded machine.
test('a spawned child that outlives its limit or is killed fails with its command, its limit and its cause', () => {
  assert.equal(SPAWN_LIMIT_MS, 180_000);
  const hung = ['-e', 'setTimeout(() => {}, 60_000)'];
  assert.throws(
    () => spawnLimited(process.execPath, hung, { timeout: 300 }),
    (error) => {
      for (const part of [process.execPath, 'setTimeout', '300 ms', 'ETIMEDOUT'])
        assert.ok(error.message.includes(part), `${part}: ${error.message}`);
      return true;
    },
  );
  if (process.platform !== 'win32') {
    assert.throws(
      () => spawnLimited(process.execPath, ['-e', "process.kill(process.pid, 'SIGKILL')"], {}),
      (error) => {
        for (const part of [process.execPath, `${SPAWN_LIMIT_MS} ms`, 'SIGKILL'])
          assert.ok(error.message.includes(part), `${part}: ${error.message}`);
        return true;
      },
    );
  }
  const finished = spawnLimited(process.execPath, ['-e', "console.log('done')"], { encoding: 'utf8' });
  assert.equal(finished.status, 0);
  assert.equal(finished.stdout, 'done\n');
});

// A caller that words a failure for a child that ran out of time must tell
// that kill from every other: the error carries `limit`, the limit in
// milliseconds, only when the child was killed at it.
test('only a child killed at its limit fails with the limit it ran out of', () => {
  const hung = ['-e', 'setTimeout(() => {}, 60_000)'];
  assert.throws(
    () => spawnLimited(process.execPath, hung, { timeout: 300 }),
    (error) => {
      assert.equal(error.limit, 300);
      return true;
    },
  );
  assert.throws(
    () => spawnLimited(process.execPath, hung, { timeout: 300, killSignal: 'SIGTERM' }),
    (error) => {
      assert.equal(error.limit, 300, 'a different kill signal is still the limit');
      return true;
    },
  );
  if (process.platform !== 'win32') {
    assert.throws(
      () => spawnLimited(process.execPath, ['-e', "process.kill(process.pid, 'SIGKILL')"]),
      (error) => {
        assert.ok(error.message.includes('SIGKILL'), error.message);
        assert.equal(Object.hasOwn(error, 'limit'), false, 'a signal that is not the limit carries no limit');
        return true;
      },
    );
  }
  assert.throws(
    () => spawnLimited('this-command-does-not-exist-anywhere', []),
    (error) => {
      assert.ok(error.message.includes('ENOENT'), error.message);
      assert.equal(Object.hasOwn(error, 'limit'), false, 'a child that could not run carries no limit');
      return true;
    },
  );
});
