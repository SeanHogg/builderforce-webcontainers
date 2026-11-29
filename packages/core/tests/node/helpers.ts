import { Kernel, type KernelOptions } from '../../src/system/kernel.js';
import { defaultPrograms } from '../../src/system/programs.js';
import type { FlatFiles } from '../../src/vfs.js';

export async function readAll(stream: ReadableStream<string>): Promise<string> {
  let text = '';
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return text;
    text += value;
  }
}

export function kernelWith(files: FlatFiles = {}, options: Partial<KernelOptions> = {}): Kernel {
  const kernel = new Kernel({ programs: defaultPrograms(), ...options });
  kernel.fs.writeTree(files);
  return kernel;
}

/** Spawn and wait: output (stdout+stderr interleaved) and exit code. */
export async function exec(kernel: Kernel, command: string, args: string[] = [], options: { cwd?: string; input?: string; env?: Record<string, string> } = {}) {
  const proc = kernel.run(command, args, { cwd: options.cwd, env: options.env });
  if (options.input !== undefined) {
    const writer = proc.stdin.getWriter();
    await writer.write(options.input);
    await writer.close();
  }
  const [output, code] = await Promise.all([readAll(proc.combinedOutput), proc.wait()]);
  return { output, code };
}

export async function runNode(files: FlatFiles, entry = 'index.js', args: string[] = [], options: { input?: string } = {}) {
  const kernel = kernelWith(files);
  return { kernel, ...(await exec(kernel, 'node', [entry, ...args], options)) };
}

/** Resolve once `condition` holds (polled). */
export function until(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (condition()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error('timed out waiting for a condition'));
      }
    }, 5);
  });
}

/** Start `server.js` and wait for its port to open. */
export async function serve(files: Record<string, string>): Promise<{ kernel: Kernel; output: Promise<string>; kill(): void }> {
  const kernel = kernelWith(files);
  const ready = new Promise<void>((resolve) => kernel.servers.onListening(() => resolve()));
  const proc = kernel.run('node', ['server.js']);
  const output = readAll(proc.combinedOutput);
  await ready;
  return { kernel, output, kill: () => proc.kill() };
}
