import { describe, expect, it, vi } from 'vitest';
import { connectNetwork, type GuestAdapter } from '../../src/containers/guestNetwork.js';

const BODY = new Uint8Array([1, 2, 3, 4, 5]);

function adapter(): GuestAdapter {
  return {
    connect: vi.fn(),
    tcp_probe: vi.fn(),
    fetch: vi.fn(),
    form_response_head: (status, reason, headers) => new TextEncoder().encode(`${status} ${reason}\n${[...headers].map(([name, value]) => `${name}: ${value}`).join('\n')}`),
  };
}

describe('the download relay of a container', () => {
  it('tells the guest how long the body is, though v86 removes content-length', async () => {
    const guest = adapter();
    connectNetwork(guest, () => {}, { outboundPorts: new Set(), onOutbound: () => {}, download: async () => ({ status: 200, headers: { 'content-type': 'text/plain' }, body: BODY }) });

    const answer = await guest.fetch('http://deb.debian.org/InRelease', { method: 'GET', headers: new Headers() });
    const headers = new Headers(answer.headers);
    headers.delete('content-length');
    const head = new TextDecoder().decode(guest.form_response_head(answer.status, 'OK', headers));

    expect(head).toBe('200 OK\ncontent-length: 5\ncontent-type: text/plain');
  });

  it('refuses anything but a GET without asking the page', async () => {
    const guest = adapter();
    const download = vi.fn();
    connectNetwork(guest, () => {}, { outboundPorts: new Set(), onOutbound: () => {}, download });

    expect((await guest.fetch('http://deb.debian.org/', { method: 'POST', headers: new Headers() })).status).toBe(405);
    expect(download).not.toHaveBeenCalled();
  });
});
