import { CorpctlError, EXIT_CODES } from './errors.mjs';

const AUTH_ACTIONS = new Set(['set', 'status', 'delete', 'login', 'probe']);
const INIT_TEMPLATES = new Set(['default', 'sso']);
const RESOURCE_VERBS = new Set(['list', 'get', 'search', 'create', 'update', 'delete']);
const WRITE_VERBS = new Set(['create', 'update', 'delete']);

function usage(message) {
  return new CorpctlError('USAGE', message, { exitCode: EXIT_CODES.USAGE });
}

function defaultOptions() {
  return {
    limit: 20,
    cursor: null,
    fields: [],
    timeoutMs: 30000,
    data: null,
    dataFile: null,
    idempotencyKey: null,
    dryRun: false,
    confirm: false,
    json: false,
    force: false,
    template: 'default',
    open: false,
  };
}

function parseData(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    throw usage('Option --data must be valid JSON');
  }
}

/**
 * Apply one `--name` (already stripped of its dashes) to the option object.
 * Returns how many following tokens were consumed, or undefined when the flag
 * is not a known option for `scope` (the command word seen so far); those
 * names fall through to resource query parameters.
 */
function applyOption(argv, index, name, options, scope, inlineValue) {
  const consumed = inlineValue === undefined ? 1 : 0;
  const takeValue = () => {
    if (inlineValue !== undefined) return inlineValue;
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw usage(`Option --${name} requires a value`);
    }
    return value;
  };
  const rejectInlineValue = () => {
    if (inlineValue !== undefined) {
      throw usage(`Option --${name} does not take a value`);
    }
  };

  switch (name) {
    case 'limit': {
      const limit = Number(takeValue());
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw usage('Option --limit must be an integer between 1 and 200');
      }
      options.limit = limit;
      return consumed;
    }
    case 'cursor':
      options.cursor = takeValue();
      return consumed;
    case 'fields': {
      const fields = [];
      for (const field of takeValue().split(',')) {
        const fieldName = field.trim();
        if (fieldName !== '' && !fields.includes(fieldName)) fields.push(fieldName);
      }
      if (fields.length === 0) {
        throw usage('Option --fields requires at least one field name');
      }
      options.fields = fields;
      return consumed;
    }
    case 'timeout': {
      const seconds = Number(takeValue());
      if (!Number.isFinite(seconds) || seconds <= 0) {
        throw usage('Option --timeout must be a positive number of seconds');
      }
      options.timeoutMs = seconds * 1000;
      return consumed;
    }
    case 'data':
      options.data = parseData(takeValue());
      return consumed;
    case 'data-file':
      options.dataFile = takeValue();
      return consumed;
    case 'idempotency-key':
      options.idempotencyKey = takeValue();
      return consumed;
    case 'dry-run':
      rejectInlineValue();
      options.dryRun = true;
      return 0;
    case 'confirm':
      rejectInlineValue();
      options.confirm = true;
      return 0;
    case 'json':
      rejectInlineValue();
      options.json = true;
      return 0;
    case 'force':
      rejectInlineValue();
      options.force = true;
      return 0;
    case 'template': {
      // `--template` is an init-only flag. On every other command the name
      // stays a resource query parameter, so upstream `?template=` filters
      // keep working.
      if (scope !== 'init') return undefined;
      const template = takeValue();
      if (!INIT_TEMPLATES.has(template)) {
        throw usage(`Option --template must be one of ${[...INIT_TEMPLATES].join(', ')}`);
      }
      options.template = template;
      return consumed;
    }
    case 'open':
      // `--open` belongs to `auth login`; on other commands it is an ordinary
      // query parameter (for example `?open=true`).
      if (scope !== 'auth') return undefined;
      rejectInlineValue();
      options.open = true;
      return 0;
    default:
      return undefined;
  }
}

function buildCommand(positionals, options, params) {
  if (positionals.length === 0) {
    throw usage('Missing command');
  }

  const [first, second, third, ...rest] = positionals;
  if (rest.length > 0) {
    // Never echo the extra token: it can be a token pasted by mistake, and a
    // usage error must not leak it to stdout or stderr.
    throw usage(
      first === 'auth' ? 'Unexpected extra argument after an auth command' : 'Unexpected extra argument',
    );
  }

  if (positionals.length === 1) {
    if (first === 'health') return { kind: 'global-health', options };
    if (first === 'init') return { kind: 'init', options };
    throw usage(`Unknown command: ${first}`);
  }

  if (positionals.length === 2) {
    if (first === 'auth') {
      if (!AUTH_ACTIONS.has(second)) throw usage('Unknown auth action');
      throw usage(`Missing system for auth ${second}`);
    }
    if (second === 'health' || second === 'describe') {
      return { kind: 'system', system: first, verb: second, options };
    }
    throw usage(`Unknown command: ${first} ${second}`);
  }

  if (first === 'auth') {
    if (!AUTH_ACTIONS.has(second)) throw usage('Unknown auth action');
    return { kind: 'auth', action: second, system: third, options };
  }

  if (!RESOURCE_VERBS.has(third)) {
    throw usage(`Unknown verb: ${third}`);
  }

  return { kind: 'resource', system: first, resource: second, verb: third, options, params };
}

/**
 * Parse raw CLI arguments into a command descriptor.
 *
 * Unknown `--name value` pairs are collected into `params` for resource
 * commands. Unknown bare flags, invalid values, and unsupported command
 * combinations raise a USAGE CorpctlError (exit code 2).
 */
export function parseArgv(argv) {
  if (!Array.isArray(argv)) {
    throw usage('Arguments must be an array');
  }

  const options = defaultOptions();
  const params = Object.create(null);
  const positionals = [];
  const suppliedOptions = new Set();

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (typeof token !== 'string') {
      throw usage('Arguments must be strings');
    }

    if (token === '--help') return { kind: 'help', options };
    if (token === '--version') return { kind: 'version', options };

    if (token.startsWith('--')) {
      const raw = token.slice(2);
      if (raw === '') {
        throw usage('Unknown option --');
      }
      const equals = raw.indexOf('=');
      const name = equals === -1 ? raw : raw.slice(0, equals);
      const inlineValue = equals === -1 ? undefined : raw.slice(equals + 1);
      if (name === '') {
        throw usage('Unknown option --');
      }

      const consumed = applyOption(argv, index, name, options, positionals[0], inlineValue);
      if (consumed !== undefined) {
        suppliedOptions.add(name);
        index += consumed;
        continue;
      }

      const value = inlineValue !== undefined ? inlineValue : argv[index + 1];
      if (typeof value === 'string' && (inlineValue !== undefined || !value.startsWith('-'))) {
        if (inlineValue === undefined) index += 1;
        params[name] = value;
        continue;
      }

      throw usage(`Unknown option --${name}`);
    }

    positionals.push(token);
  }

  const command = buildCommand(positionals, options, params);

  // `--template` selects the bundled init template and means nothing else.
  if (suppliedOptions.has('template') && command.kind !== 'init') {
    throw usage('Option --template is only valid for init');
  }

  if (suppliedOptions.has('open') && !(command.kind === 'auth' && command.action === 'login')) {
    throw usage('Option --open is only valid for auth login');
  }

  if (command.kind !== 'resource' && Object.keys(params).length > 0) {
    throw usage(`Unknown option --${Object.keys(params)[0]}`);
  }

  const isResource = command.kind === 'resource';
  const isReadVerb =
    isResource && (command.verb === 'list' || command.verb === 'get' || command.verb === 'search');
  const isCollectionVerb = isResource && (command.verb === 'list' || command.verb === 'search');
  const isWriteCommand = isResource && WRITE_VERBS.has(command.verb);

  if (suppliedOptions.has('force') && command.kind !== 'init') {
    throw usage('Option --force is only valid for init');
  }

  for (const name of ['dry-run', 'confirm', 'idempotency-key']) {
    if (suppliedOptions.has(name) && !isWriteCommand) {
      throw usage(`Option --${name} is only valid for write commands`);
    }
  }

  if (!isWriteCommand && (options.data !== null || options.dataFile !== null)) {
    throw usage('Options --data and --data-file are only valid for write commands');
  }

  if (suppliedOptions.has('fields') && !isReadVerb) {
    throw usage('Option --fields is only valid for resource read commands');
  }

  for (const name of ['limit', 'cursor']) {
    if (suppliedOptions.has(name) && !isCollectionVerb) {
      throw usage(`Option --${name} is only valid for list and search commands`);
    }
  }

  if (options.data !== null && options.dataFile !== null) {
    throw usage('Options --data and --data-file are mutually exclusive');
  }

  if (options.dryRun && options.confirm) {
    throw usage('Options --dry-run and --confirm are mutually exclusive');
  }

  return command;
}
