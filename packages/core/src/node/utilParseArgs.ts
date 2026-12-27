/**
 * `util.parseArgs`, ported from Node 20 (lib/internal/util/parse_args): `options`
 * (type, short, multiple, default), `strict`, `allowPositionals`, `allowNegative`,
 * `tokens` and the `--` terminator. Tokenising, storing and defaults are separate
 * passes, as there, so `tokens: true` reports exactly what was seen.
 * Copyright Node.js contributors; the licence is in THIRD_PARTY_NOTICES.
 */
import { codedError, invalidArgType } from './nodeErrors.js';

export interface ParseArgsOptionConfig {
  type: 'string' | 'boolean';
  short?: string;
  multiple?: boolean;
  default?: string | boolean | Array<string | boolean>;
}

export interface ParseArgsConfig {
  args?: string[];
  options?: Record<string, ParseArgsOptionConfig>;
  strict?: boolean;
  allowPositionals?: boolean;
  allowNegative?: boolean;
  tokens?: boolean;
}

export type ParseArgsToken =
  | { kind: 'option'; name: string; rawName: string; index: number; value?: string; inlineValue?: boolean }
  | { kind: 'positional'; index: number; value: string }
  | { kind: 'option-terminator'; index: number };

export interface ParseArgsResult {
  values: Record<string, string | boolean | Array<string | boolean> | undefined>;
  positionals: string[];
  tokens?: ParseArgsToken[];
}

type Options = Record<string, ParseArgsOptionConfig>;

const own = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);
const getOwn = <T>(obj: object, key: string): T | undefined => (own(obj, key) ? (obj as Record<string, T>)[key] : undefined);
const optionGet = (options: Options, name: string, prop: keyof ParseArgsOptionConfig) => (own(options, name) ? getOwn<unknown>(options[name]!, prop) : undefined);

function validateObject(value: unknown, name: string): void {
  if (value === null || Array.isArray(value) || typeof value !== 'object') throw invalidArgType(name, 'of type object', value);
}
function validateBoolean(value: unknown, name: string): void {
  if (typeof value !== 'boolean') throw invalidArgType(name, 'of type boolean', value);
}
function validateString(value: unknown, name: string): void {
  if (typeof value !== 'string') throw invalidArgType(name, 'of type string', value);
}
function validateArrayOf(value: unknown, name: string, type: 'string' | 'boolean'): void {
  if (!Array.isArray(value)) throw invalidArgType(name, 'an instance of Array', value);
  value.forEach((item, i) => {
    if (typeof item !== type) throw invalidArgType(`${name}[${i}]`, `of type ${type}`, item);
  });
}

function validateConfig(options: Options): void {
  for (const [name, config] of Object.entries(options)) {
    validateObject(config, `options.${name}`);
    const type = getOwn<unknown>(config, 'type');
    if (type !== 'string' && type !== 'boolean') {
      throw invalidArgType(`options.${name}.type`, "('string|boolean')", type);
    }
    if (own(config, 'short')) {
      validateString(config.short, `options.${name}.short`);
      if (config.short!.length !== 1) {
        throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.${name}.short' must be a single character. Received '${config.short}'`);
      }
    }
    const multiple = getOwn<boolean>(config, 'multiple');
    if (own(config, 'multiple')) validateBoolean(multiple, `options.${name}.multiple`);
    const dflt = getOwn<unknown>(config, 'default');
    if (dflt !== undefined) {
      if (multiple) validateArrayOf(dflt, `options.${name}.default`, type);
      else if (type === 'string') validateString(dflt, `options.${name}.default`);
      else validateBoolean(dflt, `options.${name}.default`);
    }
  }
}

function longNameForShort(short: string, options: Options): string {
  for (const [name, config] of Object.entries(options)) if (getOwn(config, 'short') === short) return name;
  return short;
}

const isStringOption = (name: string, options: Options) => optionGet(options, name, 'type') === 'string';

/** Process the args into `option`, `positional` and `option-terminator` tokens (Node's `argsToTokens`). */
function tokenize(args: string[], options: Options): ParseArgsToken[] {
  const tokens: ParseArgsToken[] = [];
  let index = -1;
  let groupCount = 0;
  // A stack keeps consuming arguments and expanding short groups linear.
  const remaining = [...args].reverse();
  while (remaining.length) {
    const arg = remaining.pop()!;
    const nextArg = remaining[remaining.length - 1];
    if (groupCount > 0) groupCount--;
    else index++;

    if (arg === '--') {
      tokens.push({ kind: 'option-terminator', index });
      while (remaining.length) tokens.push({ kind: 'positional', index: ++index, value: remaining.pop()! });
      break;
    }

    // `-f`, or `-f value` for a string option.
    if (arg.length === 2 && arg[0] === '-' && arg[1] !== '-') {
      const name = longNameForShort(arg[1]!, options);
      let value: string | undefined;
      let inlineValue: boolean | undefined;
      if (isStringOption(name, options) && nextArg != null) {
        value = remaining.pop();
        inlineValue = false;
      }
      tokens.push({ kind: 'option', name, rawName: arg, index, value, inlineValue });
      if (value != null) ++index;
      continue;
    }

    const isShort = arg.length > 2 && arg[0] === '-' && arg[1] !== '-';
    const firstIsString = isShort && isStringOption(longNameForShort(arg[1]!, options), options);

    // `-abc`: expand to `-a -b -c`; a string option in the middle takes the rest (`-abfFILE` → `-a -b -fFILE`).
    if (isShort && !firstIsString) {
      const expanded: string[] = [];
      for (let i = 1; i < arg.length; i++) {
        const short = arg[i]!;
        if (!isStringOption(longNameForShort(short, options), options) || i === arg.length - 1) expanded.push(`-${short}`);
        else {
          expanded.push(`-${arg.slice(i)}`);
          break;
        }
      }
      for (let i = expanded.length - 1; i >= 0; i--) remaining.push(expanded[i]!);
      groupCount = expanded.length;
      continue;
    }

    // `-fFILE`
    if (firstIsString) {
      const short = arg[1]!;
      tokens.push({ kind: 'option', name: longNameForShort(short, options), rawName: `-${short}`, index, value: arg.slice(2), inlineValue: true });
      continue;
    }

    // `--foo`, `--foo bar` (a string option)
    if (arg.length > 2 && arg.startsWith('--') && !arg.includes('=', 3)) {
      const name = arg.slice(2);
      let value: string | undefined;
      let inlineValue: boolean | undefined;
      if (isStringOption(name, options) && nextArg != null) {
        value = remaining.pop();
        inlineValue = false;
      }
      tokens.push({ kind: 'option', name, rawName: arg, index, value, inlineValue });
      if (value != null) ++index;
      continue;
    }

    // `--foo=bar`
    if (arg.length > 2 && arg.startsWith('--') && arg.includes('=', 3)) {
      const eq = arg.indexOf('=');
      const name = arg.slice(2, eq);
      tokens.push({ kind: 'option', name, rawName: `--${name}`, index, value: arg.slice(eq + 1), inlineValue: true });
      continue;
    }

    tokens.push({ kind: 'positional', index, value: arg });
  }
  return tokens;
}

/** In strict mode, `--foo --bar` for a string option `foo` is most likely a forgotten value. */
function checkOptionLikeValue(token: Extract<ParseArgsToken, { kind: 'option' }>): void {
  const value = token.value;
  if (token.inlineValue || value == null || value.length <= 1 || value[0] !== '-') return;
  const example = token.rawName.startsWith('--') ? `'${token.rawName}=-XYZ'` : `'--${token.name}=-XYZ' or '${token.rawName}-XYZ'`;
  throw codedError(
    TypeError,
    'ERR_PARSE_ARGS_INVALID_OPTION_VALUE',
    `Option '${token.rawName}' argument is ambiguous.\nDid you forget to specify the option argument for '${token.rawName}'?\nTo specify an option argument starting with a dash use ${example}.`,
  );
}

function checkOptionUsage(token: Extract<ParseArgsToken, { kind: 'option' }>, options: Options, allowPositionals: boolean, allowNegative: boolean): void {
  let name = token.name;
  const unknown = () => {
    const hint = allowPositionals ? `. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- ${JSON.stringify(token.rawName)}` : '';
    return codedError(TypeError, 'ERR_PARSE_ARGS_UNKNOWN_OPTION', `Unknown option '${token.rawName}'${hint}`);
  };
  if (!own(options, name)) {
    if (!allowNegative || !name.startsWith('no-')) throw unknown();
    name = name.slice(3);
    if (!own(options, name) || optionGet(options, name, 'type') !== 'boolean') throw unknown();
  }
  const short = optionGet(options, name, 'short') as string | undefined;
  const usage = `${short ? `-${short}, ` : ''}--${name}`;
  const type = optionGet(options, name, 'type');
  if (type === 'string' && typeof token.value !== 'string') {
    throw codedError(TypeError, 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE', `Option '${usage} <value>' argument missing`);
  }
  if (type === 'boolean' && token.value != null) {
    throw codedError(TypeError, 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE', `Option '${usage}' does not take an argument`);
  }
}

function storeOption(token: Extract<ParseArgsToken, { kind: 'option' }>, options: Options, values: ParseArgsResult['values'], allowNegative: boolean): void {
  let name = token.name;
  let value: string | boolean | undefined = token.value;
  if (name === '__proto__') return;
  if (allowNegative && name.startsWith('no-') && value === undefined) {
    name = name.slice(3);
    token.name = name;
    value = false;
  }
  const stored = value ?? true;
  if (optionGet(options, name, 'multiple')) {
    const list = values[name] as Array<string | boolean> | undefined;
    if (list) list.push(stored);
    else values[name] = [stored];
  } else values[name] = stored;
}

export function parseArgs(config: ParseArgsConfig = {}, defaultArgs: () => string[] = () => []): ParseArgsResult {
  if (config === null) throw new TypeError('Cannot convert undefined or null to object');
  const args = getOwn<string[]>(config, 'args') ?? defaultArgs();
  const strict = getOwn<boolean>(config, 'strict') ?? true;
  const allowPositionals = getOwn<boolean>(config, 'allowPositionals') ?? !strict;
  const returnTokens = getOwn<boolean>(config, 'tokens') ?? false;
  const allowNegative = getOwn<boolean>(config, 'allowNegative') ?? false;
  const options = getOwn<Options>(config, 'options') ?? (Object.create(null) as Options);

  if (!Array.isArray(args)) throw invalidArgType('args', 'an instance of Array', args);
  validateBoolean(strict, 'strict');
  validateBoolean(allowPositionals, 'allowPositionals');
  validateBoolean(returnTokens, 'tokens');
  validateBoolean(allowNegative, 'allowNegative');
  validateObject(options, 'options');
  validateConfig(options);

  const tokens = tokenize(args, options);
  const values: ParseArgsResult['values'] = Object.create(null);
  const positionals: string[] = [];
  for (const token of tokens) {
    if (token.kind === 'option') {
      if (strict) {
        checkOptionUsage(token, options, allowPositionals, allowNegative);
        checkOptionLikeValue(token);
      }
      storeOption(token, options, values, allowNegative);
    } else if (token.kind === 'positional') {
      if (!allowPositionals) {
        throw codedError(TypeError, 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL', `Unexpected argument '${token.value}'. This command does not take positional arguments`);
      }
      positionals.push(token.value);
    }
  }
  for (const [name, option] of Object.entries(options)) {
    const dflt = getOwn<ParseArgsOptionConfig['default']>(option, 'default');
    if (dflt !== undefined && values[name] === undefined && name !== '__proto__') values[name] = dflt;
  }

  const result: ParseArgsResult = { values, positionals };
  if (returnTokens) result.tokens = tokens;
  return result;
}
