/** The control lines a container's guest writes on its second serial port (`linux-image/guest/init` is the other end). */

export type GuestMessage =
  | { kind: 'ready' | 'started' | 'snapshot-ready' | 'snapshot-failed' }
  | { kind: 'exit'; code: number }
  | { kind: 'exec-exit'; id: number; code: number }
  | { kind: 'saved' | 'unchanged' | 'save-failed'; name: string }
  | { kind: 'usage'; busyTicks: number; totalTicks: number; totalKb: number; availableKb: number }
  | { kind: 'failed'; reason: string };

/** A longer line is not one of the guest's: it is dropped whole. */
const MAX_LINE = 512;

const readNumbers = (words: readonly string[], count: number): number[] | undefined =>
  words.length === count && words.every((word) => /^\d{1,15}$/.test(word)) ? words.map(Number) : undefined;

/** The message a line holds, or undefined for anything malformed. */
export function parseGuestLine(line: string): GuestMessage | undefined {
  const [kind, ...words] = line.split(' ');
  switch (kind) {
    case 'ready':
    case 'started':
    case 'snapshot-ready':
    case 'snapshot-failed':
      return words.length === 0 ? { kind } : undefined;
    case 'exit': {
      const numbers = readNumbers(words, 1);
      return numbers && { kind, code: numbers[0]! };
    }
    case 'exec-exit': {
      const numbers = readNumbers(words, 2);
      return numbers && { kind, id: numbers[0]!, code: numbers[1]! };
    }
    case 'saved':
    case 'unchanged':
    case 'save-failed':
      return words.length === 1 && words[0] ? { kind, name: words[0] } : undefined;
    case 'usage': {
      const numbers = readNumbers(words, 4);
      return numbers && { kind, busyTicks: numbers[0]!, totalTicks: numbers[1]!, totalKb: numbers[2]!, availableKb: numbers[3]! };
    }
    case 'failed':
      return { kind, reason: words.join(' ') };
    default:
      return undefined;
  }
}

/** Collects serial bytes into lines and hands on each message. */
export function guestLineReader(onMessage: (message: GuestMessage) => void): (byte: number) => void {
  let line = '';
  let overlong = false;
  return (byte) => {
    if (byte !== 10) {
      if (line.length < MAX_LINE) line += String.fromCharCode(byte);
      else overlong = true;
      return;
    }
    const message = overlong ? undefined : parseGuestLine(line.replace(/\r$/, ''));
    line = '';
    overlong = false;
    if (message) onMessage(message);
  };
}
