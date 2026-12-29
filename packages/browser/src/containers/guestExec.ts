/** Runs one more command inside a container that is already running. */
import type { ExecResult } from './protocol.js';
import { MAX_EXEC_OUTPUT } from './protocol.js';
import type { Machine } from './machine.js';

let nextExec = 1;

export async function execInGuest(machine: Machine, script: string): Promise<ExecResult> {
  const id = nextExec++;
  await machine.writeFile(`exec-${id}.sh`, script);
  const exited = machine.next('exec-exit', (message) => message.id === id);
  machine.send(`exec ${id}`);
  const { code } = await exited;
  const [output] = await Promise.all([machine.takeFile(`exec-${id}.out`), machine.takeFile(`exec-${id}.sh`)]);
  return { exitCode: code, output: new TextDecoder().decode(output).slice(0, MAX_EXEC_OUTPUT) };
}
