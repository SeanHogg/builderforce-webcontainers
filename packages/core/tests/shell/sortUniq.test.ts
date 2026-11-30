import { describe, expect, it } from 'vitest';
import { exec, kernelWith } from '../node/helpers.js';
import { commandText } from '../../src/shell/commandText.js';
import { tokenize } from '../../src/shell/tokenize.js';

const sh = (script: string, files: Record<string, string> = {}) => exec(kernelWith(files), 'bfsh', ['-c', script]);

describe('sort', () => {
  it('sorts lines, and with -r reverses', async () => {
    expect((await sh('printf "b\\na\\nc\\n" | sort')).output).toBe('a\nb\nc\n');
    expect((await sh('printf "b\\na\\nc\\n" | sort -r')).output).toBe('c\nb\na\n');
  });

  it('-n compares numerically; -rn puts the largest first', async () => {
    expect((await sh('printf "10\\n9\\n100\\n" | sort')).output).toBe('10\n100\n9\n');
    expect((await sh('printf "10\\n9\\n100\\n" | sort -n')).output).toBe('9\n10\n100\n');
    expect((await sh('printf "10\\n9\\n100\\n" | sort -rn')).output).toBe('100\n10\n9\n');
  });

  it('-u drops duplicates', async () => {
    expect((await sh('printf "b\\na\\nb\\n" | sort -u')).output).toBe('a\nb\n');
  });

  it('-k with -t sorts by a field', async () => {
    const data = 'x,3\\ny,1\\nz,2\\n';
    expect((await sh(`printf "${data}" | sort -t, -k2`)).output).toBe('y,1\nz,2\nx,3\n');
    expect((await sh(`printf "${data}" | sort -t, -k2 -r`)).output).toBe('x,3\nz,2\ny,1\n');
  });

  it('-k splits on blanks by default and takes a numeric modifier', async () => {
    expect((await sh('printf "a 10\\nb 9\\n" | sort -k2n')).output).toBe('b 9\na 10\n');
    expect((await sh('printf "a 10\\nb 9\\n" | sort -k2,2')).output).toBe('a 10\nb 9\n');
  });

  it('reads named files and reports a missing one', async () => {
    expect((await sh('sort f.txt', { 'f.txt': 'b\na\n' })).output).toBe('a\nb\n');
    const missing = await sh('sort nope.txt');
    expect(missing.code).not.toBe(0);
    expect(missing.output).toContain('nope.txt');
  });

  it('regression: sort exists as a command (was "command not found")', async () => {
    const { output } = await sh('printf "b\\na\\n" | sort');
    expect(output).not.toContain('not found');
  });
});

describe('sort keys and numbers', () => {
  it('regression: -k F.C starts at a character offset within the field', async () => {
    expect((await sh('printf "x ab9\\ny ab1\\nz ab5\\n" | sort -k2.3')).output).toBe('y ab1\nz ab5\nx ab9\n');
    // the field includes its leading blank (character 1), so -k2.2 starts at the letter
    expect((await sh('printf "x zb\\ny ab\\n" | sort -k2.2')).output).toBe('y ab\nx zb\n');
  });

  it('regression: -k F.C,F.C ends at a character within the field', async () => {
    expect((await sh('printf "q 1x9\\nq 1x2\\nq 0y5\\n" | sort -k2.1,2.1')).output).toBe('q 0y5\nq 1x2\nq 1x9\n');
  });

  it('regression: the f modifier folds case and b skips leading blanks', async () => {
    expect((await sh('printf "B\\na\\nC\\n" | sort -f')).output).toBe('a\nB\nC\n');
    expect((await sh('printf "k  b\\nk a\\n" | sort -k2b')).output).toBe('k a\nk  b\n');
    expect((await sh('printf "k b\\nk A\\n" | sort -k2f')).output).toBe('k A\nk b\n');
  });

  it('regression: a key-level r is not cancelled by a global -r (they apply to different comparisons)', async () => {
    // key 2 reversed; ties on the key fall to the whole line, which the global -r reverses
    expect((await sh('printf "a 1\\nb 1\\nc 2\\n" | sort -k2r -r')).output).toBe('c 2\nb 1\na 1\n');
    expect((await sh('printf "a 1\\nb 1\\nc 2\\n" | sort -k2r')).output).toBe('c 2\na 1\nb 1\n');
    expect((await sh('printf "a 1\\nb 2\\n" | sort -k2 -r')).output).toBe('b 2\na 1\n');
  });

  it('regression: -n reads digits only, not an exponent', async () => {
    // 1e3 reads as 1, so it sorts before 2
    expect((await sh('printf "2\\n1e3\\n" | sort -n')).output).toBe('1e3\n2\n');
  });
});

describe('uniq', () => {
  const input = 'printf "a\\na\\nb\\nc\\nc\\nc\\n"';
  it('collapses adjacent duplicates', async () => {
    expect((await sh(`${input} | uniq`)).output).toBe('a\nb\nc\n');
  });
  it('-c prefixes counts', async () => {
    expect((await sh(`${input} | uniq -c`)).output).toBe('      2 a\n      1 b\n      3 c\n');
  });
  it('-d keeps only repeated lines, -u only unique ones', async () => {
    expect((await sh(`${input} | uniq -d`)).output).toBe('a\nc\n');
    expect((await sh(`${input} | uniq -u`)).output).toBe('b\n');
  });
  it('sort | uniq -c | sort -rn composes', async () => {
    expect((await sh('printf "x\\ny\\nx\\nx\\ny\\nz\\n" | sort | uniq -c | sort -rn')).output).toBe('      3 x\n      2 y\n      1 z\n');
  });
  it('regression: -i ignores case when comparing', async () => {
    expect((await sh('printf "A\\na\\nb\\n" | uniq -i')).output).toBe('A\nb\n');
    expect((await sh('printf "A\\na\\nb\\n" | uniq')).output).toBe('A\na\nb\n');
  });
  it('regression: -f N skips N fields when comparing', async () => {
    expect((await sh('printf "1 x\\n2 x\\n3 y\\n" | uniq -f 1')).output).toBe('1 x\n3 y\n');
    expect((await sh('printf "1 x\\n2 x\\n" | uniq')).output).toBe('1 x\n2 x\n');
  });
  it('regression: a second operand is the output file, not more input', async () => {
    const { output } = await sh('uniq in.txt out.txt; cat out.txt', { 'in.txt': 'a\na\nb\n' });
    expect(output).toBe('a\nb\n');
  });
  it('regression: uniq exists as a command (was "command not found")', async () => {
    expect((await sh('printf "a\\na\\n" | uniq')).output).toBe('a\n');
  });
});

describe('jobs', () => {
  it('regression: jobs prints the command text', async () => {
    const { output } = await sh('sleep 5 & jobs; echo done');
    expect(output).toBe('[1]  Running    sleep 5 &\ndone\n');
  });

  it('numbers several jobs and keeps arguments', async () => {
    const { output } = await sh('sleep 5 & sleep 6 & jobs');
    expect(output).toBe('[1]  Running    sleep 5 &\n[2]  Running    sleep 6 &\n');
  });

  it('commandText normalises whitespace and keeps a subshell tight', () => {
    expect(commandText(tokenize('echo   a  |  grep b'))).toBe('echo a | grep b');
    expect(commandText(tokenize('(sleep 1)'))).toBe('(sleep 1)');
  });

  it('regression: consecutive newlines make one separator, not ;;', () => {
    expect(commandText(tokenize('(a\n\n\nb)'))).toBe('(a; b)');
    expect(commandText(tokenize('{ a;\nb; }'))).not.toContain(';;');
  });
});
