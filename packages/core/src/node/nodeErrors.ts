/**
 * Node-shaped errors for the shims: an error class with a `.code`, and the
 * `ERR_INVALID_ARG_TYPE` message Node's validators produce.
 */

export type ErrorClass = new (message: string) => Error;

export function codedError<T extends Error = Error>(Ctor: ErrorClass, code: string, message: string): T {
  return Object.assign(new Ctor(message), { code }) as unknown as T;
}

/** How Node words a received value: `undefined`, `null`, `an instance of Array`, `type string ('x')`. */
export function describeReceived(value: unknown): string {
  if (value == null) return String(value);
  if (typeof value === 'function') return `function ${value.name}`;
  if (typeof value === 'object') {
    const name = (value as { constructor?: { name?: string } }).constructor?.name;
    return name ? `an instance of ${name}` : '[Object: null prototype]';
  }
  const shown = typeof value === 'string' ? `'${value.length > 28 ? value.slice(0, 25) + '...' : value}'` : String(value);
  return `type ${typeof value} (${shown})`;
}

/** `ERR_INVALID_ARG_TYPE`: `The "name" argument must be <expected>. Received <value>` (a dotted name is a property). */
export function invalidArgType(name: string, expected: string, value: unknown): TypeError {
  const kind = name.includes('.') ? 'property' : 'argument';
  return codedError<TypeError>(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" ${kind} must be ${expected}. Received ${describeReceived(value)}`);
}
