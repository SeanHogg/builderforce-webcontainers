/**
 * The rest of Node 20's `util` surface that is not formatting or promisify:
 * the system-error tables, `aborted`, the transferable-abort helpers, `_extend`,
 * `log`, and the remaining `util.types` predicates.
 *
 * Deliberately absent: `MIMEType` / `MIMEParams` (nothing in the Next / Vite
 * toolchains reads them) and `parseEnv` (added in Node 21.7, not 20).
 */
import { ERRNO } from './fs/stats.js';
import { codedError, invalidArgType } from './nodeErrors.js';

const tag = (v: unknown) => Object.prototype.toString.call(v).slice(8, -1);

const ERRNO_BY_NUMBER = new Map<number, [string, string]>(Object.entries(ERRNO).map(([name, [errno, text]]) => [errno, [name, text]]));

export function getSystemErrorName(errno: number): string {
  if (typeof errno !== 'number') throw invalidArgType('err', 'of type number', errno);
  if (errno >= 0 || !Number.isSafeInteger(errno)) throw codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "err" is out of range. It must be a negative integer. Received ${errno}`);
  return ERRNO_BY_NUMBER.get(errno)?.[0] ?? `Unknown system error ${errno}`;
}

export const getSystemErrorMap = () => new Map(ERRNO_BY_NUMBER);

/** Resolves when `signal` aborts (the resource, when given, being alive until then). */
export function aborted(signal: AbortSignal, resource: object): Promise<void> {
  if (!(signal instanceof AbortSignal)) throw invalidArgType('signal', 'an instance of AbortSignal', signal);
  if (typeof resource !== 'object' || resource === null) throw invalidArgType('resource', 'of type object', resource);
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

/** There is no structured-clone transfer of signals here, so these hand back the argument. */
export const transferableAbortSignal = (signal: AbortSignal) => signal;
export const transferableAbortController = () => new AbortController();

export function extend(target: object, source: unknown): object {
  if (source === null || typeof source !== 'object') return target;
  for (const key of Object.keys(source)) (target as Record<string, unknown>)[key] = (source as Record<string, unknown>)[key];
  return target;
}

const pad = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The deprecated `util.log`: a timestamped line on stdout. */
export function createLog(write: (line: string) => void, format: (...args: unknown[]) => string, now: () => Date = () => new Date()) {
  return (...args: unknown[]) => {
    const d = now();
    write(`${d.getDate()} ${MONTHS[d.getMonth()]} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} - ${format(...args)}\n`);
  };
}

/** The `util.types` predicates beyond the common ones in util.ts. */
export const moreTypes = {
  isArgumentsObject: (v: unknown) => tag(v) === 'Arguments',
  isBigInt64Array: (v: unknown) => v instanceof BigInt64Array,
  isBigUint64Array: (v: unknown) => v instanceof BigUint64Array,
  isFloat32Array: (v: unknown) => v instanceof Float32Array,
  isFloat64Array: (v: unknown) => v instanceof Float64Array,
  isInt8Array: (v: unknown) => v instanceof Int8Array,
  isInt16Array: (v: unknown) => v instanceof Int16Array,
  isInt32Array: (v: unknown) => v instanceof Int32Array,
  isUint8ClampedArray: (v: unknown) => v instanceof Uint8ClampedArray,
  isUint16Array: (v: unknown) => v instanceof Uint16Array,
  isUint32Array: (v: unknown) => v instanceof Uint32Array,
  isSharedArrayBuffer: (v: unknown) => tag(v) === 'SharedArrayBuffer',
  isBigIntObject: (v: unknown) => typeof v === 'object' && v !== null && tag(v) === 'BigInt',
  isBooleanObject: (v: unknown) => v instanceof Boolean,
  isNumberObject: (v: unknown) => v instanceof Number,
  isStringObject: (v: unknown) => v instanceof String,
  isSymbolObject: (v: unknown) => typeof v === 'object' && v !== null && tag(v) === 'Symbol',
  isMapIterator: (v: unknown) => tag(v) === 'Map Iterator',
  isSetIterator: (v: unknown) => tag(v) === 'Set Iterator',
  isKeyObject: () => false,
  isCryptoKey: (v: unknown) => typeof CryptoKey !== 'undefined' && v instanceof CryptoKey,
};
