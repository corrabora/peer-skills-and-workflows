import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnLimited } from '../test-spawn.mjs';
import { examineWithoutBlocking } from './test-entry-access.mjs';

// An examination that ran out of time opened the entry and waited for a
// writer, so only that failure is reworded to say so; any other failure is
// the examination's own and reaches the test unchanged.
test('an examination that ran out of time is reported as one that waited on the entry, and no other failure is reworded', () => {
  const hung = ['-e', 'setTimeout(() => {}, 60_000)'];
  assert.throws(
    () => examineWithoutBlocking('a FIFO', () => spawnLimited(process.execPath, hung, { timeout: 300 })),
    (error) => {
      assert.match(error.message, /^the examination of a FIFO did not return: it opened the entry and waited/u);
      assert.ok(error.message.includes('300 ms'), error.message);
      assert.equal(error.cause?.limit, 300);
      return true;
    },
  );
  for (const failure of [
    (() => {
      try {
        spawnLimited('this-command-does-not-exist-anywhere', []);
      } catch (error) {
        return error;
      }
      throw new Error('spawnLimited must throw for a command that cannot run');
    })(),
    new Error('the examination refused the entry for another reason'),
  ]) {
    assert.throws(
      () =>
        examineWithoutBlocking('a FIFO', () => {
          throw failure;
        }),
      (error) => error === failure,
      failure.message,
    );
  }
  assert.equal(
    examineWithoutBlocking('a FIFO', () => 'refused'),
    'refused',
  );
});
