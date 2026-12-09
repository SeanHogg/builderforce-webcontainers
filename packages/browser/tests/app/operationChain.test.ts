/** `createOperationChain`: operations run strictly one after another. */
import { describe, expect, it } from 'vitest';
import { createOperationChain } from '../../src/app/operationChain.js';

const gate = () => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
};

describe('createOperationChain', () => {
  it('does not start an operation before the one queued earlier has settled', async () => {
    const chain = createOperationChain();
    const events: string[] = [];
    const first = gate();
    const a = chain.run(async () => {
      events.push('a:start');
      await first.promise;
      events.push('a:end');
    });
    const b = chain.run(async () => {
      events.push('b:start');
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events).toEqual(['a:start']);
    first.open();
    await Promise.all([a, b]);
    expect(events).toEqual(['a:start', 'a:end', 'b:start']);
  });

  it('returns each operation\'s own result', async () => {
    const chain = createOperationChain();
    expect(await Promise.all([chain.run(async () => 1), chain.run(async () => 'two')])).toEqual([1, 'two']);
  });

  it('runs an operation synchronously when the chain is idle', async () => {
    const chain = createOperationChain();
    let started = false;
    const result = chain.run(async () => {
      started = true;
      return 1;
    });
    expect(started).toBe(true);
    expect(await result).toBe(1);
  });

  it('queues a busy chain\'s operations in order', async () => {
    const chain = createOperationChain();
    const events: string[] = [];
    const first = gate();
    const a = chain.run(async () => {
      events.push('a');
      await first.promise;
    });
    const b = chain.run(async () => void events.push('b'));
    const c = chain.run(async () => void events.push('c'));
    expect(events).toEqual(['a']);
    first.open();
    await Promise.all([a, b, c]);
    expect(events).toEqual(['a', 'b', 'c']);
  });

  it('a synchronously throwing operation rejects the returned promise and does not break the chain', async () => {
    const chain = createOperationChain();
    let returned: Promise<unknown> | undefined;
    expect(() => {
      returned = chain.run((() => {
        throw new Error('sync boom');
      }) as () => Promise<never>);
    }).not.toThrow();
    await expect(returned).rejects.toThrow('sync boom');
    await expect(chain.run(async () => 'after')).resolves.toBe('after');
  });

  it('a run() issued synchronously from inside a running operation starts only after the outer one settles', async () => {
    const chain = createOperationChain();
    const events: string[] = [];
    const first = gate();
    let inner: Promise<void> | undefined;
    const outer = chain.run(async () => {
      events.push('outer:start');
      inner = chain.run(async () => void events.push('inner'));
      events.push('outer:queued');
      await first.promise;
      events.push('outer:end');
    });
    expect(events).toEqual(['outer:start', 'outer:queued']);
    first.open();
    await Promise.all([outer, inner]);
    expect(events).toEqual(['outer:start', 'outer:queued', 'outer:end', 'inner']);
  });

  it('a rejected operation rejects its caller and the next one still runs', async () => {
    const chain = createOperationChain();
    const failed = chain.run(async () => {
      throw new Error('boom');
    });
    const next = chain.run(async () => 'ok');
    await expect(failed).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ok');
  });
});
