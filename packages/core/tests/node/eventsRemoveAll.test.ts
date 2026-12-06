import { describe, expect, it } from 'vitest';
import { EventEmitterBase } from '../../src/node/events.js';

describe('EventEmitter.removeAllListeners', () => {
  it('regression: removeAllListeners(name) emits removeListener once per listener, last added first', () => {
    const emitter = new EventEmitterBase();
    const a = () => undefined;
    const b = () => undefined;
    const other = () => undefined;
    emitter.on('x', a);
    emitter.on('x', b);
    emitter.on('y', other);
    const seen: Array<[unknown, unknown]> = [];
    emitter.on('removeListener', (event: unknown, listener: unknown) => seen.push([event, listener]));
    emitter.removeAllListeners('x');
    expect(seen).toEqual([
      ['x', b],
      ['x', a],
    ]);
    expect(emitter.listenerCount('x')).toBe(0);
    expect(emitter.listenerCount('y')).toBe(1);
  });

  it('regression: removeAllListeners() emits for every event, with the removeListener listeners removed last', () => {
    const emitter = new EventEmitterBase();
    const a = () => undefined;
    const b = () => undefined;
    emitter.on('x', a);
    emitter.on('y', b);
    const seen: unknown[] = [];
    const first = (event: unknown) => seen.push(['first', event]);
    const second = (event: unknown) => seen.push(['second', event]);
    emitter.on('removeListener', first);
    emitter.on('removeListener', second);
    emitter.removeAllListeners();
    // x and y are heard by both observers; then the observers go, last added first, each heard by those left.
    expect(seen).toEqual([
      ['first', 'x'],
      ['second', 'x'],
      ['first', 'y'],
      ['second', 'y'],
      ['first', 'removeListener'],
    ]);
    expect(emitter.eventNames()).toEqual([]);
  });

  it('removeAllListeners without removeListener observers just clears', () => {
    const emitter = new EventEmitterBase();
    emitter.on('x', () => undefined);
    emitter.on('y', () => undefined);
    emitter.removeAllListeners('x');
    expect(emitter.eventNames()).toEqual(['y']);
    emitter.removeAllListeners();
    expect(emitter.eventNames()).toEqual([]);
  });
});
