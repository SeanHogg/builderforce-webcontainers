import type { ByteChannel } from '@seanhogg/builderforce-webcontainers-core';
import { mayConnectToDatabase, type Acceptance, type RuntimeProvider, type ServiceSpec } from '@seanhogg/builderforce-webcontainers-core/app';
import { engineResources, receiveUsage, type StampedReport } from '../node/processUsage.js';
import type { DatabaseServiceHost } from './pgliteProvider.js';

export function acceptsValkeyService(service: ServiceSpec): Acceptance {
  if (service.type !== 'database' || service.database?.engine !== 'redis' || !service.port) {
    return { ok: false, reason: 'Valkey runs Redis-compatible database services with a virtual TCP port.' };
  }
  const memory = service.database.maxMemoryMb;
  if (memory !== undefined && (!Number.isFinite(memory) || memory <= 0 || memory > 256)) {
    return { ok: false, reason: 'Browser Redis supports a positive maxMemoryMb up to 256 MiB.' };
  }
  return { ok: true };
}

function socketStreams(socket: ByteChannel) {
  const input = new TransformStream<Uint8Array, Uint8Array>();
  const writer = input.writable.getWriter();
  socket.manualFlowControl();
  socket.onData(bytes => {
    void writer.write(bytes).then(() => socket.consumed(bytes.length), () => socket.close());
  });
  socket.onClose(() => { void writer.close().catch(() => {}); });
  const writable = new WritableStream<Uint8Array>({
    write(data) {
      if (socket.closed || !data.length) return;
      return new Promise<void>(resolve => {
        let remaining = data.length;
        const finish = () => { uncredit(); unclose(); resolve(); };
        const uncredit = socket.onConsumed(count => { remaining -= count; if (remaining <= 0) finish(); });
        const unclose = socket.onClose(finish);
        socket.send(data);
      });
    },
    close() { socket.close(); }, abort() { socket.close(); },
  });
  return { readable: input.readable, writable };
}

/** The worker serves native Valkey RESP through an attributed virtual TCP port. */
export function createValkeyProvider(host: DatabaseServiceHost): RuntimeProvider {
  const passwords = new WeakMap<ServiceSpec, string>();
  const clients = new WeakMap<ServiceSpec, Set<string>>();
  const passwordFor = (db: ServiceSpec) => {
    let password = passwords.get(db);
    if (!password) { password = crypto.randomUUID() + crypto.randomUUID(); passwords.set(db, password); }
    return password;
  };
  return {
    id: 'valkey',
    accepts: acceptsValkeyService,
    databaseCredentials(database, client) {
      if (!mayConnectToDatabase(client, database)) return undefined;
      const allowed = clients.get(database) ?? new Set<string>();
      allowed.add(client.id);
      clients.set(database, allowed);
      return { user: 'default', password: passwordFor(database) };
    },
    async start(service, context) {
      if (service.database!.persistent && !context.projectId) throw new Error('Persistent Redis needs a host-provided project id.');
      const worker = host.createDatabaseWorker();
      let log!: ReadableStreamDefaultController<string>;
      const output = new ReadableStream<string>({ start(controller) { log = controller; } });
      let markReady!: () => void, rejectReady!: (reason: Error) => void, exit!: (code: number) => void;
      const ready = new Promise<void>((resolve, reject) => { markReady = resolve; rejectReady = reject; });
      // A failed worker can exit before the supervisor asks it for readiness.
      void ready.catch(() => {});
      const done = new Promise<number>(resolve => { exit = resolve; });
      let listener: ReturnType<typeof host.listenTcp> | undefined;
      const sockets = new Set<ByteChannel>();
      let stopped = false;
      let usage: StampedReport | undefined;
      const stop = (code: number, reason: string) => {
        if (stopped) return;
        stopped = true;
        listener?.close();
        for (const socket of sockets) socket.close();
        worker.terminate();
        rejectReady(new Error(reason));
        log.enqueue(reason + '\n');
        log.close();
        exit(code);
      };
      worker.onerror = event => stop(1, event.message ?? 'Redis worker exited.');
      worker.onmessage = event => {
        if (stopped) return;
        const message = event.data as { type: string; message?: string; report?: unknown };
        if (message.type === 'usage') { usage = receiveUsage(usage, message.report); return; }
        if (message.type === 'closed') return stop(0, 'Redis stopped.');
        if (message.type === 'error') return stop(1, message.message ?? 'Redis worker failed.');
        if (message.type !== 'ready') return;
        try {
          listener = host.listenTcp(service.port!, (socket, caller) => {
            if (caller?.applicationId !== context.security.applicationId || !caller?.serviceId || !clients.get(service)?.has(caller.serviceId)) return socket.close();
            sockets.add(socket);
            socket.onClose(() => sockets.delete(socket));
            const streams = socketStreams(socket);
            worker.postMessage({ type: 'valkey-connect', socket: streams }, [streams.readable, streams.writable]);
          }, context.security);
          markReady();
        } catch (error) { stop(1, String(error)); }
      };
      worker.postMessage({ type: 'valkey-open', settings: {
        name: JSON.stringify([context.projectId, service.id]), persistent: service.database!.persistent,
        password: passwordFor(service), maxMemoryMb: service.database!.maxMemoryMb ?? 64,
      } });
      return { output, ready: () => ready, wait: () => done, url: () => undefined, resources: () => engineResources(usage),
        kill(signal) {
          if (stopped) return;
          if (signal === 'SIGKILL') return stop(137, 'Redis terminated.');
          listener?.close();
          for (const socket of sockets) socket.close();
          worker.postMessage({ type: 'valkey-close' });
        },
      };
    },
  };
}
