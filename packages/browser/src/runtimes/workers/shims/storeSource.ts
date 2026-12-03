/**
 * `bfwc:store`: the persistence every binding shares. One directory of files
 * (names are the hex of the key, so any key is a safe file name), written
 * through the runtime's `fs` into the project's VFS — so a Worker's KV, R2 and
 * Durable Object data survives its restarts. `encodeValue`/`decodeValue` carry
 * the structured-clone types a Durable Object stores (Date, Map, Set, bytes,
 * bigint, undefined) through JSON.
 */
export const STORE_SOURCE = String.raw`
import fs from 'node:fs';

const hex = (text) => Array.from(new TextEncoder().encode(text), (byte) => byte.toString(16).padStart(2, '0')).join('');
const unhex = (name) => new TextDecoder().decode(Uint8Array.from(name.match(/../g) || [], (pair) => parseInt(pair, 16)));

export function createStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = (key) => dir + '/' + hex(key);
  return {
    get: (key) => (fs.existsSync(file(key)) ? new Uint8Array(fs.readFileSync(file(key))) : undefined),
    put: (key, bytes) => void fs.writeFileSync(file(key), bytes),
    delete(key) {
      if (!fs.existsSync(file(key))) return false;
      fs.unlinkSync(file(key));
      return true;
    },
    keys: () => fs.readdirSync(dir).map(unhex).sort(),
  };
}

const toBase64 = (bytes) => {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
};
const fromBase64 = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

export function encodeValue(value) {
  return JSON.stringify(value, function (key, plain) {
    const raw = this[key];
    if (raw instanceof Date) return { $t: 'date', v: raw.getTime() };
    if (raw instanceof Map) return { $t: 'map', v: Array.from(raw) };
    if (raw instanceof Set) return { $t: 'set', v: Array.from(raw) };
    if (raw instanceof ArrayBuffer) return { $t: 'buffer', v: toBase64(new Uint8Array(raw)) };
    if (ArrayBuffer.isView(raw)) return { $t: 'view', c: raw.constructor.name, v: toBase64(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)) };
    if (typeof raw === 'bigint') return { $t: 'bigint', v: raw.toString() };
    if (raw === undefined) return { $t: 'undefined' };
    return plain;
  });
}

export function decodeValue(text) {
  return JSON.parse(text, (key, value) => {
    if (!value || typeof value !== 'object' || typeof value.$t !== 'string') return value;
    switch (value.$t) {
      case 'date': return new Date(value.v);
      case 'map': return new Map(value.v);
      case 'set': return new Set(value.v);
      case 'buffer': return fromBase64(value.v).buffer;
      case 'view': {
        const bytes = fromBase64(value.v);
        const View = globalThis[value.c] || Uint8Array;
        return new View(bytes.buffer, 0, bytes.length / (View.BYTES_PER_ELEMENT || 1));
      }
      case 'bigint': return BigInt(value.v);
      case 'undefined': return undefined;
      default: return value;
    }
  });
}
`;
