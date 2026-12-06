/** The ONE env-file pattern, shared by the launcher's ignore rules and the page's linked-directory views. */
import { describe, expect, it } from 'vitest';
import { isEnvFile } from '../src/shared/secretFiles.js';
import { isSecretBasename } from '../src/node/linkedAccess.js';

describe('isEnvFile', () => {
  it('matches .env, .env.*, .dev.vars and .dev.vars.* in any case', () => {
    for (const name of ['.env', '.env.local', '.env.production', '.dev.vars', '.dev.vars.staging', '.ENV', '.Dev.Vars', '.ENV.LOCAL']) expect(isEnvFile(name)).toBe(true);
  });

  it('does not match look-alikes', () => {
    for (const name of ['env', '.environment', '.envrc', 'dev.vars', '.dev.varsx', 'x.env', '.npmrc']) expect(isEnvFile(name)).toBe(false);
  });
});

describe('isSecretBasename', () => {
  it('adds .npmrc, in any case, to the env files', () => {
    for (const name of ['.npmrc', '.NPMRC', '.dev.vars.staging', '.ENV']) expect(isSecretBasename(name)).toBe(true);
    expect(isSecretBasename('package.json')).toBe(false);
  });
});
