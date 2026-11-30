import { expect, test } from '../lib/harness';

test.describe.configure({ mode: 'parallel' });

const KEY = { runId: 'run-1', step: 1, toolCallId: 'call-1' };

test.describe('12 Agents and recovery', () => {
  test('createEnvironmentToolPort enforces the allowlist and runs allowed tools against the real runtime', async ({ rt }) => {
    await rt.boot({ files: { 'package.json': '{}', 'notes.txt': 'read me' } });
    const out = await rt.eval<any>(
      `
      const shield = bf.security.createShieldTelemetry({});
      const port = bf.agents.createEnvironmentToolPort(
        { fs: rt.fs, runtime: rt, app: { listServices: () => [], applicationId: 'app-1' }, shield },
        { id: 'developer', tools: ['env.fs.read', 'env.fs.list', 'env.run'] },
      );
      const key = arg;
      const read = await port.call('env.fs.read', { path: 'notes.txt' });
      const refusedWrite = await port.call('env.fs.write', { path: 'evil.txt', content: 'x' }, key);
      const refusedFetch = await port.call('env.preview.fetch', { serviceId: 'api', path: '/' });
      const escape = await port.call('env.fs.read', { path: '../outside' });
      const run = await port.call('env.run', { command: 'node', args: ['-e', 'console.log(6*7)'] }, key);
      return { read, refusedWrite, refusedFetch, escape, run, wrote: rt.fs.isFile('/evil.txt'), events: shield.events().map((e) => e.reasonCode) };`,
      KEY,
    );
    expect(out.read).toMatchObject({ ok: true });
    expect(JSON.stringify(out.read.result)).toContain('read me');
    expect(out.refusedWrite).toMatchObject({ ok: false, refusal: { code: 'tool-not-allowed', tool: 'env.fs.write' } });
    expect(out.refusedFetch).toMatchObject({ ok: false, refusal: { code: 'tool-not-allowed' } });
    expect(out.wrote, 'the refused write never reached the file system').toBe(false);
    expect(out.escape).toMatchObject({ ok: false });
    expect(out.run, JSON.stringify(out.run)).toMatchObject({ ok: true });
    expect(JSON.stringify(out.run.result)).toContain('42');
    expect(out.events).toContain('agent.tool_not_allowed');
  });

  test('createEnvironmentRecovery restores the files after a reload', async ({ host }) => {
    const key = `validate-${Date.now()}`;
    const setup = (mode: 'write' | 'recover') =>
      host.evaluate(
        async ([k, m]) => {
          const bf = (window as any).bf;
          const { VirtualFileSystem, VfsSnapshots, createSnapshotStore } = bf.web;
          const fs = new VirtualFileSystem();
          const store = createSnapshotStore({ name: `${k}-db` });
          const lease = await bf.recovery.claimRuntimeLease(navigator.locks, `env:${k}`, bf.recovery.indexedDbLeaseTokenStore(indexedDB));
          if (lease.state.kind !== 'owner') await new Promise<void>((resolve) => lease.onOwner(resolve));
          const recovery = bf.recovery.createEnvironmentRecovery({
            participants: [bf.recovery.createVfsParticipant({ key: `${k}:vfs`, fs, snapshots: new VfsSnapshots(fs), store })],
            durability: 'local',
            lease,
          });
          if (m === 'write') {
            fs.writeFile('/src/index.ts', 'export const answer = 42;\n');
            fs.writeFile('/logo.bin', new Uint8Array([255, 0, 216, 128]));
            await recovery.checkpoint();
            fs.writeFile('/later.txt', 'after the first checkpoint');
            await recovery.checkpoint();
            return { files: fs.list().sort() };
          }
          const results = await recovery.recover();
          return { results, files: fs.list().sort(), index: new TextDecoder().decode(fs.readFile('/src/index.ts')), bin: Array.from(fs.readFile('/logo.bin')), later: new TextDecoder().decode(fs.readFile('/later.txt')) };
        },
        [key, mode] as const,
      );
    const before = await setup('write');
    expect(before.files).toEqual(['/later.txt', '/logo.bin', '/src/index.ts']);
    await host.reload();
    await host.waitForFunction(() => (window as any).bfReady === true);
    const after = (await setup('recover')) as any;
    expect(after.results).toEqual([{ id: 'vfs', status: 'restored' }]);
    expect(after.files).toEqual(before.files);
    expect(after.index).toBe('export const answer = 42;\n');
    expect(after.bin).toEqual([255, 0, 216, 128]);
    expect(after.later).toBe('after the first checkpoint');
  });

  test('createJobScheduler fires a job on its cron time, with the lease held', async ({ host }) => {
    const fired = await host.evaluate(async () => {
      const bf = (window as any).bf;
      const lease = await bf.recovery.claimRuntimeLease(navigator.locks, `env:job-${Date.now()}`, bf.recovery.indexedDbLeaseTokenStore(indexedDB));
      // The scheduler's clock reads 2.5 s before a minute boundary, so an every-minute job is due within ~3 s of real time.
      const ahead = 60_000 - (Date.now() % 60_000) - 2500;
      const now = () => new Date(Date.now() + ahead);
      const runs: string[] = [];
      const errors: string[] = [];
      const scheduler = bf.app.createJobScheduler({
        triggers: [{ id: 'job:nightly', source: 'job', target: 'nightly', cron: '* * * * *' }],
        now,
        lease,
        onFire: async (trigger: any, at: Date) => void runs.push(`${trigger.id}@${at.toISOString().slice(17, 19)}`),
        onError: (error: any) => void errors.push(String(error)),
      });
      scheduler.start();
      const started = Date.now();
      while (runs.length === 0 && Date.now() - started < 20_000) await new Promise((ok) => setTimeout(ok, 100));
      scheduler.stop();
      await lease.release();
      return { runs, errors, invalid: scheduler.invalid.length, waitedMs: Date.now() - started };
    });
    expect(fired.errors).toEqual([]);
    expect(fired.invalid).toBe(0);
    expect(fired.runs).toEqual(['job:nightly@00']);
    expect(fired.waitedMs).toBeLessThan(10_000);
  });
});
