import { expect, test } from '../lib/harness';

test.describe.configure({ mode: 'parallel' });

/** Run a bfsh script in a fresh runtime; returns its trimmed output and exit code. */
async function sh(rt: import('../lib/harness').Runtime, script: string) {
  const result = await rt.run('bfsh', ['-c', script], { timeoutMs: 60_000 });
  expect(result.timedOut, `bfsh timed out:\n${result.out}`).toBe(false);
  return { out: result.out.replace(/\r\n/g, '\n'), code: result.code };
}

test.describe('6 Shell (bfsh)', () => {
  test.beforeEach(async ({ rt }) => {
    await rt.boot({ files: { 'package.json': '{}', 'data.txt': 'pear\napple\nfig\napple\n' } });
  });

  test('pipes and pipefail', async ({ rt }) => {
    expect((await sh(rt, 'cat data.txt | grep ap | head -2')).out).toBe('apple\napple\n');
    expect((await sh(rt, 'cat data.txt | grep -c apple')).out).toBe('2\n');
    const failing = await sh(rt, 'false | cat; echo "status $?"');
    expect(failing.out).toBe('status 1\n'); // pipefail is on
    expect((await sh(rt, 'set +o pipefail; false | cat; echo "status $?"')).out).toBe('status 0\n');
  });

  test('redirects: >, >>, <, 2>&1', async ({ rt }) => {
    const out = await sh(rt, `echo one > r.txt; echo two >> r.txt; cat r.txt; wc -l < r.txt; ls /nope 2> err.txt; cat err.txt | head -1; (echo out; ls /nope) > both.txt 2>&1; wc -l < both.txt`);
    expect(out.out).toMatch(/^one\ntwo\n\s*2\n.+\n\s*2\n$/);
  });

  test('control flow: if/elif/else, for, while, until, case', async ({ rt }) => {
    const script = `
      n=5
      if [ $n -lt 3 ]; then echo small; elif [ $n -lt 10 ]; then echo medium; else echo large; fi
      for x in a b c; do printf "%s," $x; done; echo
      i=0; while [ $i -lt 3 ]; do i=$((i+1)); done; echo "while $i"
      j=0; until [ $j -ge 2 ]; do j=$((j+1)); done; echo "until $j"
      case "hello.txt" in *.md) echo md;; *.txt) echo txt;; *) echo other;; esac`;
    expect((await sh(rt, script)).out).toBe('medium\na,b,c,\nwhile 3\nuntil 2\ntxt\n');
  });

  test('functions with local and return', async ({ rt }) => {
    const script = `
      x=outer
      f() { local x=inner; echo "in:$x"; return 4; }
      f; echo "status $? x=$x"
      add() { echo $(($1 + $2)); }
      echo "sum $(add 2 3)"`;
    expect((await sh(rt, script)).out).toBe('in:inner\nstatus 4 x=outer\nsum 5\n');
  });

  test('here-documents: expanding, quoted and <<- tab-stripped', async ({ rt }) => {
    const script = `name=World
cat <<EOF
Hello $name
EOF
cat <<'RAW'
Hello $name
RAW
cat <<-TABS
\tindented
\tTABS
`;
    const out = (await sh(rt, script)).out;
    expect(out).toBe('Hello World\nHello $name\nindented\n');
  });

  test('$(( )) arithmetic', async ({ rt }) => {
    expect((await sh(rt, 'echo $((1 + 2 * 3)) $(( (1 + 2) * 3 )) $((2 ** 10)) $((7 / 2)) $((7 % 3)); x=4; echo $((x++)) $x $((x = 10))')).out).toBe('7 9 1024 3 1\n4 5 10\n');
  });

  test('background jobs: jobs, fg and bg', async ({ rt }) => {
    const fg = await sh(rt, '(sleep 0.3; echo job-done; exit 3) & fg; echo "after $?"');
    expect(fg.out).toBe('job-done\nafter 3\n');
    const jobs = await sh(rt, 'sleep 1 & jobs; wait; echo finished');
    expect(jobs.out).toMatch(/\[1\]\s+Running/);
    expect(jobs.out.trim().endsWith('finished')).toBe(true);
    const bg = await sh(rt, '(sleep 0.2; echo ran) & bg %1; echo "status $?"; wait');
    expect(bg.out).toBe('bfsh: bg: job 1 already in background\nstatus 0\nran\n');
    const none = await sh(rt, 'fg; echo "fg $?"');
    expect(none.out).toBe('bfsh: fg: current: no such job\nfg 1\n');
  });
});
