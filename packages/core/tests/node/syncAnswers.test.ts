import { describe, expect, it } from 'vitest';
import { answerSync } from '../../src/node/syncAnswers.js';
import { configValue, DEFAULT_CONFIG_REGISTRY } from '../../src/installer/configValue.js';
import { createSyncChild } from '../../src/node/syncChild.js';
import type { ChildProcessDeps } from '../../src/node/childProcess.js';

const none = { env: {} };

describe('configValue', () => {
  it('answers the registry from the environment, then the system, then the public default, always slash-terminated', () => {
    expect(configValue('registry', { env: { npm_config_registry: 'https://env.test' }, registry: 'https://sys.test/' })).toBe('https://env.test/');
    expect(configValue('registry', { env: {}, registry: 'https://sys.test/' })).toBe('https://sys.test/');
    expect(configValue('registry', none)).toBe(DEFAULT_CONFIG_REGISTRY);
  });

  it('does not answer a key it does not own', () => {
    expect(configValue('cache', none)).toBeUndefined();
  });
});

describe('answerSync', () => {
  it('answers `<manager> config get registry`, with or without the workspace flag Next passes', () => {
    for (const manager of ['npm', 'pnpm', 'yarn']) {
      expect(answerSync(`${manager} config get registry`, none)).toBe(`${DEFAULT_CONFIG_REGISTRY}\n`);
    }
    expect(answerSync('npm config get registry --no-workspaces', none)).toBe(`${DEFAULT_CONFIG_REGISTRY}\n`);
    expect(answerSync('npm config get registry ', { env: {}, registry: 'https://sys.test' })).toBe('https://sys.test/\n');
  });

  it('leaves everything else to a real child', () => {
    for (const line of ['ls', 'npm install', 'npm config get cache', 'npm config set registry x', 'npm config get registry; rm -rf /', 'echo $(npm config get registry)', 'node -v']) {
      expect(answerSync(line, none), line).toBeUndefined();
    }
  });
});

describe('sync child processes: registry query', () => {
  const deps = (system: object) => ({ system, cwd: () => '/work', env: () => ({}), stdout: () => undefined, stderr: () => undefined }) as unknown as ChildProcessDeps;

  it('regression: `npm config get registry` works through execSync on a host that is not cross-origin isolated (Next 15 failed with "Failed to get registry" and never served a page)', () => {
    const api = createSyncChild(deps({}));
    expect(api.execSync('npm config get registry --no-workspaces', { env: { PATH: '/bin' } })?.toString().trim()).toBe(DEFAULT_CONFIG_REGISTRY);
    expect(api.execSync('npm config get registry', { encoding: 'utf8' })).toBe(DEFAULT_CONFIG_REGISTRY + '\n');
  });

  it('uses the system registry, and does not spawn for it on an isolated host either', () => {
    let spawned = 0;
    const api = createSyncChild(deps({ registry: 'https://mirror.test/', spawnSync: () => (spawned++, { status: 0, signal: null, stdout: new Uint8Array(), stderr: new Uint8Array() }) }));
    expect(api.execSync('npm config get registry', { encoding: 'utf8' })).toBe('https://mirror.test/\n');
    expect(spawned).toBe(0);
  });
});
