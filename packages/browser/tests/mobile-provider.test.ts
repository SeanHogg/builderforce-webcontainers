/** The mobile web runtimes: what they accept, decline, and how they run the web target. */
import { describe, expect, it } from 'vitest';
import { acceptsMobileWebService, createMobileWebProvider, mobileWebService, type MobileWebRuntime, type NodeServiceHost, type ServiceSpec } from '../src/app.js';

const service = (runtime: MobileWebRuntime, command: string, args: string[]): ServiceSpec => ({ id: 'app', type: 'application', runtime, command, args });

describe('mobile web runtimes', () => {
  it('accepts `npx expo start` and serves the web target', () => {
    const expo = service('expo', 'npx', ['expo', 'start']);
    expect(acceptsMobileWebService('expo', expo)).toEqual({ ok: true });
    expect(mobileWebService('expo', expo).args).toEqual(['expo', 'start', '--web']);
  });

  it('leaves an `--web` that is present, and a shell line, as written', () => {
    const web = service('expo', 'expo', ['start', '--web']);
    expect(mobileWebService('expo', web)).toBe(web);
    const shell = service('expo', 'bfsh', ['-c', 'cd app && npx expo start']);
    expect(mobileWebService('expo', shell)).toBe(shell);
  });

  it.each<[MobileWebRuntime, string, string[], RegExp]>([
    ['expo', 'npx', ['expo', 'run:android'], /Android SDK/],
    ['expo', 'bfsh', ['-c', 'npm install && npx --yes expo run:ios'], /Xcode/],
    ['expo', 'eas', ['build'], /EAS builds/],
    ['expo', 'npx', ['react-native', 'run-ios'], /native toolchain/],
    ['capacitor', 'npx', ['cap', 'run', 'android'], /device toolchain/],
    ['capacitor', 'flutter', ['run'], /Flutter/],
  ])('%s declines `%s %j` with its reason', (runtime, command, args, reason) => {
    expect(acceptsMobileWebService(runtime, service(runtime, command, args))).toMatchObject({ ok: false, reason: expect.stringMatching(reason) });
  });

  it('accepts a Capacitor web dev server and keeps the Node declines', () => {
    expect(acceptsMobileWebService('capacitor', service('capacitor', 'npm', ['run', 'dev']))).toEqual({ ok: true });
    expect(acceptsMobileWebService('capacitor', service('capacitor', 'docker', ['up']))).toMatchObject({ ok: false });
  });

  it('starts the web command with the profile env, the service’s own env winning', () => {
    let spawned: { args: readonly string[]; env?: Record<string, string> } | undefined;
    const host = {
      run: (_command: string, args: readonly string[], options: { env?: Record<string, string> }) => {
        spawned = { args, env: options.env };
        throw new Error('spawned');
      },
      onServerListening: () => () => undefined,
      onPortChange: () => () => undefined,
      listProcesses: () => [],
    } as unknown as NodeServiceHost;
    const context = { env: { BROWSER: 'mine' }, signal: new AbortController().signal } as unknown as Parameters<ReturnType<typeof createMobileWebProvider>['start']>[1];
    expect(() => createMobileWebProvider(host, 'expo').start(service('expo', 'npx', ['expo', 'start']), context)).toThrow('spawned');
    expect(spawned).toEqual({ args: ['expo', 'start', '--web'], env: { CI: '1', BROWSER: 'mine', EXPO_NO_TELEMETRY: '1' } });
  });
});
