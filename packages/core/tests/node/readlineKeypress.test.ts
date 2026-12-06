import { describe, expect, it } from 'vitest';
import { runNode } from './helpers.js';

describe('readline.emitKeypressEvents', () => {
  it('regression: preparing stdin for keypress events without a keypress listener does not keep the process alive', async () => {
    // drizzle-kit loads `hanji`, which calls this at import time and only listens while a prompt is shown.
    const { output, code } = await runNode({
      'index.js': `
        const readline = require('node:readline');
        readline.emitKeypressEvents(process.stdin);
        console.log('imported', process.stdin.listenerCount('data'));
      `,
    });
    expect(output).toBe('imported 0\n');
    expect(code).toBe(0);
  });

  it('regression: removeAllListeners(keypress) then re-adding a listener yields exactly one keypress per character', async () => {
    const { output, code } = await runNode(
      {
        'index.js': `
          const readline = require('node:readline');
          readline.emitKeypressEvents(process.stdin);
          process.stdin.on('keypress', () => console.log('stale'));
          process.stdin.removeAllListeners('keypress');
          console.log('data listeners', process.stdin.listenerCount('data'));
          const seen = [];
          process.stdin.on('keypress', (str) => {
            seen.push(str);
            if (seen.length === 2) {
              console.log('keys', seen.join(','));
              process.stdin.pause();
            }
          });
          console.log('data listeners', process.stdin.listenerCount('data'));
        `,
      },
      'index.js',
      [],
      { input: 'ab' },
    );
    expect(output).toBe('data listeners 0\ndata listeners 1\nkeys a,b\n');
    expect(code).toBe(0);
  });

  it('regression: a keypress listener added before emitKeypressEvents receives keypresses', async () => {
    const { output, code } = await runNode(
      {
        'index.js': `
          const readline = require('node:readline');
          process.stdin.on('keypress', (str) => {
            console.log('key', str);
            process.stdin.pause();
          });
          readline.emitKeypressEvents(process.stdin);
          console.log('data listeners', process.stdin.listenerCount('data'));
        `,
      },
      'index.js',
      [],
      { input: 'z' },
    );
    expect(output).toBe('data listeners 1\nkey z\n');
    expect(code).toBe(0);
  });

  it('regression: delivers keypress events once a listener is added, and stops reading when the last one is removed', async () => {
    const { output, code } = await runNode(
      {
        'index.js': `
          const readline = require('node:readline');
          readline.emitKeypressEvents(process.stdin);
          const onKey = (str, key) => {
            console.log('key', JSON.stringify(str), key.name);
            process.stdin.off('keypress', onKey);
            console.log('data listeners', process.stdin.listenerCount('data'));
            process.stdin.pause();
          };
          process.stdin.on('keypress', onKey);
          console.log('data listeners', process.stdin.listenerCount('data'));
        `,
      },
      'index.js',
      [],
      { input: 'a' },
    );
    expect(output).toBe('data listeners 1\nkey "a" a\ndata listeners 0\n');
    expect(code).toBe(0);
  });
});
