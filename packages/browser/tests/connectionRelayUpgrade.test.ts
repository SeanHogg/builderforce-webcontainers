/**
 * A process dialling a server's `upgrade` handler (a WebSocket client in a Node
 * program) goes through the page's relay as a `dial` carrying the request, and
 * is decided by the same shield as a raw dial.
 */
import { describe, expect, it } from 'vitest';
import { PortRegistry, textResponse, type HttpRequestData } from '@seanhogg/builderforce-webcontainers-core';
import { ConnectionRelay } from '../src/node/connectionRelay.js';
import type { HostToWorker, WorkerToHost } from '../src/node/protocol.js';

const request: HttpRequestData = { method: 'GET', url: '/ws', headers: { upgrade: 'websocket' }, body: null };

function setup(withUpgrade: boolean) {
  const ports = new PortRegistry();
  const seen: HttpRequestData[] = [];
  ports.listen(3000, async () => textResponse(200, ''), withUpgrade ? (upgraded) => void seen.push(upgraded) : undefined);
  const posted: HostToWorker[] = [];
  const relay = new ConnectionRelay(ports, (message) => posted.push(message));
  const dial = (extra: Record<string, unknown>) => {
    relay.receive({ type: 'dial', connId: 1, port: 3000, ...extra } as Extract<WorkerToHost, { type: 'dial' }>);
    return posted.find((message) => message.type === 'dial-result') as { ok: boolean } | undefined;
  };
  return { dial, seen };
}

describe('ConnectionRelay upgrade dial', () => {
  it('hands the dial\'s request to the server\'s upgrade handler', () => {
    const { dial, seen } = setup(true);
    expect(dial({ upgrade: request })?.ok).toBe(true);
    expect(seen).toEqual([request]);
  });

  it('refuses (ECONNREFUSED) when the server takes no upgrades', () => {
    const { dial } = setup(false);
    expect(dial({ upgrade: request })?.ok).toBe(false);
  });

  it('regression: a dial without a request is still a raw TCP connection, never an upgrade', () => {
    const { dial, seen } = setup(true);
    expect(dial({})?.ok).toBe(true);
    expect(seen).toEqual([]);
  });
});
