/**
 * The slice of the Postgres wire protocol (v3) the gateway speaks itself: the
 * start-up codes, the backend messages it answers with (the handshake, errors),
 * the frontend messages it sends on a client's behalf (`Sync`, `ROLLBACK`), and
 * reading the transaction status out of the engine's replies. Everything else
 * passes through to the engine untouched. Framing what clients send is
 * pgFrameReader.ts.
 */

export const PROTOCOL_V3 = 196608;
export const SSL_REQUEST = 80877103;
export const GSSENC_REQUEST = 80877104;
export const CANCEL_REQUEST = 80877102;

/** Typed frontend messages the gateway acts on itself. */
export const TERMINATE = 0x58; // 'X'
export const PASSWORD_MESSAGE = 0x70; // 'p'
const READY_FOR_QUERY = 0x5a; // 'Z'

/** The transaction status a `ReadyForQuery` reports: idle, in a transaction, in a failed transaction. */
export type TransactionStatus = 'I' | 'T' | 'E';

const encoder = new TextEncoder();

/** A typed backend message: `type`, then int32 length, then `body`. */
function backend(type: string, ...parts: Array<Uint8Array | string | number>): Uint8Array {
  const bodies = parts.map((part) => {
    if (typeof part === 'string') return encoder.encode(`${part}\0`);
    if (typeof part === 'number') {
      const int = new Uint8Array(4);
      new DataView(int.buffer).setInt32(0, part);
      return int;
    }
    return part;
  });
  const length = bodies.reduce((sum, body) => sum + body.length, 4);
  const out = new Uint8Array(1 + length);
  out[0] = type.charCodeAt(0);
  new DataView(out.buffer).setInt32(1, length);
  let at = 5;
  for (const body of bodies) {
    out.set(body, at);
    at += body.length;
  }
  return out;
}

/** Any typed message (`type`, int32 length, body): the frontend's `Parse`/`Bind`/`Execute` as well as the backend's. */
export const typedMessage = backend;

export const authenticationOk = () => backend('R', 0);
/** Ask for the password in clear (over the runtime's in-memory virtual socket, never a network). */
export const authenticationCleartextPassword = () => backend('R', 3);
export const parameterStatus = (name: string, value: string) => backend('S', name, value);
export const backendKeyData = (processId: number, secretKey: number) => backend('K', processId, secretKey);
export const readyForQuery = (status: TransactionStatus) => backend('Z', encoder.encode(status));

/** An `ErrorResponse` (`severity` FATAL ends the connection). */
export function errorResponse(sqlState: string, message: string, severity: 'ERROR' | 'FATAL' = 'FATAL'): Uint8Array {
  const field = (code: string, value: string) => encoder.encode(`${code}${value}\0`);
  return backend('E', field('S', severity), field('V', severity), field('C', sqlState), field('M', message), new Uint8Array([0]));
}

/** A simple `Query` message. */
export const queryMessage = (sql: string) => backend('Q', sql);
/** A `Sync` message: ends an extended-protocol exchange. */
export const syncMessage = () => backend('S');

const COMMAND_COMPLETE = 0x43; // 'C'

/** One backend message: its type byte (as a char code) and body (after the length). */
export interface BackendFrame {
  type: number;
  payload: Uint8Array;
}

/** Walk the typed messages of a backend reply, in order. Stops at a truncated or malformed frame. */
export function* backendFrames(reply: Uint8Array): Generator<BackendFrame> {
  const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength);
  for (let at = 0; at + 5 <= reply.length; ) {
    const length = view.getInt32(at + 1);
    if (length < 4) return;
    yield { type: reply[at]!, payload: reply.subarray(at + 5, Math.min(at + 1 + length, reply.length)) };
    at += 1 + length;
  }
}

/**
 * The status of the last `ReadyForQuery` in a backend reply, or undefined when
 * it holds none: the exchange is unfinished (extended protocol before `Sync`,
 * `COPY` before `CopyDone`), whatever the reply's size.
 */
export function lastTransactionStatus(reply: Uint8Array): TransactionStatus | undefined {
  let status: TransactionStatus | undefined;
  for (const { type, payload } of backendFrames(reply)) {
    if (type === READY_FOR_QUERY && payload.length === 1) status = String.fromCharCode(payload[0]!) as TransactionStatus;
  }
  return status;
}

/**
 * Whether anything in the reply committed. The LAST `ReadyForQuery` status is not
 * enough: one reply can hold `COMMIT` then `BEGIN` (`Z I`, `Z T`, or a single `Z T`
 * from `COMMIT; BEGIN`), `COMMIT AND CHAIN` (`C COMMIT`, `Z T`), or an `Execute(COMMIT)`
 * with no `Sync` (`C COMMIT`, no `Z`). So: any idle `ReadyForQuery`, or any
 * `CommandComplete` tagged `COMMIT` (also what `END` and `COMMIT PREPARED` report).
 */
export function commitsIn(reply: Uint8Array): boolean {
  for (const { type, payload } of backendFrames(reply)) {
    if (type === READY_FOR_QUERY && payload.length === 1 && payload[0] === 0x49) return true; // 'I'
    if (type === COMMAND_COMPLETE && startsWithCommit(payload)) return true;
  }
  return false;
}

const startsWithCommit = (payload: Uint8Array) => 'COMMIT'.split('').every((char, i) => payload[i] === char.charCodeAt(0));
