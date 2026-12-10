import { antigravityFullTranscriptPath } from './antigravity-instructions.mjs';

export const ANTIGRAVITY_HOOK_GROUP = 'peer-successor';
export const ANTIGRAVITY_HOOK_EVENTS = Object.freeze(['SessionStart', 'PreInvocation', 'Stop']);

export function antigravityHookDefinitions(command) {
  return {
    [ANTIGRAVITY_HOOK_GROUP]: Object.fromEntries(
      ANTIGRAVITY_HOOK_EVENTS.map((event) => [event, [{ type: 'command', command }]]),
    ),
  };
}

const adapters = {
  antigravity(event) {
    if (typeof event.conversationId !== 'string' || !event.conversationId.trim()) {
      throw new Error('Antigravity hook input needs conversationId');
    }
    if (event.rootConversationId !== event.conversationId) return null;
    const name = event.hookEventName;
    if (!ANTIGRAVITY_HOOK_EVENTS.includes(name)) throw new Error(`unsupported hook event ${name}`);
    if (name === 'PreInvocation' && event.invocationNum !== 0) return null;
    if (name === 'Stop' && (event.executionNum !== 0 || event.continuationActive !== false || event.fullyIdle !== true))
      return null;
    return {
      name,
      session: event.conversationId,
      transcript: event.transcriptPath,
      ownerTranscript: antigravityFullTranscriptPath,
      stepCount: event.initialNumSteps,
      persistent: true,
      output: (message, continueOnStop) =>
        name === 'Stop'
          ? continueOnStop
            ? { decision: 'continue', reason: message }
            : {}
          : { injectSteps: [{ systemMessage: { systemMessage: message } }] },
    };
  },
  legacy(event) {
    if (typeof event.session_id !== 'string' || !event.session_id.trim()) {
      throw new Error('hook input needs session_id');
    }
    const name = event.hook_event_name;
    if (!['SessionStart', 'UserPromptSubmit', 'Stop'].includes(name)) throw new Error(`unsupported hook event ${name}`);
    return {
      name,
      session: event.session_id,
      transcript: event.transcript_path,
      ownerTranscript: (log) => log,
      output: (message, continueOnStop) =>
        name === 'Stop'
          ? continueOnStop && !event.stop_hook_active
            ? { decision: 'block', reason: message }
            : {}
          : { hookSpecificOutput: { hookEventName: name, additionalContext: message } },
    };
  },
};

/**
 * Decode one hook input from `engine` into the event the successor acts on.
 *
 * Returns a normalized event when the input is eligible for a reminder, and
 * `null` when an Antigravity input is ignored; `hook` in `successor.mjs`
 * answers `null` with a quiet `{}`. Other engines never return `null`.
 *
 * Throws when the session identifier is missing or blank (`conversationId`
 * for Antigravity, `session_id` otherwise; input that is not an object counts
 * as empty) and when the event name is unsupported.
 *
 * Antigravity checks, in order: the identifier; ignore unless
 * `rootConversationId === conversationId`, before the event name is checked,
 * so any event from a non-root conversation is ignored; the event name; ignore
 * PreInvocation unless `invocationNum === 0`; ignore Stop unless
 * `executionNum === 0`, `continuationActive === false` and `fullyIdle === true`.
 *
 * A normalized event carries: `name` (`SessionStart`, `PreInvocation` or `Stop`
 * for Antigravity; `SessionStart`, `UserPromptSubmit` or `Stop` for other
 * engines); nonblank `session`; producer-supplied `transcript` when present
 * (`transcriptPath` for Antigravity, `transcript_path` otherwise);
 * `ownerTranscript(log)`, returning the Antigravity full-transcript sibling or
 * the recorded log as supplied for other engines; and synchronous
 * `output(message, continueOnStop)`. Antigravity events also carry `stepCount`
 * from `initialNumSteps` (invalid or absent values are treated as unknown by
 * delivery) and `persistent` (`true`), which selects locked delivery with retained
 * invocation history and adds the observe-recheck text to due non-Stop
 * reminders.
 *
 * `output(message, continueOnStop)` renders: for Antigravity non-Stop,
 * `{ injectSteps: [{ systemMessage: { systemMessage: message } }] }`; for
 * Antigravity Stop, `{ decision: 'continue', reason: message }` when
 * continuation is requested and `{}` otherwise; for other engines' non-Stop,
 * `{ hookSpecificOutput: { hookEventName: name, additionalContext: message } }`;
 * and for other engines' Stop, `{ decision: 'block', reason: message }` only
 * when continuation is requested and `stop_hook_active` is falsy, otherwise
 * `{}`.
 *
 * See skills/successor/references/mechanics.md#hook-reminders.
 */
export function decodeHookEvent(engine, value) {
  const event = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return engine === 'antigravity' ? adapters.antigravity(event) : adapters.legacy(event);
}
