// Parse evidence command arguments before Git inspection, store access or checks.
export class UsageError extends Error {}

const COMMANDS = new Set(['capture', 'select', 'validate']);
const OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const RECORD_DIGEST = /^sha256:[a-f0-9]{64}$/iu;

/** Command options, or a usage error naming the missing or unsupported input. */
export function evidenceArguments(argv) {
  const [command, ...args] = argv;
  if (!COMMANDS.has(command))
    throw new UsageError(
      command === undefined ? 'evidence: a command is required' : `evidence: unsupported command ${command}`,
    );
  const options = { command, security: false };
  for (let at = 0; at < args.length; at++) {
    const arg = args[at];
    if (arg === '--security' && !options.security) {
      options.security = true;
      continue;
    }
    const valueOption = /^--(out|head|tree|record)(?:=(.*))?$/u.exec(arg);
    if (valueOption) {
      const [, name, inline] = valueOption;
      const allowed = {
        out: command !== 'validate',
        head: command !== 'capture',
        tree: command !== 'capture',
        record: command === 'validate',
      }[name];
      if (!allowed || options[name] !== undefined)
        throw new UsageError(`evidence: unsupported ${command} argument ${arg}`);
      const value = inline === undefined ? args[++at] : inline;
      if (value === undefined || value === '' || value.startsWith('--'))
        throw new UsageError(`evidence: ${arg} needs a value`);
      if ((name === 'head' || name === 'tree') && !OBJECT_ID.test(value))
        throw new UsageError(`evidence: --${name} needs a full Git object ID`);
      if (name === 'record' && !RECORD_DIGEST.test(value))
        throw new UsageError('evidence: --record needs the selection receipt digest sha256:<64 hex>');
      options[name] = name === 'out' ? value : value.toLowerCase();
      continue;
    }
    if (command === 'validate' && options.directory === undefined && !arg.startsWith('-')) {
      options.directory = arg;
      continue;
    }
    throw new UsageError(`evidence: unsupported ${command} argument ${arg}`);
  }
  if (command === 'validate' && options.directory === undefined)
    throw new UsageError('evidence: validate needs a record directory');
  if (command !== 'capture')
    for (const name of ['head', 'tree'])
      if (options[name] === undefined) throw new UsageError(`evidence: ${command} needs --${name}`);
  return options;
}
