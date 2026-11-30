/**
 * Shell gaps: `$(( ))` arithmetic expansion, `fg` / `bg` job control, and `npx`
 * for packages without (or with several) bins.
 */
import { describe, expect, it } from 'vitest';
import { exec, kernelWith } from '../node/helpers.js';
import { fakeRegistry, REGISTRY } from '../installer/fakeRegistry.js';
import { parse, type SimpleCommand } from '../../src/shell/parse.js';
import { shellCommandWords, splitCommandLine } from '../../src/shell/commandLine.js';
import { binToRun, installedName } from '../../src/shell/npxBin.js';
import { resolveJob } from '../../src/shell/jobControl.js';
import type { Kernel } from '../../src/system/kernel.js';

const sh = (kernel: Kernel, script: string) => exec(kernel, 'bfsh', ['-c', script]);

describe('arithmetic expansion', () => {
  it('parses $(( )) as an arithmetic segment, and $( (a) ) as a command', () => {
    const [arith, command] = (parse('echo $((1 + 2)); echo $( (echo a) )').map((list) => (list.first.commands[0] as SimpleCommand).words[1]![0]));
    expect(arith).toMatchObject({ kind: 'arith', quoted: false });
    expect(command).toMatchObject({ kind: 'cmd' });
  });

  it('expands integer arithmetic with precedence, parentheses and ** in words', async () => {
    const { output, code } = await sh(kernelWith(), 'echo $((1 + 2 * 3)) $(( (1 + 2) * 3 )) $((2 ** 10)) $((7 / 2)) $((7 % 3)) "$((10 - 4))"');
    expect(code).toBe(0);
    expect(output).toBe('7 9 1024 3 1 6\n');
  });

  it('reads variables bare or with $, and assigns inside', async () => {
    const { output } = await sh(kernelWith(), 'x=4; y=$((x * 2 + 1)); echo $y $(( $x + $y )) $((x++)) $x $((x = 10)) $x');
    expect(output).toBe('9 13 4 5 10 10\n');
  });

  it('counts in a loop (i=$((i+1)))', async () => {
    const { output } = await sh(kernelWith(), 'i=0; while [ $i -lt 3 ]; do i=$((i + 1)); echo "i=$i"; done');
    expect(output).toBe('i=1\ni=2\ni=3\n');
  });

  it('compares to 1 or 0, nests command substitution inside, and works inside double quotes', async () => {
    const { output } = await sh(kernelWith(), 'echo $((3 < 4)) $((3 > 4)) $(( $(echo 5) * 2 )) "n=$((2 + 2))"');
    expect(output).toBe('1 0 10 n=4\n');
  });

  it('a division by zero fails that command with a message and status 1, and the script goes on', async () => {
    const { output, code } = await sh(kernelWith(), 'echo before; echo $((1 / 0)); echo "status $?"; echo after');
    expect(output).toBe('before\nbfsh: 1 / 0: division by 0 (error token is "0")\nstatus 1\nafter\n');
    expect(code).toBe(0);
  });

  it('regression: $(command) and $( (subshell) ) still run as commands', async () => {
    const { output } = await sh(kernelWith(), 'echo $(echo one) $( (echo two) )');
    expect(output).toBe('one two\n');
  });

  it('reports the commands inside an arithmetic expression and keeps the line a shell line', () => {
    expect(shellCommandWords('echo $(( $(echo 1) + 2 ))')).toEqual([['echo', '1'], ['echo', '$(( $(echo 1) + 2 ))']]);
    expect(splitCommandLine('echo $((1 + 2))').kind).toBe('shell');
  });
});

describe('fg and bg', () => {
  it('fg waits for the background job, then returns its status', async () => {
    const { output } = await sh(kernelWith(), '(sleep 0.05; echo job-done; exit 3) & fg; echo "after $?"');
    expect(output).toBe('job-done\nafter 3\n');
  });

  it('without fg the shell does not wait (regression: `&` still returns at once)', async () => {
    const { output } = await sh(kernelWith(), '(sleep 0.05; echo job-done) & echo first; wait');
    expect(output).toBe('first\njob-done\n');
  });

  it('fg %n picks a job by number, and %% / %- by recency', async () => {
    const { output } = await sh(kernelWith(), '(sleep 0.08; echo one) & (sleep 0.03; echo two) & fg %1; echo end');
    expect(output).toBe('two\none\nend\n');
  });

  it('fg and bg with no such job fail with a message', async () => {
    const { output } = await sh(kernelWith(), 'fg; echo "fg $?"; bg %3; echo "bg $?"');
    expect(output).toBe('bfsh: fg: current: no such job\nfg 1\nbfsh: bg: %3: no such job\nbg 1\n');
  });

  it('bg on a running job says it already runs in the background and succeeds', async () => {
    const { output } = await sh(kernelWith(), '(sleep 0.03; echo ran) & bg %1; echo "status $?"; wait');
    expect(output).toBe('bfsh: bg: job 1 already in background\nstatus 0\nran\n');
  });

  it('resolves job specs', () => {
    const jobs = new Map([1, 2, 3].map((id) => [id, { id, done: Promise.resolve(0) }] as const));
    expect(resolveJob(undefined, jobs)?.id).toBe(3);
    expect(resolveJob('%%', jobs)?.id).toBe(3);
    expect(resolveJob('%+', jobs)?.id).toBe(3);
    expect(resolveJob('%-', jobs)?.id).toBe(2);
    expect(resolveJob('%1', jobs)?.id).toBe(1);
    expect(resolveJob('2', jobs)?.id).toBe(2);
    expect(resolveJob('%9', jobs)).toBeUndefined();
    expect(resolveJob('nope', jobs)).toBeUndefined();
    expect(resolveJob(undefined, new Map())).toBeUndefined();
  });

  it('regression: jobs and wait are unchanged', async () => {
    const { output } = await sh(kernelWith(), '(sleep 0.05) & jobs; wait; jobs; echo done');
    expect(output).toBe('[1]  Running    (sleep 0.05) &\ndone\n');
  });
});

describe('npx executable choice', () => {
  const kernelFor = async (packages: Parameters<typeof fakeRegistry>[0]) => {
    const registry = await fakeRegistry(packages);
    return kernelWith({ 'package.json': '{"name":"app"}' }, { fetch: registry.fetch as never, registry: REGISTRY });
  };

  it('a package with no bin has no executable to run: npm\'s message, status 1', async () => {
    const kernel = await kernelFor({ plain: { versions: { '1.0.0': {} } } });
    const { output, code } = await sh(kernel, 'npx plain');
    expect(output).toContain('npm error could not determine executable to run\n');
    expect(code).toBe(1);
  });

  it('several bins and none named like the package: same error (not another bin picked)', async () => {
    const kernel = await kernelFor({
      multi: { versions: { '1.0.0': { bin: { first: 'a.js', second: 'b.js' }, files: { 'a.js': 'console.log("a")', 'b.js': 'console.log("b")' } } } },
    });
    const { output, code } = await sh(kernel, 'npx multi');
    expect(output).toContain('npm error could not determine executable to run\n');
    expect(output).not.toMatch(/^[ab]$/m);
    expect(code).toBe(1);
  });

  it('a dependency\'s bin is never picked for a package that has none', async () => {
    const kernel = await kernelFor({
      plain: { versions: { '1.0.0': { dependencies: { tool: '^1.0.0' } } } },
      tool: { versions: { '1.0.0': { bin: { tool: 'cli.js' }, files: { 'cli.js': '#!/usr/bin/env node\nconsole.log("tool ran")' } } } },
    });
    const { output, code } = await sh(kernel, 'npx plain');
    expect(output).not.toContain('tool ran');
    expect(output).toContain('could not determine executable to run');
    expect(code).toBe(1);
  });

  it('runs the single bin even when it is not named like the package, and the bin named like the package among several', async () => {
    const kernel = await kernelFor({
      single: { versions: { '1.0.0': { bin: { other: 'cli.js' }, files: { 'cli.js': '#!/usr/bin/env node\nconsole.log("single ran")' } } } },
      named: { versions: { '1.0.0': { bin: { named: 'a.js', extra: 'b.js' }, files: { 'a.js': '#!/usr/bin/env node\nconsole.log("named ran")', 'b.js': 'console.log("extra")' } } } },
    });
    expect((await sh(kernel, 'npx single')).output).toContain('single ran\n');
    expect((await sh(kernel, 'npx named')).output).toContain('named ran\n');
  });

  it('-p pkg cmd runs cmd from the package, and a command it lacks is "command not found"', async () => {
    const kernel = await kernelFor({
      multi: { versions: { '1.0.0': { bin: { first: 'a.js', second: 'b.js' }, files: { 'a.js': '#!/usr/bin/env node\nconsole.log("first ran")', 'b.js': 'console.log("b")' } } } },
    });
    expect((await sh(kernel, 'npx -p multi first')).output).toContain('first ran\n');
    const missing = await sh(kernel, 'npx -p multi nothing');
    expect(missing.output).toContain('bfsh: command not found: nothing\n');
    expect(missing.code).toBe(127);
  });

  it('picks the bin from a manifest like libnpmexec', () => {
    expect(binToRun({ name: 'p', bin: 'cli.js' })).toBe('p');
    expect(binToRun({ name: '@s/p', bin: 'cli.js' })).toBe('p');
    expect(binToRun({ name: 'p', bin: { x: 'a.js' } })).toBe('x');
    expect(binToRun({ name: 'p', bin: { x: 'a.js', y: 'a.js' } })).toBe('x');
    expect(binToRun({ name: 'p', bin: { p: 'a.js', y: 'b.js' } })).toBe('p');
    expect(binToRun({ name: 'p', bin: { x: 'a.js', y: 'b.js' } })).toBeUndefined();
    expect(binToRun({ name: 'p' })).toBeUndefined();
    expect(binToRun(undefined)).toBeUndefined();
  });

  it('names the package a spec installs', () => {
    expect(installedName('pkg')).toBe('pkg');
    expect(installedName('pkg@1.2.3')).toBe('pkg');
    expect(installedName('@scope/pkg@latest')).toBe('@scope/pkg');
    expect(installedName('@scope/pkg')).toBe('@scope/pkg');
  });
});
