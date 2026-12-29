/** Boots the built image in Node, runs a program in a container and checks its output, exit code, exec and volume. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tar } from '@seanhogg/builderforce-webcontainers-core';
import { V86 } from 'v86';
import { IMAGE_DIR } from './imagePins.mjs';

const TIMEOUT_MS = 120_000;
const MEMORY_MB = 128;
const PROGRAM_EXIT_CODE = 7;
const text = new TextEncoder();
const started = performance.now();
const elapsed = () => `${((performance.now() - started) / 1000).toFixed(1)} s`;

const image = async (name) => ({ buffer: new Uint8Array(await readFile(join(IMAGE_DIR, name))).buffer });
const wasm = await readFile(join(IMAGE_DIR, 'v86.wasm'));
const emulator = new V86({
  wasm_fn: async (imports) => (await WebAssembly.instantiate(wasm, imports)).instance.exports,
  memory_size: MEMORY_MB * 1024 * 1024,
  bios: await image('seabios.bin'),
  vga_bios: await image('vgabios.bin'),
  bzimage: await image('vmlinuz'),
  initrd: await image('initramfs.gz'),
  cmdline: 'console=ttyS0 quiet panic=-1 mitigations=off nowatchdog random.trust_cpu=on',
  filesystem: {},
  net_device: { type: 'virtio', relay_url: 'fetch' },
  uart1: true,
  autostart: true,
  disable_speaker: true,
});

let output = '';
let controlLine = '';
const seen = [];
const waiting = new Map();
const fail = (reason) => {
  console.error(`${reason}\nControl messages: ${JSON.stringify(seen)}\nSerial output:\n${output}`);
  process.exit(1);
};
const timer = setTimeout(() => fail(`The boot test did not finish in ${TIMEOUT_MS / 1000} s.`), TIMEOUT_MS);

emulator.add_listener('serial0-output-byte', (byte) => (output += String.fromCharCode(byte)));
emulator.add_listener('serial1-output-byte', (byte) => {
  if (byte !== 10) return void (controlLine += String.fromCharCode(byte));
  const [message, ...rest] = controlLine.split(' ');
  controlLine = '';
  seen.push([message, ...rest].join(' '));
  if (message === 'failed') fail(rest.join(' '));
  waiting.get(message)?.(rest);
});
const next = (message) => new Promise((resolve) => waiting.set(message, resolve));
const send = (line) => emulator.serial_send_bytes(1, text.encode(`${line}\n`));
const expect = (what, actual, expected) => actual === expected || fail(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}.`);

await next('ready');
console.log(`ready after ${elapsed()}`);
const files = {
  'rootfs.tar': tar({ 'etc/issue': 'boot test\n' }),
  mounts: 'data /data\n',
  hosts: '127.0.0.1 localhost\n',
  'resolv.conf': 'nameserver 192.168.86.1\n',
  hostname: 'boot-test\n',
  'start.sh': `trap 'exit ${PROGRAM_EXIT_CODE}' TERM\necho ok >/data/result\necho ok\nwhile :; do /.bf/busybox sleep 1; done\n`,
  'exec-1.sh': '/.bf/busybox hostname; /.bf/busybox cat /data/result /etc/issue\nexit 3\n',
};
for (const [name, content] of Object.entries(files)) await emulator.create_file(name, typeof content === 'string' ? text.encode(content) : content);

const programStarted = next('started');
send('start');
await programStarted;
await new Promise((resolve) => setTimeout(resolve, 1000));
const executed = next('exec-exit');
send('exec 1');
expect('exec exit code', (await executed).join(' '), '1 3');
expect('exec output', new TextDecoder().decode(await emulator.read_file('exec-1.out')), 'boot-test\nok\nboot test\n');
const saved = next('saved');
send('save data');
await saved;
const exited = next('exit');
send('signal 15');
expect('exit code', (await exited)[0], String(PROGRAM_EXIT_CODE));
expect('output', output.split('\x1e')[1], 'ok\n');
clearTimeout(timer);
console.log(`The image boots and runs a container (${elapsed()}). ${seen.filter((line) => line.startsWith('usage')).at(-1)}`);
process.exit(0);
