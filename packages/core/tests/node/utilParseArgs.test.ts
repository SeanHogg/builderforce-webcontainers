import { describe, expect, it } from 'vitest';
import { parseArgs } from '../../src/node/utilParseArgs.js';
import { createUtilModule, isDeepStrictEqual } from '../../src/node/util.js';
import { runNode } from './helpers.js';

const plain = (r: ReturnType<typeof parseArgs>) => ({ values: { ...r.values }, positionals: r.positionals });

describe('util.parseArgs', () => {
  const options = {
    foo: { type: 'boolean', short: 'f' },
    bar: { type: 'string', short: 'b' },
    tag: { type: 'string', short: 't', multiple: true },
  } as const;

  it('reads booleans, strings, short and inline forms', () => {
    expect(plain(parseArgs({ args: ['--foo', '--bar', 'x'], options }))).toEqual({ values: { foo: true, bar: 'x' }, positionals: [] });
    expect(plain(parseArgs({ args: ['-f', '-b', 'x'], options })).values).toEqual({ foo: true, bar: 'x' });
    expect(plain(parseArgs({ args: ['--bar=a=b'], options })).values).toEqual({ bar: 'a=b' });
    expect(plain(parseArgs({ args: ['-bvalue'], options })).values).toEqual({ bar: 'value' });
  });

  it('expands a short group', () => {
    const args = ['-ffb', 'value', '--', 'one', '-two'];
    expect(plain(parseArgs({ args, options, allowPositionals: true }))).toEqual({
      values: { foo: true, bar: 'value' }, positionals: ['one', '-two'],
    });
    expect(args).toEqual(['-ffb', 'value', '--', 'one', '-two']);
    const o = { a: { type: 'boolean', short: 'a' }, b: { type: 'boolean', short: 'b' }, c: { type: 'string', short: 'c' } } as const;
    expect(plain(parseArgs({ args: ['-abcval'], options: o })).values).toEqual({ a: true, b: true, c: 'val' });
  });

  it('collects multiple options into arrays', () => {
    expect(plain(parseArgs({ args: ['-t', 'a', '--tag=b', '--tag', 'c'], options })).values).toEqual({ tag: ['a', 'b', 'c'] });
  });

  it('applies defaults only when the option is absent', () => {
    const o = { n: { type: 'string', default: 'd' }, m: { type: 'string', multiple: true, default: ['x'] }, f: { type: 'boolean', default: false } } as const;
    expect(plain(parseArgs({ args: ['--n', 'given'], options: o as never })).values).toEqual({ n: 'given', m: ['x'], f: false });
  });

  it('treats everything after -- as positional', () => {
    const r = parseArgs({ args: ['--foo', '--', '--bar', '-x'], options, allowPositionals: true });
    expect(plain(r)).toEqual({ values: { foo: true }, positionals: ['--bar', '-x'] });
  });

  it('a string option consumes a following dash-prefixed argument when not strict (Node is greedy)', () => {
    expect(plain(parseArgs({ args: ['--bar', '--foo'], options, strict: false })).values).toEqual({ bar: '--foo' });
  });

  it('strict mode rejects unknown options, missing values, extra values and positionals', () => {
    expect(() => parseArgs({ args: ['--nope'], options })).toThrow(expect.objectContaining({ code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' }));
    expect(() => parseArgs({ args: ['--bar'], options })).toThrow(expect.objectContaining({ code: 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE', message: "Option '-b, --bar <value>' argument missing" }));
    expect(() => parseArgs({ args: ['--foo=1'], options })).toThrow(expect.objectContaining({ code: 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE', message: "Option '-f, --foo' does not take an argument" }));
    expect(() => parseArgs({ args: ['pos'], options })).toThrow(expect.objectContaining({ code: 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL' }));
  });

  it('non-strict mode keeps unknown options and allows positionals by default', () => {
    expect(plain(parseArgs({ args: ['--zzz', '--k=v', 'p'], strict: false }))).toEqual({ values: { zzz: true, k: 'v' }, positionals: ['p'] });
  });

  it('returns tokens with index, rawName and inlineValue', () => {
    const { tokens } = parseArgs({ args: ['-f', '--bar=x', 'p', '--', 'q'], options, allowPositionals: true, tokens: true });
    expect(tokens).toEqual([
      { kind: 'option', name: 'foo', rawName: '-f', index: 0, value: undefined, inlineValue: undefined },
      { kind: 'option', name: 'bar', rawName: '--bar', index: 1, value: 'x', inlineValue: true },
      { kind: 'positional', index: 2, value: 'p' },
      { kind: 'option-terminator', index: 3 },
      { kind: 'positional', index: 4, value: 'q' },
    ]);
  });

  it('validates the config', () => {
    expect(() => parseArgs({ args: [], options: { x: { type: 'number' } as never } })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: expect.stringContaining("('string|boolean')") }));
    expect(() => parseArgs({ args: [], options: { x: { type: 'string', short: 'xy' } } })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }));
    expect(() => parseArgs({ args: [], options: { x: { type: 'string', default: 1 as never } } })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }));
  });

  it('defaults args to process.argv.slice(2) through the util module', () => {
    const util = createUtilModule(() => ({}), () => undefined, () => ['--foo']) as { parseArgs(c: object): ReturnType<typeof parseArgs> };
    expect(plain(util.parseArgs({ options }))).toEqual({ values: { foo: true }, positionals: [] });
  });

  it('regression: require("node:util").parseArgs exists (Next 15 failed with "parseArgs is not a function")', async () => {
    const { output, code } = await runNode(
      { 'index.js': `const { parseArgs } = require('node:util'); const { values } = parseArgs({ options: { port: { type: 'string', short: 'p' } } }); console.log(typeof parseArgs, values.port);` },
      'index.js',
      ['-p', '3000'],
    );
    expect(code).toBe(0);
    expect(output).toBe('function 3000\n');
  });
  it('regression: strict mode rejects a string option followed by an option-like value as ambiguous (Node 20)', () => {
    expect(() => parseArgs({ args: ['--bar', '--foo'], options })).toThrow(expect.objectContaining({ code: 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE', message: expect.stringContaining("Option '--bar' argument is ambiguous") }));
    expect(() => parseArgs({ args: ['-b', '-f'], options })).toThrow(expect.objectContaining({ message: expect.stringContaining("'--bar=-XYZ' or '-b-XYZ'") }));
    expect(plain(parseArgs({ args: ['--bar=--foo'], options })).values).toEqual({ bar: '--foo' });
  });

  it('regression: a string option in the middle of a short group takes the rest, as separate expanded options (-abfFILE)', () => {
    const o = { a: { type: 'boolean', short: 'a' }, b: { type: 'boolean', short: 'b' }, f: { type: 'string', short: 'f' } } as const;
    const { values, tokens } = parseArgs({ args: ['-abfFILE', '-fx'], options: o, tokens: true });
    expect({ ...values }).toEqual({ a: true, b: true, f: 'x' });
    expect(tokens!.slice(0, 3)).toEqual([
      { kind: 'option', name: 'a', rawName: '-a', index: 0 },
      { kind: 'option', name: 'b', rawName: '-b', index: 0 },
      { kind: 'option', name: 'f', rawName: '-f', index: 0, value: 'FILE', inlineValue: true },
    ]);
  });

  it('regression: a string option last in a group takes the next argument (-af value) and indexes follow argv', () => {
    const o = { a: { type: 'boolean', short: 'a' }, f: { type: 'string', short: 'f' } } as const;
    const { tokens } = parseArgs({ args: ['-af', 'v', 'p'], options: o, allowPositionals: true, tokens: true });
    expect(tokens).toEqual([
      { kind: 'option', name: 'a', rawName: '-a', index: 0 },
      { kind: 'option', name: 'f', rawName: '-f', index: 0, value: 'v', inlineValue: false },
      { kind: 'positional', index: 2, value: 'p' },
    ]);
  });

  it('regression: a string option with no value has neither value nor inlineValue in its token', () => {
    const { tokens } = parseArgs({ args: ['--bar'], options, strict: false, tokens: true });
    expect(Object.keys(tokens![0]!)).toEqual(['kind', 'name', 'rawName', 'index', 'value', 'inlineValue']);
    expect(tokens![0]).toMatchObject({ value: undefined, inlineValue: undefined });
  });

  it('regression: "--=x" is a long option named "=x"', () => {
    expect(plain(parseArgs({ args: ['--=x'], strict: false })).values).toEqual({ '=x': true });
    expect(() => parseArgs({ args: ['--=x'] })).toThrow(expect.objectContaining({ code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION', message: "Unknown option '--=x'" }));
  });

  it('regression: allowPositionals, tokens, strict and the args items are validated as Node does', () => {
    expect(() => parseArgs({ args: [], allowPositionals: 'yes' as never })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: expect.stringContaining('"allowPositionals" argument must be of type boolean') }));
    expect(() => parseArgs({ args: [], tokens: 1 as never })).toThrow(expect.objectContaining({ message: expect.stringContaining('"tokens" argument must be of type boolean') }));
    expect(() => parseArgs({ args: [], strict: 1 as never })).toThrow(expect.objectContaining({ message: expect.stringContaining('"strict" argument must be of type boolean') }));
    expect(() => parseArgs({ args: 'x' as never })).toThrow(expect.objectContaining({ message: expect.stringContaining('"args" argument must be an instance of Array') }));
    expect(() => parseArgs({ args: [], options: 5 as never })).toThrow(expect.objectContaining({ message: expect.stringContaining('"options" argument must be of type object') }));
  });

  it('allowNegative stores --no-x as false', () => {
    const o = { x: { type: 'boolean' } } as const;
    expect(plain(parseArgs({ args: ['--no-x'], options: o, allowNegative: true })).values).toEqual({ x: false });
    expect(() => parseArgs({ args: ['--no-x'], options: o })).toThrow(expect.objectContaining({ code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' }));
  });
});

describe('util surface', () => {
  it('matches each object in an unordered set only once', () => {
    const values = new Set([{ n: 1 }, { n: 1 }]);
    expect(isDeepStrictEqual(values, new Set([{ n: 1 }, { n: 2 }]))).toBe(false);
    expect(isDeepStrictEqual(values, new Set([{ n: 1 }, { n: 1 }]))).toBe(true);
  });
  const util = createUtilModule(() => ({}), () => undefined) as Record<string, any>;

  it("exposes Node 20's exports", () => {
    for (const name of ['format', 'formatWithOptions', 'inspect', 'inherits', 'promisify', 'callbackify', 'deprecate', 'debuglog', 'debug', 'log', 'parseArgs', 'isDeepStrictEqual', 'getSystemErrorName', 'getSystemErrorMap', 'aborted', 'transferableAbortSignal', 'transferableAbortController', 'stripVTControlCharacters', 'toUSVString', 'styleText', 'types', 'TextEncoder', 'TextDecoder', '_extend']) {
      expect(util[name], name).toBeDefined();
    }
  });

  it('getSystemErrorName maps errno to the code', () => {
    expect(util.getSystemErrorName(-2)).toBe('ENOENT');
    expect(util.getSystemErrorMap().get(-17)[0]).toBe('EEXIST');
    expect(() => util.getSystemErrorName(2)).toThrow(RangeError);
  });

  it('types has the typed-array and boxed predicates', () => {
    expect(util.types.isInt32Array(new Int32Array(1))).toBe(true);
    expect(util.types.isBigInt64Array(new Int32Array(1))).toBe(false);
    expect(util.types.isNumberObject(Object(1))).toBe(true);
  });

  it('aborted resolves when the signal aborts', async () => {
    const c = new AbortController();
    const p = util.aborted(c.signal, {});
    c.abort();
    await expect(p).resolves.toBeUndefined();
  });
});
