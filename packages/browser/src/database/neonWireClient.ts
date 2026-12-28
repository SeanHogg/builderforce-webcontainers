/**
 * A minimal Postgres wire client (protocol v3, text format) over a ByteChannel:
 * log in, run a simple query or an extended-protocol batch with parameters,
 * and read the results. The Neon HTTP gateway (neonHttpGateway.ts) is its only
 * user: it dials the database host's own admission (`DatabaseHost.connect`), so
 * an HTTP request is judged by the same logins and database name a wire
 * connection is — it never reaches the engine any other way.
 */
import type { ByteChannel } from '@seanhogg/builderforce-webcontainers-core';
import { PROTOCOL_V3, queryMessage, syncMessage, typedMessage } from './pgMessages.js';

export interface WireLogin {
  readonly user: string;
  readonly password: string;
  readonly database: string;
}

export interface WireField {
  name: string;
  tableID: number;
  columnID: number;
  dataTypeID: number;
  dataTypeSize: number;
  dataTypeModifier: number;
  format: 'text';
}

/** One statement's outcome; values are Postgres's text form, `null` for NULL. */
export interface WireResult {
  command: string;
  rowCount: number | null;
  fields: WireField[];
  rows: Array<Array<string | null>>;
}

/** A Postgres `ErrorResponse`, with the fields Neon's JSON error carries. */
export class WireError extends Error {
  constructor(readonly fields: Readonly<Record<string, string>>) {
    super(fields.M ?? 'database error');
  }
}

interface BackendMessage {
  type: string;
  body: Uint8Array;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const int16 = (value: number) => {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setInt16(0, value);
  return out;
};

/** The `PasswordMessage`: `p`, then the password and a NUL. */
const passwordMessage = (password: string) => typedMessage('p', password);

function startupMessage(login: WireLogin): Uint8Array {
  const body = encoder.encode(`user\0${login.user}\0database\0${login.database}\0application_name\0neon-http\0\0`);
  const out = new Uint8Array(8 + body.length);
  const view = new DataView(out.buffer);
  view.setInt32(0, out.length);
  view.setInt32(4, PROTOCOL_V3);
  out.set(body, 8);
  return out;
}

/** The fields of an `ErrorResponse` body by their one-letter code (`M` message, `C` SQLSTATE…). */
function errorFields(body: Uint8Array): Record<string, string> {
  const fields: Record<string, string> = {};
  for (let at = 0; at < body.length && body[at] !== 0; ) {
    const [field, next] = cstring(body, at + 1);
    fields[String.fromCharCode(body[at]!)] = field;
    at = next;
  }
  return fields;
}

function cstring(body: Uint8Array, at: number): [value: string, next: number] {
  const end = body.indexOf(0, at);
  if (end < 0) return [decoder.decode(body.subarray(at)), body.length];
  return [decoder.decode(body.subarray(at, end)), end + 1];
}

function parseRowDescription(body: Uint8Array): WireField[] {
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const fields: WireField[] = [];
  let at = 2;
  for (let i = 0; i < view.getInt16(0); i++) {
    const [name, next] = cstring(body, at);
    fields.push({
      name,
      tableID: view.getInt32(next),
      columnID: view.getInt16(next + 4),
      dataTypeID: view.getInt32(next + 6),
      dataTypeSize: view.getInt16(next + 10),
      dataTypeModifier: view.getInt32(next + 12),
      format: 'text',
    });
    at = next + 18;
  }
  return fields;
}

function parseDataRow(body: Uint8Array): Array<string | null> {
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const row: Array<string | null> = [];
  let at = 2;
  for (let i = 0; i < view.getInt16(0); i++) {
    const length = view.getInt32(at);
    at += 4;
    row.push(length < 0 ? null : decoder.decode(body.subarray(at, at + length)));
    if (length > 0) at += length;
  }
  return row;
}

/** `INSERT 0 3` → 3, `SELECT 2` → 2, `CREATE TABLE` → null. */
function rowCountOf(tag: string): number | null {
  const count = /^(?:SELECT|INSERT|UPDATE|DELETE|MERGE|FETCH|MOVE|COPY)\b.*?(\d+)$/.exec(tag);
  return count ? Number(count[1]) : null;
}

/** The statements' results in a reply, in order. */
function resultsOf(messages: BackendMessage[]): WireResult[] {
  const results: WireResult[] = [];
  let fields: WireField[] = [];
  let rows: Array<Array<string | null>> = [];
  for (const { type, body } of messages) {
    if (type === 'T') fields = parseRowDescription(body);
    else if (type === 'D') rows.push(parseDataRow(body));
    else if (type === 'I') results.push({ command: '', rowCount: null, fields: [], rows: [] });
    else if (type === 'C') {
      const [command] = cstring(body, 0);
      results.push({ command: command.split(' ')[0] ?? command, rowCount: rowCountOf(command), fields, rows });
      fields = [];
      rows = [];
    }
  }
  return results;
}

/** Bytes of a frontend `Bind` parameter list: text format, `null` as the NULL marker. */
function bindMessage(params: readonly unknown[]): Uint8Array {
  const parts: Array<Uint8Array | number> = [int16(0), int16(params.length)];
  for (const param of params) {
    if (param === null || param === undefined) parts.push(-1);
    else {
      const text = encoder.encode(typeof param === 'object' ? JSON.stringify(param) : String(param));
      parts.push(text.length, text);
    }
  }
  parts.push(int16(0)); // results in text format
  return typedMessage('B', '', '', ...parts);
}

interface Statement {
  query: string;
  params?: readonly unknown[];
}

const describePortal = typedMessage('D', new Uint8Array([0x50]), '');
const executePortal = typedMessage('E', '', 0);
const noParameters = bindMessage([]);
const noTypes = int16(0);

/** Pipeline statements in order. One Sync lets PostgreSQL skip the remainder on error. */
function extendedQuery(statements: readonly Statement[]): Uint8Array {
  const messages: Uint8Array[] = [];
  for (const { query, params } of statements) {
    messages.push(
      typedMessage('P', '', query, noTypes),
      params?.length ? bindMessage(params) : noParameters,
      describePortal,
      executePortal,
    );
  }
  messages.push(syncMessage());
  const out = new Uint8Array(messages.reduce((sum, message) => sum + message.length, 0));
  let at = 0;
  for (const message of messages) {
    out.set(message, at);
    at += message.length;
  }
  return out;
}

export class WireClient {
  private buffer = new Uint8Array(0);
  private reply: BackendMessage[] = [];
  private pending: { resolve(messages: BackendMessage[]): void; reject(error: Error): void } | undefined;
  private closed = false;

  private constructor(private readonly channel: ByteChannel, private readonly login: WireLogin) {
    channel.onData((data) => this.receive(data));
    channel.onClose(() => this.fail(new Error('The database connection closed.')));
  }

  /** Log in over `channel`; rejects with the server's error (a refused login, an unknown database). */
  static async open(channel: ByteChannel, login: WireLogin): Promise<WireClient> {
    const client = new WireClient(channel, login);
    try {
      await client.exchange(startupMessage(login));
    } catch (error) {
      client.close();
      throw error;
    }
    return client;
  }

  /** Run `sql` as a simple query (`BEGIN`, `COMMIT`, a statement without parameters). */
  async simple(sql: string): Promise<WireResult[]> {
    return resultsOf(await this.exchange(queryMessage(sql)));
  }

  /** Run one statement with `params`; its result. */
  async execute(sql: string, params: readonly unknown[] = []): Promise<WireResult> {
    const [result] = await this.executeBatch([{ query: sql, params }]);
    return result ?? { command: '', rowCount: null, fields: [], rows: [] };
  }

  async executeBatch(statements: readonly Statement[]): Promise<WireResult[]> {
    if (!statements.length) return [];
    return resultsOf(await this.exchange(extendedQuery(statements)));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.channel.send(typedMessage('X'));
    this.channel.close();
  }

  private exchange(bytes: Uint8Array): Promise<BackendMessage[]> {
    if (this.closed) return Promise.reject(new Error('The database connection is closed.'));
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      this.channel.send(bytes);
    });
  }

  private fail(error: Error): void {
    this.closed = true;
    this.channel.close();
    const pending = this.pending;
    this.pending = undefined;
    pending?.reject(error);
  }

  private receive(data: Uint8Array): void {
    const joined = new Uint8Array(this.buffer.length + data.length);
    joined.set(this.buffer);
    joined.set(data, this.buffer.length);
    let at = 0;
    while (joined.length - at >= 5) {
      const length = new DataView(joined.buffer, joined.byteOffset + at + 1, 4).getInt32(0);
      if (joined.length - at < 1 + length) break;
      const message = { type: String.fromCharCode(joined[at]!), body: joined.slice(at + 5, at + 1 + length) };
      at += 1 + length;
      this.handle(message);
    }
    this.buffer = joined.slice(at);
  }

  private handle(message: BackendMessage): void {
    if (message.type === 'R' && new DataView(message.body.buffer, message.body.byteOffset).getInt32(0) === 3) {
      this.channel.send(passwordMessage(this.login.password)); // AuthenticationCleartextPassword: the socket is the runtime's in-memory pipe
      return;
    }
    if (message.type === 'E') {
      const fields = errorFields(message.body);
      if (fields.S === 'FATAL') return this.fail(new WireError(fields)); // a refused login, or the server hanging up: no ReadyForQuery follows
    }
    this.reply.push(message);
    if (message.type !== 'Z') return;
    const messages = this.reply;
    this.reply = [];
    const pending = this.pending;
    this.pending = undefined;
    const error = messages.find((candidate) => candidate.type === 'E');
    if (error) pending?.reject(new WireError(errorFields(error.body)));
    else pending?.resolve(messages);
  }
}
