import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { expandWord, guestScript, parseDockerfile } from '../../src/containers/index.js';

describe('parseDockerfile', () => {
  it('reads stages, continuations, comments and both command forms', () => {
    const file = parseDockerfile(`# syntax\nARG TAG=3.20\nFROM alpine:$TAG AS build\nRUN apk add \\\n  # why\n  make && \\\n  true\nFROM scratch\nCOPY --from=build --chown=1:1 /a /b\nENV A=1 B="two words"\nENV OLD a value\nCMD ["/b", "-v"]\n`);
    expect(file.issues).toEqual([]);
    expect(file.globalArgs).toEqual([{ name: 'TAG', value: '3.20' }]);
    expect(file.stages[0]).toMatchObject({ from: 'alpine:$TAG', name: 'build', instructions: [{ kind: 'RUN', line: 4, command: { form: 'shell' } }] });
    expect(file.stages[1]!.instructions).toMatchObject([
      { kind: 'COPY', from: 'build', chown: '1:1', sources: ['/a'], destination: '/b' },
      { kind: 'ENV', pairs: [['A', '1'], ['B', '"two words"']] },
      { kind: 'ENV', pairs: [['OLD', 'a value']] },
      { kind: 'CMD', command: { form: 'exec', argv: ['/b', '-v'] } },
    ]);
  });

  it.each([
    ['FROM a\nONBUILD RUN x', 2, 'ONBUILD is not supported.'],
    ['FROM a\nRUN --mount=type=cache x', 2, '--mount is not supported.'],
    ['FROM a\nRUN cat <<EOF\nEOF', 2, 'Here-documents are not supported.'],
    ['FROM a\nADD https://x/y /y', 2, 'ADD from a URL is not supported; download the file with RUN.'],
    ['RUN x\nFROM a', 1, 'RUN comes before the first FROM.'],
    ['', 1, 'It has no FROM.'],
  ])('locates the problem in %j', (text, line, message) => expect(parseDockerfile(text).issues).toContainEqual({ line, severity: 'error', message }));

  it('warns about HEALTHCHECK', () => expect(parseDockerfile('FROM a\nHEALTHCHECK CMD true').issues).toMatchObject([{ line: 2, severity: 'warning' }]));

  it('expands variables outside single quotes', () => {
    expect(expandWord(`"$A-\${B:-x}"'$A'\\$A\${A:+y}`, { A: '1' })).toBe('1-x$A$Ay');
  });
});

describe('guestScript', () => {
  const user = { uid: 0, gid: 0, home: '/root' };
  it('quotes every value, so none is read as shell text', () => {
    const hostile = `'; touch /tmp/pwned; echo '$(id)\`id\`\n"`;
    const script = guestScript({ argv: ['printf', '%s|', hostile, ''], env: { X: hostile }, workingDir: hostile, user: { ...user, name: 'app' } });
    // Run the script with the helper replaced by one that prints its arguments, one list per line.
    const shown = execFileSync('sh', ['-c', `helper() { for a in "$@"; do printf '<%s>' "$a"; done; }; cd() { helper cd "$@"; }; ${script.replaceAll('exec ', '').replaceAll('/.bf/busybox', 'helper')}`]).toString();
    expect(shown).toContain(`<mkdir><-p><${hostile}>`);
    expect(shown).toContain('<su><-p><-s></.bf/sh><-c>');
    expect(shown).toMatch(/<app>$/);
  });
  it('sets PATH and HOME, which the image may override', () => {
    expect(guestScript({ argv: ['/x'], env: { PATH: '/only' }, user })).toContain('env -i PATH=/only HOME=/root /x');
    expect(() => guestScript({ argv: [], env: {}, user })).toThrow('no command');
  });
});
