/** The frame iterator and the "did this reply commit" predicate the durable engine flushes on. */
import { describe, expect, it } from 'vitest';
import { backendFrames, commitsIn, lastTransactionStatus, readyForQuery, typedMessage } from '../src/database/pgMessages.js';

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const complete = (tag: string) => typedMessage('C', tag);

describe('backendFrames', () => {
  it('yields each frame type and payload in order', () => {
    const frames = [...backendFrames(concat(complete('BEGIN'), readyForQuery('T')))];
    expect(frames.map((frame) => String.fromCharCode(frame.type))).toEqual(['C', 'Z']);
    expect(new TextDecoder().decode(frames[0]!.payload)).toBe('BEGIN\0');
    expect(String.fromCharCode(frames[1]!.payload[0]!)).toBe('T');
  });

  it('stops at a truncated trailing frame and on an empty reply', () => {
    expect([...backendFrames(new Uint8Array())]).toEqual([]);
    const whole = concat(complete('BEGIN'), readyForQuery('T'));
    expect([...backendFrames(whole.subarray(0, whole.length - 3))].length).toBe(1);
  });

  it('regression: lastTransactionStatus still reports the last ReadyForQuery', () => {
    expect(lastTransactionStatus(concat(readyForQuery('I'), readyForQuery('T')))).toBe('T');
    expect(lastTransactionStatus(complete('PARSE'))).toBeUndefined();
  });
});

describe('commitsIn', () => {
  it('is true for an idle ReadyForQuery', () => expect(commitsIn(concat(complete('INSERT 0 1'), readyForQuery('I')))).toBe(true));
  it('is true when an idle status is followed by T', () =>
    expect(commitsIn(concat(complete('COMMIT'), readyForQuery('I'), complete('BEGIN'), readyForQuery('T')))).toBe(true));
  it('is true for a COMMIT tag under a single T (COMMIT; BEGIN, COMMIT AND CHAIN)', () => {
    expect(commitsIn(concat(complete('COMMIT'), complete('BEGIN'), readyForQuery('T')))).toBe(true);
    expect(commitsIn(concat(complete('COMMIT'), readyForQuery('T')))).toBe(true);
  });
  it('is true for a COMMIT tag with no ReadyForQuery, and for COMMIT PREPARED', () => {
    expect(commitsIn(complete('COMMIT'))).toBe(true);
    expect(commitsIn(complete('COMMIT PREPARED'))).toBe(true);
  });
  it('is false for in-transaction, failed-transaction and unfinished replies', () => {
    expect(commitsIn(concat(complete('INSERT 0 1'), readyForQuery('T')))).toBe(false);
    expect(commitsIn(concat(typedMessage('E', 'x'), readyForQuery('E')))).toBe(false);
    expect(commitsIn(typedMessage('1'))).toBe(false);
    expect(commitsIn(complete('ROLLBACK'))).toBe(false);
    expect(commitsIn(new Uint8Array())).toBe(false);
  });
});
