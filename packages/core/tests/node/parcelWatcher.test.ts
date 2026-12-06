/**
 * `@parcel/watcher` in the runtime: the package's entry needs a native addon and throws without one, so the runtime answers the
 * package itself, over its own `fs`. The fixture's entry is the real one's shape: it throws when it is run.
 */
import { describe, expect, it } from 'vitest';
import { createModuleSystem } from '../../src/node/loader.js';
import { moduleReplacements } from '../../src/node/modulePatches.js';
import { VirtualFileSystem } from '../../src/vfs.js';
import { exec, kernelWith } from './helpers.js';

const WATCHER = {
  '/app/node_modules/@parcel/watcher/package.json': JSON.stringify({ name: '@parcel/watcher', version: '2.6.0', main: 'index.js' }),
  '/app/node_modules/@parcel/watcher/index.js':
    "let binding;\ntry { binding = require('@parcel/watcher-linux-x64-glibc'); } catch (err) { throw new Error('No prebuild or local build of @parcel/watcher found. Tried @parcel/watcher-linux-x64-glibc.'); }\nmodule.exports = binding;\n",
  '/app/node_modules/@parcel/watcher/wrapper.js': 'exports.createWrapper = () => ({ fromThePackage: true });',
};

/** Run `script` in /app with the fixture installed; its JSON line. */
async function run(script: string, files: Record<string, string> = {}): Promise<unknown> {
  const kernel = kernelWith({ ...WATCHER, '/app/messages/en.json': '{}', '/app/main.js': script, ...files });
  const { output, code } = await exec(kernel, 'node', ['main.js'], { cwd: '/app' });
  expect({ code, output: code === 0 ? '' : output }).toEqual({ code: 0, output: '' });
  return JSON.parse(output.trim().split('\n').pop()!);
}

const SETTLE = 'const settle = () => new Promise((resolve) => setTimeout(resolve, 80));';

describe('@parcel/watcher', () => {
  it('regression: requiring it no longer throws for want of a native addon, and it has the package\'s four functions', async () => {
    expect(await run("const watcher = require('@parcel/watcher'); console.log(JSON.stringify(Object.keys(watcher).sort()));")).toEqual(['getEventsSince', 'subscribe', 'unsubscribe', 'writeSnapshot']);
  });

  it('is registered by the package\'s name, and only its main entry is answered', () => {
    expect(moduleReplacements.has('@parcel/watcher')).toBe(true);
    const fs = new VirtualFileSystem();
    fs.writeTree({ ...WATCHER, '/app/index.js': '' });
    const modules = createModuleSystem({ fs, isBuiltin: () => false, builtin: () => ({}), globals: {} });
    expect(modules.Module._load('@parcel/watcher/wrapper.js', new modules.Module('/app/index.js')).createWrapper()).toEqual({ fromThePackage: true });
  });

  it('subscribe delivers create, update and delete events with absolute paths, and stops on unsubscribe', async () => {
    const events = await run(`
      const watcher = require('@parcel/watcher');
      const fs = require('fs');
      ${SETTLE}
      (async () => {
        const seen = [];
        const subscription = await watcher.subscribe('messages', (error, events) => { if (error) throw error; seen.push(events); });
        fs.writeFileSync('messages/fr.json', '{}');
        await settle();
        fs.writeFileSync('messages/en.json', '{"a":1}');
        await settle();
        fs.unlinkSync('messages/fr.json');
        await settle();
        await subscription.unsubscribe();
        fs.writeFileSync('messages/de.json', '{}');
        await settle();
        console.log(JSON.stringify(seen));
      })();
    `);
    expect(events).toEqual([
      [{ type: 'create', path: '/app/messages/fr.json' }],
      [{ type: 'update', path: '/app/messages/en.json' }],
      [{ type: 'delete', path: '/app/messages/fr.json' }],
    ]);
  });

  it('a burst is one delivery, a file made and removed within it is not reported, and ignored paths are left out', async () => {
    const events = await run(`
      const watcher = require('@parcel/watcher');
      const fs = require('fs');
      ${SETTLE}
      (async () => {
        const seen = [];
        const subscription = await watcher.subscribe('/app/messages', (error, events) => seen.push(events), { ignore: ['cache', '**/*.tmp', /\\.log$/] });
        fs.mkdirSync('messages/cache');
        fs.writeFileSync('messages/cache/x.json', '{}');
        fs.writeFileSync('messages/a.tmp', '');
        fs.writeFileSync('messages/b.log', '');
        fs.writeFileSync('messages/gone.json', '{}');
        fs.unlinkSync('messages/gone.json');
        fs.writeFileSync('messages/new.json', '{}');
        fs.writeFileSync('messages/new.json', '{"a":1}');
        fs.writeFileSync('messages/en.json', '{"b":2}');
        await settle();
        await subscription.unsubscribe();
        console.log(JSON.stringify(seen));
      })();
    `);
    expect(events).toEqual([[{ type: 'create', path: '/app/messages/new.json' }, { type: 'update', path: '/app/messages/en.json' }]]);
  });

  it('getEventsSince reports what changed since writeSnapshot', async () => {
    const events = await run(`
      const watcher = require('@parcel/watcher');
      const fs = require('fs');
      (async () => {
        await watcher.writeSnapshot('messages', 'snapshot.txt');
        await new Promise((resolve) => setTimeout(resolve, 20));
        fs.writeFileSync('messages/en.json', '{"a":1}');
        fs.writeFileSync('messages/fr.json', '{}');
        fs.unlinkSync('messages/old.json');
        const events = await watcher.getEventsSince('messages', 'snapshot.txt');
        console.log(JSON.stringify(events.sort((a, b) => a.path.localeCompare(b.path))));
      })();
    `, { '/app/messages/old.json': '{}' });
    expect(events).toEqual([
      { type: 'update', path: '/app/messages/en.json' },
      { type: 'create', path: '/app/messages/fr.json' },
      { type: 'delete', path: '/app/messages/old.json' },
    ]);
  });
});
