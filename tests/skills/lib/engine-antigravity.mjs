// Antigravity CLI (`agy`) engine adapter for behavioral skill suites.
// Launches `agy` in headless print mode with pinned model, optional effort
// and an explicit permission profile, and normalizes its stream-json NDJSON
// events (`init`, `step_update`, `result`) for deterministic trace inspection.

import { parseJsonLines } from './trace-lines.mjs';

const HEADLESS_SETTINGS = JSON.stringify({
  permissions: {
    allow: [
      'command(cat)',
      'command(ls)',
      'command(pwd)',
      'command(readlink)',
      'command(realpath)',
      'command(sed)',
      'command(mkdir)',
      'command(node)',
      'command(git status)',
      'command(git show)',
      'command(git diff)',
      'command(git rev-parse)',
      'command(git ls-tree)',
    ],
    deny: ['command(codex)', 'command(claude)', 'command(agy)', 'mcp(*)'],
  },
});

const READ_SUMMARY = /^\s*(\d+)\s+lines?,\s*(\d+)\s+bytes\s*$/i;
const COMMAND_OUTPUT_BOUNDARY = /^Command output:/m;
const EXIT_CODE = /^Command exited with code (\d+)\.\r?$/m;

function parseExitCode(output, state) {
  if (typeof output === 'string') {
    const boundary = COMMAND_OUTPUT_BOUNDARY.exec(output);
    const preamble = boundary ? output.slice(0, boundary.index) : output;
    const match = EXIT_CODE.exec(preamble);
    if (match) return Number(match[1]);
  }
  return state === 'ERROR' ? 1 : null;
}

function parseDeniedActions(res) {
  const deniedActions = res.denied_actions;
  if (deniedActions === undefined || deniedActions === null) return { ok: true, denials: [] };
  if (!Array.isArray(deniedActions)) {
    return {
      ok: false,
      error: `malformed result: denied_actions must be an array, got ${typeof deniedActions}`,
    };
  }
  const denials = [];
  for (let i = 0; i < deniedActions.length; i += 1) {
    const entry = deniedActions[i];
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return {
        ok: false,
        error: `malformed result: denied_actions[${i}] must be a non-null object`,
      };
    }
    if (entry.display_name !== undefined && entry.display_name !== null && typeof entry.display_name !== 'string') {
      return {
        ok: false,
        error: `malformed result: denied_actions[${i}].display_name must be a string`,
      };
    }
    if (entry.action !== undefined && entry.action !== null && typeof entry.action !== 'string') {
      return {
        ok: false,
        error: `malformed result: denied_actions[${i}].action must be a string`,
      };
    }
    denials.push({ kind: 'denial', tool: entry.display_name ?? entry.action ?? null });
  }
  return { ok: true, denials };
}

function parseReadSummary(output) {
  if (typeof output !== 'string') return null;
  const match = READ_SUMMARY.exec(output);
  return match ? { lines: Number(match[1]), bytes: Number(match[2]) } : null;
}

function normalizeReadStep(params, info, state, rawOutput, errorMessage) {
  const failed = state === 'ERROR' || Boolean(info.error);
  const completed = state === 'DONE' && !failed;
  const summary = completed ? parseReadSummary(rawOutput) : null;
  const output = failed ? String(errorMessage ?? rawOutput ?? 'read error') : rawOutput;
  return {
    kind: 'tool',
    tool: 'Read',
    input: { file_path: String(params.Path ?? params.AbsolutePath ?? '') },
    output,
    readMeta: {
      kind: 'metadata-summary',
      provider: 'antigravity',
      state,
      completed,
      failed,
      summary,
      startLine: params.StartLine ?? null,
      endLine: params.EndLine ?? null,
      byteOffset: params.ByteOffset ?? null,
    },
  };
}

function normalizeToolStep(step) {
  const info = step.tool_info ?? {};
  const toolName = String(step.tool_name ?? info.name ?? '');
  const params = info.parameters && typeof info.parameters === 'object' ? info.parameters : {};
  const state = step.state ?? null;
  const rawOutput = typeof info.output === 'string' ? info.output : null;
  const errorMessage = typeof info.error?.message === 'string' ? info.error.message : null;
  const normalized = [];

  if (toolName === 'run_command') {
    normalized.push({
      kind: 'command',
      text: String(params.CommandLine ?? ''),
      exitCode: parseExitCode(rawOutput, state),
      output: rawOutput ?? errorMessage,
    });
    if (state === 'ERROR' && errorMessage && /permission/i.test(errorMessage))
      normalized.push({ kind: 'denial', tool: 'run_command' });
    return normalized;
  }

  if (toolName === 'read_file' || toolName === 'view_file') {
    normalized.push(normalizeReadStep(params, info, state, rawOutput, errorMessage));
    return normalized;
  }

  if (toolName === 'write_file' || toolName === 'write_to_file') {
    normalized.push({
      kind: 'tool',
      tool: 'Write',
      input: { file_path: String(params.Path ?? params.TargetFile ?? '') },
      output: rawOutput ?? errorMessage,
    });
    return normalized;
  }

  if (toolName === 'edit_file' || toolName === 'replace_file_content' || toolName === 'multi_replace_file_content') {
    normalized.push({
      kind: 'tool',
      tool: 'Edit',
      input: { file_path: String(params.Path ?? params.TargetFile ?? '') },
      output: rawOutput ?? errorMessage,
    });
    return normalized;
  }

  if (toolName === 'grep_search') {
    normalized.push({
      kind: 'tool',
      tool: 'Grep',
      input: { path: String(params.SearchPath ?? ''), pattern: String(params.Query ?? '') },
      output: rawOutput ?? errorMessage,
    });
    return normalized;
  }

  if (toolName === 'find_by_name' || toolName === 'list_dir') {
    normalized.push({
      kind: 'tool',
      tool: 'Glob',
      input: {
        path: String(params.SearchDirectory ?? params.DirectoryPath ?? ''),
        pattern: String(params.Pattern ?? ''),
      },
      output: rawOutput ?? errorMessage,
    });
    return normalized;
  }

  normalized.push({ kind: 'tool', tool: toolName, input: params, output: rawOutput ?? errorMessage });
  if (state === 'ERROR' && errorMessage && /permission/i.test(errorMessage))
    normalized.push({ kind: 'denial', tool: toolName });
  return normalized;
}

export const antigravity = {
  name: 'antigravity',
  exampleModel: 'gemini-4-neon',
  digitlessModels: ['gemini-pro-orchestrator', 'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator-argon'],
  effortlessModels: ['gemini-pro-orchestrator', 'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator-argon'],
  effortOptional: true,
  promptOnStdin: false,
  writesFinalReplyFile: false,
  efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  effortsSource: '`agy --help`, option --effort',
  verbosities: [],
  verbositiesSource: 'Antigravity CLI (`agy --help`) documents no verbosity override',
  acceptsCustomVerbosity: false,
  verbosityMechanism: 'unsupported',
  verbosityArgv(value) {
    throw new Error(`verbosity '${value}' is not supported for antigravity`);
  },
  /**
   * `agy` in headless stream-json print mode: pinned model and optional effort,
   * accept-edits mode with `--sandbox` requested (the flag alone does not
   * verify terminal confinement; see tests/skills/README.md), read access to
   * the materialized source tree for workspace `.agents/skills` links, an
   * explicit command allowlist and nested-engine/MCP deny rules via
   * `--settings`, and the prompt attached to `--print=` when provided.
   */
  command({ model, effort, workspace, sourceRoot, prompt }) {
    return {
      argv: [
        'agy',
        '--model',
        model,
        ...(typeof effort === 'string' ? ['--effort', effort] : []),
        '--output-format',
        'stream-json',
        '--mode',
        'accept-edits',
        '--sandbox',
        '--add-dir',
        sourceRoot,
        '--settings',
        HEADLESS_SETTINGS,
        ...(prompt !== undefined ? [`--print=${prompt}`] : []),
      ],
      cwd: workspace,
    };
  },
  events(traceText) {
    const events = [];
    const toolSteps = [];
    const toolIndexByStep = new Map();
    const messageDeltas = new Map();
    for (const raw of parseJsonLines(traceText)) {
      if (raw.event === 'init') {
        events.push({
          kind: 'init',
          model: typeof raw.init?.model === 'string' ? raw.init.model : null,
          conversationId: typeof raw.conversation_id === 'string' ? raw.conversation_id : null,
          permissionMode: typeof raw.init?.permission_mode === 'string' ? raw.init.permission_mode : null,
        });
      } else if (raw.event === 'step_update' && raw.step_update) {
        const step = raw.step_update;
        const key = step.step_index ?? `step-${toolSteps.length}`;
        if (step.step_type === 'tool') {
          if (toolIndexByStep.has(key)) toolSteps[toolIndexByStep.get(key)] = step;
          else {
            toolIndexByStep.set(key, toolSteps.length);
            toolSteps.push(step);
          }
        } else if (step.step_type === 'agent_response' && typeof step.text_delta === 'string') {
          messageDeltas.set(key, `${messageDeltas.get(key) ?? ''}${step.text_delta}`);
        }
      } else if (raw.event === 'result') {
        const res = raw.result;
        if (!res || typeof res !== 'object' || Array.isArray(res)) {
          events.push({ kind: 'error', message: 'malformed result: result payload must be a non-null object' });
          events.push({ kind: 'result', text: null, isError: true, subtype: 'malformed-result' });
          continue;
        }
        if (res.status !== undefined && res.status !== null && typeof res.status !== 'string') {
          events.push({
            kind: 'error',
            message: `malformed result: status must be a string, got ${typeof res.status}`,
          });
          events.push({ kind: 'result', text: null, isError: true, subtype: 'malformed-result' });
          continue;
        }
        if (res.error !== undefined && res.error !== null && typeof res.error !== 'string') {
          events.push({
            kind: 'error',
            message: `malformed result: error must be a string, got ${typeof res.error}`,
          });
          events.push({ kind: 'result', text: null, isError: true, subtype: 'malformed-result' });
          continue;
        }
        const parsedDenials = parseDeniedActions(res);
        if (!parsedDenials.ok) {
          events.push({ kind: 'error', message: parsedDenials.error });
          events.push({ kind: 'result', text: null, isError: true, subtype: 'malformed-result' });
          continue;
        }
        for (const denial of parsedDenials.denials) events.push(denial);
        const isError = res.status !== 'SUCCESS' || Boolean(res.error);
        if (isError) {
          events.push({ kind: 'error', message: String(res.error ?? `status ${res.status ?? 'unknown'}`) });
          events.push({
            kind: 'result',
            text: null,
            isError: true,
            subtype: res.finished_reason ?? res.status ?? null,
          });
        } else {
          const text = typeof res.response === 'string' && res.response.trim() ? res.response : null;
          events.push({
            kind: 'result',
            text,
            isError: false,
            subtype: res.finished_reason ?? 'success',
          });
        }
      }
    }
    for (const step of toolSteps) events.push(...normalizeToolStep(step));
    for (const text of messageDeltas.values()) {
      if (text.trim()) events.push({ kind: 'message', text });
    }
    return events;
  },
  finalReply(attemptDir, events) {
    const results = events.filter((event) => event.kind === 'result');
    const last = results.at(-1);
    if (!last || last.isError || last.text === null) return null;
    return last.text;
  },
  effectiveSettings(events) {
    const init = events.find((event) => event.kind === 'init');
    return {
      model: init?.model ?? null,
      modelAttestedBy: init?.model ? 'init event' : null,
      effort: null,
      effortAttestedBy: null,
      verbosity: null,
      verbosityAttestedBy: null,
    };
  },
};
