import { describe, expect, it } from 'vitest';
import { guestLineReader, parseGuestLine, type GuestMessage } from '../../src/containers/guestControl.js';

describe('the guest’s control lines', () => {
  it('reads each kind', () => {
    expect(parseGuestLine('exit 137')).toEqual({ kind: 'exit', code: 137 });
    expect(parseGuestLine('exec-exit 2 1')).toEqual({ kind: 'exec-exit', id: 2, code: 1 });
    expect(parseGuestLine('usage 5 10 262144 200000')).toEqual({ kind: 'usage', busyTicks: 5, totalTicks: 10, totalKb: 262144, availableKb: 200000 });
    expect(parseGuestLine('failed the image did not fit')).toEqual({ kind: 'failed', reason: 'the image did not fit' });
  });

  it.each(['exit', 'exit x', 'exit -1', 'usage 1 2 3', 'saved', 'ready now', 'unknown', ''])('drops the malformed line "%s"', (line) => {
    expect(parseGuestLine(line)).toBeUndefined();
  });

  it('drops an overlong line whole and goes on with the next', () => {
    const heard: GuestMessage[] = [];
    const read = guestLineReader((message) => heard.push(message));
    for (const byte of new TextEncoder().encode(`failed ${'x'.repeat(9999)}\nready\r\n`)) read(byte);
    expect(heard).toEqual([{ kind: 'ready' }]);
  });
});
