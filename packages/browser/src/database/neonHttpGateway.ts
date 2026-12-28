/**
 * A Neon-compatible SQL-over-HTTP gateway in front of a database host, so the
 * unmodified `@neondatabase/serverless` driver — what a Cloudflare Worker uses,
 * and which cannot speak the Postgres wire protocol — reaches PGlite:
 *
 * - `POST /sql` runs one `{query, params}` (or a transaction of `{queries}`) and
 *   answers in Neon's JSON shape. The request names its login in the
 *   `Neon-Connection-String` header; that login is admitted by the database
 *   host's own authentication (`DatabaseHost.connect`), so an HTTP request is
 *   judged by the same per-service logins and database name as a wire
 *   connection. Anything refused is a 401; a database error is Neon's JSON error
 *   with status 400, never a stack.
 * - `GET /v2` with `Upgrade: websocket` tunnels the driver's `Pool`/`Client`
 *   (interactive transactions): each binary WebSocket message is raw wire
 *   protocol, relayed to and from an admitted connection.
 *
 * Who may reach the port is the port policy's call (the database's declared
 * dependents); the credential in the connection string is the second lock. Text
 * format throughout: a value is Postgres's text form (the driver's default,
 * `Neon-Raw-Text-Output: true`, is what it parses).
 */
import {
  FrameDecoder, Opcode, encodeClosePayload, encodeFrame, webSocketAccept,
  type ByteChannel, type HttpHandler, type HttpRequestData, type HttpStreamResponse, type UpgradeHandler,
} from '@seanhogg/builderforce-webcontainers-core';
import { WireClient, WireError, type WireLogin, type WireResult } from './neonWireClient.js';

/** Largest request body the gateway reads (the wire gateway's own packet bound). */
export const MAX_REQUEST_BYTES = 16 * 1024 * 1024;

/** Neon's isolation-level header values and the SQL each means. A value not here is refused: nothing from a header reaches SQL. */
export const ISOLATION_LEVELS: Readonly<Record<string, string>> = {
  ReadUncommitted: 'READ UNCOMMITTED',
  ReadCommitted: 'READ COMMITTED',
  RepeatableRead: 'REPEATABLE READ',
  Serializable: 'SERIALIZABLE',
};

export interface NeonGatewayOptions {
  /** An admitted wire connection to the database (`DatabaseHost.connect`). */
  connect(): ByteChannel;
  maxRequestBytes?: number;
}

export interface NeonGateway {
  readonly http: HttpHandler;
  readonly upgrade: UpgradeHandler;
}

interface Statement {
  query: string;
  params?: unknown[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CONNECTION_HEADER = 'neon-connection-string';

function json(status: number, body: unknown): HttpStreamResponse {
  const bytes = encoder.encode(JSON.stringify(body));
  return {
    status,
    headers: { 'content-type': 'application/json', 'content-length': String(bytes.length) },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
  };
}

/** Neon's JSON error: a database error's fields, or just a message. */
function errorBody(error: unknown): { status: number; body: Record<string, unknown> } {
  if (error instanceof WireError) {
    const { M: message, C: code, S: severity, D: detail, H: hint, P: position, s: schema, t: table, c: column, d: dataType, n: constraint } = error.fields;
    const present = Object.entries({ message, code, severity, detail, hint, position, schema, table, column, dataType, constraint }).filter(([, value]) => value !== undefined);
    return { status: 400, body: Object.fromEntries(present) };
  }
  return { status: 400, body: { message: error instanceof Error ? error.message : String(error) } };
}

const refused = () => json(401, { message: 'Invalid connection string or credentials.' });

/** The login in a `postgres://user:password@host/database` connection string, or undefined for anything else. */
export function loginOf(connectionString: string | undefined): WireLogin | undefined {
  if (!connectionString) return undefined;
  try {
    const url = new URL(connectionString);
    const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
    if (!/^postgres(ql)?:$/.test(url.protocol) || !url.username || !database) return undefined;
    return { user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database };
  } catch {
    return undefined; // error-logging: a malformed connection string is a refusal (401), not an event
  }
}

const headerOf = (request: HttpRequestData, name: string): string | undefined => {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(request.headers)) if (key.toLowerCase() === wanted) return value;
  return undefined;
};

/** Neon's response for one statement; rows are arrays when the driver asked for array mode, objects otherwise. */
function neonResult(result: WireResult, arrayMode: boolean) {
  const record = (row: Array<string | null>) => {
    const values: Record<string, string | null | undefined> = Object.create(null);
    for (let i = 0; i < result.fields.length; i++) values[result.fields[i]!.name] = row[i];
    return values;
  };
  const rows = arrayMode ? result.rows : result.rows.map(record);
  return { command: result.command, rowCount: result.rowCount, rows, rowAsArray: arrayMode, fields: result.fields };
}

function statementsOf(body: unknown): { statements: Statement[]; batch: boolean } | undefined {
  const isStatement = (value: unknown): value is Statement =>
    typeof value === 'object' && value !== null && typeof (value as Statement).query === 'string' && ((value as Statement).params === undefined || Array.isArray((value as Statement).params));
  if (isStatement(body)) return { statements: [body], batch: false };
  const queries = (body as { queries?: unknown } | null)?.queries;
  if (Array.isArray(queries) && queries.every(isStatement)) return { statements: queries, batch: true };
  return undefined;
}

/** `BEGIN` with the isolation level, read-only and deferrable settings the batch headers ask for; undefined for an unknown level. */
function beginStatement(request: HttpRequestData): string | undefined {
  const level = headerOf(request, 'Neon-Batch-Isolation-Level');
  let sql = 'BEGIN';
  if (level !== undefined) {
    const isolation = ISOLATION_LEVELS[level];
    if (!isolation) return undefined;
    sql += ` ISOLATION LEVEL ${isolation}`;
  }
  if (headerOf(request, 'Neon-Batch-Read-Only') === 'true') sql += ' READ ONLY';
  if (headerOf(request, 'Neon-Batch-Deferrable') === 'true') sql += ' DEFERRABLE';
  return sql;
}

/** Read the request body, refusing one over the limit. */
function readBody(request: HttpRequestData, limit: number): unknown | 'too-large' | 'invalid' {
  const body = request.body ?? new Uint8Array();
  if (body.length > limit) return 'too-large';
  try {
    return JSON.parse(decoder.decode(body));
  } catch {
    return 'invalid'; // error-logging: answered as a 400 to the caller
  }
}

export function createNeonGateway(options: NeonGatewayOptions): NeonGateway {
  const limit = options.maxRequestBytes ?? MAX_REQUEST_BYTES;

  const http: HttpHandler = async (request) => {
    const path = request.url.split('?')[0];
    if (path !== '/sql') return json(404, { message: `No such endpoint: ${path}.` });
    if (request.method !== 'POST') return json(405, { message: 'Use POST.' });
    const login = loginOf(headerOf(request, CONNECTION_HEADER));
    if (!login) return refused();
    const body = readBody(request, limit);
    if (body === 'too-large') return json(413, { message: 'The request is too large.' });
    const parsed = body === 'invalid' ? undefined : statementsOf(body);
    if (!parsed) return json(400, { message: 'Expected {"query", "params"} or {"queries": [...]}.' });
    const begin = parsed.batch ? beginStatement(request) : undefined;
    if (parsed.batch && !begin) return json(400, { message: 'Unknown Neon-Batch-Isolation-Level.' });
    const arrayMode = headerOf(request, 'Neon-Array-Mode') === 'true';

    let client: WireClient;
    try {
      client = await WireClient.open(options.connect(), login);
    } catch (error) {
      // A refused login and an unreachable database look the same from outside; the reason stays in the runtime's own refusal telemetry.
      return error instanceof WireError ? refused() : json(503, { message: 'The database is not available.' });
    }
    try {
      if (!parsed.batch) return json(200, neonResult(await client.execute(parsed.statements[0]!.query, parsed.statements[0]!.params), arrayMode));
      await client.simple(begin!);
      try {
        const results = await client.executeBatch(parsed.statements);
        await client.simple('COMMIT');
        return json(200, { results: results.map((result) => neonResult(result, arrayMode)) });
      } catch (error) {
        await client.simple('ROLLBACK').catch(() => undefined);
        throw error;
      }
    } catch (error) {
      const { status, body: failure } = errorBody(error);
      return json(status, failure);
    } finally {
      client.close();
    }
  };

  const upgrade: UpgradeHandler = (request, socket) => {
    const key = headerOf(request, 'Sec-WebSocket-Key');
    if (request.url.split('?')[0] !== '/v2' || !key) {
      socket.send(encoder.encode('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'));
      return socket.close();
    }
    socket.send(encoder.encode(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${webSocketAccept(key)}\r\n\r\n`));
    // The tunnel's far end is an admitted wire connection: the start-up the driver sends authenticates it as on the port.
    const wire = options.connect();
    const frames = new FrameDecoder();
    let open = true;
    const hangUp = (code = 1000) => {
      if (!open) return;
      open = false;
      socket.send(encodeFrame(Opcode.close, encodeClosePayload(code)));
      socket.close();
      wire.close();
    };
    wire.onData((data) => open && socket.send(encodeFrame(Opcode.binary, data)));
    wire.onClose(() => hangUp());
    socket.onClose(() => {
      open = false;
      wire.close();
    });
    socket.onData((data) => {
      for (const frame of frames.push(data)) {
        if (frame.opcode === Opcode.binary || frame.opcode === Opcode.continuation) wire.send(frame.payload);
        else if (frame.opcode === Opcode.ping) socket.send(encodeFrame(Opcode.pong, frame.payload));
        else if (frame.opcode === Opcode.close) return hangUp();
        else if (frame.opcode === Opcode.text) return hangUp(1003); // the protocol is binary
      }
    });
  };

  return { http, upgrade };
}
