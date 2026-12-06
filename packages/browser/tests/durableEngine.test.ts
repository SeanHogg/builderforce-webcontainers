/**
 * The durable engine flushes PGlite's storage only at idle: not per statement
 * inside a transaction, but once before a committed reply is released.
 */
import { describe, expect, it } from 'vitest';
import { durableEngine } from '../src/database/durableEngine.js';
import { createEngineScheduler } from '../src/database/engineScheduler.js';
import { queryMessage, readyForQuery, typedMessage } from '../src/database/pgMessages.js';

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** A fake PGlite session answering with the given replies in order, logging every call. */
function fakeInstance(replies: Uint8Array[], syncToFs: () => Promise<void> = async () => undefined) {
  const log: string[] = [];
  const optionsSeen: unknown[] = [];
  return {
    log,
    optionsSeen,
    instance: {
      async execProtocolRaw(_message: Uint8Array, options?: { syncToFs?: boolean }) {
        optionsSeen.push(options);
        log.push('exec');
        return replies.shift()!;
      },
      async syncToFs() {
        log.push('sync:start');
        await syncToFs();
        log.push('sync:end');
      },
    },
  };
}

const commandComplete = (tag: string) => typedMessage('C', tag);

describe('durable engine', () => {
  it('regression: statements inside BEGIN … COMMIT cause no flush until the idle reply, then exactly one', async () => {
    const { instance, log, optionsSeen } = fakeInstance([
      concat(commandComplete('BEGIN'), readyForQuery('T')),
      concat(commandComplete('CREATE TABLE'), readyForQuery('T')),
      concat(commandComplete('CREATE TABLE'), readyForQuery('T')),
      concat(commandComplete('COMMIT'), readyForQuery('I')),
    ]);
    const engine = durableEngine(instance);
    for (const sql of ['BEGIN', 'CREATE TABLE a()', 'CREATE TABLE b()']) await engine.exec(queryMessage(sql));
    expect(log).toEqual(['exec', 'exec', 'exec']);
    await engine.exec(queryMessage('COMMIT'));
    expect(log).toEqual(['exec', 'exec', 'exec', 'exec', 'sync:start', 'sync:end']);
    expect(optionsSeen.every((options) => (options as { syncToFs: boolean }).syncToFs === false)).toBe(true);
  });

  it('regression: an autocommit statement flushes before exec resolves', async () => {
    let release!: () => void;
    const { instance, log } = fakeInstance([concat(commandComplete('INSERT 0 1'), readyForQuery('I'))], () => new Promise<void>((resolve) => (release = resolve)));
    const engine = durableEngine(instance);
    let resolved = false;
    const pending = engine.exec(queryMessage('INSERT INTO a VALUES (1)')).then((reply) => {
      resolved = true;
      return reply;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toEqual(['exec', 'sync:start']);
    expect(resolved).toBe(false);
    release();
    await pending;
    expect(resolved).toBe(true);
    expect(log).toEqual(['exec', 'sync:start', 'sync:end']);
  });

  it('regression: a reply with no ReadyForQuery does not flush', async () => {
    const reply = typedMessage('1'); // ParseComplete: truly commits nothing
    const { instance, log } = fakeInstance([reply]);
    expect(await durableEngine(instance).exec(queryMessage('x'))).toBe(reply);
    expect(log).toEqual(['exec']);
  });

  it('regression: a pipelined COMMIT then BEGIN (Z I, Z T) flushes once', async () => {
    const { instance, log } = fakeInstance([
      concat(commandComplete('COMMIT'), readyForQuery('I'), commandComplete('BEGIN'), readyForQuery('T')),
    ]);
    await durableEngine(instance).exec(queryMessage('x'));
    expect(log).toEqual(['exec', 'sync:start', 'sync:end']);
  });

  it('regression: COMMIT AND CHAIN (C COMMIT, Z T) flushes', async () => {
    const { instance, log } = fakeInstance([concat(commandComplete('COMMIT'), readyForQuery('T'))]);
    await durableEngine(instance).exec(queryMessage('COMMIT AND CHAIN'));
    expect(log).toEqual(['exec', 'sync:start', 'sync:end']);
  });

  it('regression: Execute(COMMIT) with no Sync (C COMMIT, no Z) flushes', async () => {
    const { instance, log } = fakeInstance([commandComplete('COMMIT')]);
    await durableEngine(instance).exec(queryMessage('x'));
    expect(log).toEqual(['exec', 'sync:start', 'sync:end']);
  });

  it('regression: an INSERT inside a transaction (C INSERT 0 1, Z T) does not flush', async () => {
    const { instance, log } = fakeInstance([concat(commandComplete('INSERT 0 1'), readyForQuery('T'))]);
    await durableEngine(instance).exec(queryMessage('x'));
    expect(log).toEqual(['exec']);
  });

  it('regression: a rejecting syncToFs makes exec reject', async () => {
    const { instance } = fakeInstance([concat(commandComplete('COMMIT'), readyForQuery('I'))], async () => {
      throw new Error('flush failed');
    });
    await expect(durableEngine(instance).exec(queryMessage('COMMIT'))).rejects.toThrow('flush failed');
  });

  it('regression: another connection waits for the commit flush before reaching the engine', async () => {
    let release!: () => void;
    let syncs = 0;
    const { instance, log } = fakeInstance(
      [concat(commandComplete('COMMIT'), readyForQuery('I')), concat(commandComplete('SELECT 1'), readyForQuery('I'))],
      () => (syncs++ === 0 ? new Promise<void>((resolve) => (release = resolve)) : Promise.resolve()),
    );
    const scheduler = createEngineScheduler(async () => durableEngine(instance));
    const a = scheduler.session();
    const b = scheduler.session();
    const first = a.exec(queryMessage('COMMIT'));
    const second = b.exec(queryMessage('SELECT 1'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toEqual(['exec', 'sync:start']);
    release();
    await Promise.all([first, second]);
    expect(log.slice(0, 4)).toEqual(['exec', 'sync:start', 'sync:end', 'exec']);
  });

  it('regression: a failed-transaction reply (E) does not flush', async () => {
    const { instance, log } = fakeInstance([concat(typedMessage('E', 'x'), readyForQuery('E'))]);
    await durableEngine(instance).exec(queryMessage('SELECT bad'));
    expect(log).toEqual(['exec']);
  });
});
