import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../src/vfs.js';
import { NUXT_DECLINED_REASON, declinedFrameworkReason, detectProject, ownServerReason } from '../src/detectProject.js';

function project(files: Record<string, string>): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  fs.writeTree(files);
  return fs;
}

describe('Nuxt versions', () => {
  it('declines Nuxt 3 by its declared range, with the reason (oxc-parser needs SharedArrayBuffer)', () => {
    const profile = detectProject(project({ 'package.json': '{"dependencies":{"nuxt":"^3.15.0"}}', 'index.html': '' }));
    expect(profile.supported).toBe(false);
    expect(profile.reason).toMatch(/Nuxt 3 is not supported/);
    expect(profile.reason).toMatch(/SharedArrayBuffer/);
    expect(profile.reason).toMatch(/Nuxt 4/);
  });

  it('the installed version wins over the declared range', () => {
    const fs = project({ 'package.json': '{"dependencies":{"nuxt":"latest"}}', 'node_modules/nuxt/package.json': '{"name":"nuxt","version":"3.17.4"}' });
    expect(declinedFrameworkReason(fs)).toMatch(/Nuxt 3/);
  });

  it('regression: Nuxt 4 is still routed to its Node server, not declined', () => {
    const fs = project({ 'package.json': '{"dependencies":{"nuxt":"^4.6.2"}}' });
    expect(declinedFrameworkReason(fs)).toBeUndefined();
    expect(ownServerReason(fs)).toBe('Nuxt needs its Node server.');
    expect(detectProject(fs).reason).toBe('Nuxt needs its Node server.');
  });

  it('regression: the Nuxt decline reason names SharedArrayBuffer and is the one shared constant', () => {
    expect(NUXT_DECLINED_REASON).toMatch(/SharedArrayBuffer/);
    expect(NUXT_DECLINED_REASON).toMatch(/threaded WebAssembly/);
    const fs = project({ 'package.json': '{"dependencies":{"nuxt":"^3.15.0"}}' });
    expect(declinedFrameworkReason(fs)).toContain(NUXT_DECLINED_REASON);
  });

  it('an unknown range (latest, *) is not declined', () => {
    expect(declinedFrameworkReason(project({ 'package.json': '{"dependencies":{"nuxt":"latest"}}' }))).toBeUndefined();
  });
});
