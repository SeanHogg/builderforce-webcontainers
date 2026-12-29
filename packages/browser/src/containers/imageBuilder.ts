/**
 * Builds an image from a Dockerfile, in the container's own Worker. `COPY` and settings change the root file system in
 * memory; `RUN` lines with no `COPY`, `WORKDIR` or `USER` between them share one virtual machine, whose files are read back afterwards.
 */
import {
  applyLayers, effectiveCommand, expandWord, globToRegExp, guestScript, imageEnv, parseDockerfile, placeEntry, resolveGuestUser, resolveInRootfs, untar,
  type CommandForm, type DockerfileInstruction, type DockerfileStage, type ImageSettings, type RootFs, type TarEntry,
} from '@seanhogg/builderforce-webcontainers-core/containers';
import { execInGuest } from './guestExec.js';
import { memoryProblem, startProgram } from './guestProgram.js';
import type { Machine } from './machine.js';
import type { BuildInput, PulledImage } from './protocol.js';
import { unpackImage } from './unpackImage.js';

const DEFAULT_SHELL = ['/bin/sh', '-c'];
const IDLE = ['/.bf/busybox', 'sleep', '2147483647'];
/** Settings that depend on the files earlier `RUN` lines leave: the folder one made, the user one added. */
const READS_FILES: ReadonlySet<DockerfileInstruction['kind']> = new Set(['WORKDIR', 'USER']);
/** Paths the machine makes for itself. */
const MACHINE_PATHS: ReadonlySet<string> = new Set(['.bf']);
const EMPTY_BASE = 'scratch';
const OCTAL_MODE = /^[0-7]{3,4}$/;
const NUMERIC_OWNER = /^(\d+)(?::(\d+))?$/;

export interface BuiltImage {
  rootfs: RootFs;
  settings: ImageSettings;
}

export interface BuildHost {
  pull(image: string): Promise<PulledImage>;
  boot(): Promise<Machine>;
  /** The memory `boot`'s machines have. */
  memoryMb: number;
  log(text: string): void;
}

interface Stage extends BuiltImage {
  args: Record<string, string>;
  /** This stage has a `CMD` of its own, which a later `ENTRYPOINT` keeps. */
  hasOwnCommand?: boolean;
}

type RunInstruction = Extract<DockerfileInstruction, { kind: 'RUN' }>;
type CopyInstruction = Extract<DockerfileInstruction, { kind: 'COPY' | 'ADD' }>;
type SettingInstruction = Exclude<DockerfileInstruction, RunInstruction | CopyInstruction>;

const failAt = (line: number, message: string): never => {
  throw new Error(`Dockerfile line ${line}: ${message}`);
};

const cloneSettings = (settings: ImageSettings | null | undefined): ImageSettings => structuredClone(settings ?? {});

/** What `$NAME` means at this point: build arguments, with the image's environment winning. */
const variablesOf = (stage: Stage): Record<string, string> => ({ ...stage.args, ...imageEnv(stage.settings) });

const absolutePath = (stage: Stage, path: string): string => {
  const joined = path.startsWith('/') ? path : `${stage.settings.WorkingDir || '/'}/${path}`;
  return `/${joined.split('/').filter((segment) => segment !== '' && segment !== '.').join('/')}`;
};

const commandOf = (stage: Stage, command: CommandForm): string[] => (command.form === 'exec' ? command.argv : [...(stage.settings.Shell ?? DEFAULT_SHELL), command.text]);

/** Make `path` a directory, with the ones above it, where nothing is there yet. */
function makeDirectory(rootfs: RootFs, path: string): void {
  const segments = path.split('/').filter(Boolean);
  for (let depth = 1; depth <= segments.length; depth++) {
    const directory = segments.slice(0, depth).join('/');
    if (!rootfs.has(resolveInRootfs(rootfs, directory))) placeEntry(rootfs, { path: directory, type: 'directory', mode: 0o755, data: new Uint8Array(0) });
  }
}

/** The context's files with their directories, as `COPY` sees them. */
function contextTree(files: BuildInput['files']): RootFs {
  const tree = new Map<string, TarEntry>();
  for (const [path, data] of Object.entries(files)) {
    const segments = path.split('/');
    for (let depth = 1; depth < segments.length; depth++) {
      const directory = segments.slice(0, depth).join('/');
      if (!tree.has(directory)) tree.set(directory, { path: directory, type: 'directory', mode: 0o755, data: new Uint8Array(0) });
    }
    // The project's file system keeps no mode, so a script is told by its first line.
    const executable = data[0] === 0x23 && data[1] === 0x21;
    tree.set(path, { path, type: 'file', mode: executable ? 0o755 : 0o644, data });
  }
  return tree;
}

function copyInto(stage: Stage, instruction: CopyInstruction, source: RootFs, fromImage: boolean): void {
  const variables = variablesOf(stage);
  const expand = (word: string) => expandWord(word, variables);
  const { line } = instruction;
  const mode = instruction.chmod === undefined ? undefined : OCTAL_MODE.test(instruction.chmod) ? parseInt(instruction.chmod, 8) : failAt(line, `--chmod=${instruction.chmod} is not an octal mode.`);
  const owner = ownerOf(stage, instruction);
  const target = expand(instruction.destination);
  const destination = absolutePath(stage, target);
  const isDirectory = target.endsWith('/') || target === '.' || instruction.sources.length > 1 || stage.rootfs.get(resolveInRootfs(stage.rootfs, destination))?.type === 'directory';
  const put = (entry: TarEntry, path: string) => {
    const own = fromImage && !instruction.chown ? {} : { uid: owner.uid, gid: owner.gid };
    makeDirectory(stage.rootfs, path.slice(0, path.lastIndexOf('/')));
    placeEntry(stage.rootfs, { ...entry, ...own, ...(mode !== undefined && entry.type === 'file' ? { mode } : {}), path });
  };
  for (const raw of instruction.sources) {
    const named = expand(raw).split('/').filter((segment) => segment !== '' && segment !== '.').join('/');
    if (named.split('/').includes('..')) failAt(line, `${raw} leaves the build context.`);
    // An image's own links are followed (`/lib` may be one); the project has none.
    const wanted = fromImage && !/[*?[]/.test(named) ? resolveInRootfs(source, named) : named;
    const pattern = globToRegExp(wanted);
    const matches = wanted === '' ? [''] : [...source.keys()].filter((path) => pattern.test(path));
    if (matches.length === 0) failAt(line, `${raw} is not in the build context (a .env file never is).`);
    for (const match of matches) {
      const entry = source.get(match);
      if (match !== '' && entry?.type !== 'directory') {
        put(entry!, isDirectory ? `${destination}/${match.slice(match.lastIndexOf('/') + 1)}` : destination);
        continue;
      }
      // A directory's contents are copied, not the directory itself.
      const below = match === '' ? '' : `${match}/`;
      for (const [path, child] of source) if (path.startsWith(below) && path !== match) put(child, `${destination}/${path.slice(below.length)}`);
    }
  }
}

function ownerOf(stage: Stage, { chown, line }: CopyInstruction): { uid: number; gid: number } {
  if (!chown) return { uid: 0, gid: 0 };
  const value = expandWord(chown, variablesOf(stage));
  const numeric = NUMERIC_OWNER.exec(value);
  if (numeric) return { uid: Number(numeric[1]), gid: Number(numeric[2] ?? numeric[1]) };
  const found = resolveGuestUser(stage.rootfs, value);
  return found.ok ? found.user : failAt(line, found.reason);
}

/** A `RUN` line with the settings and arguments in force at it. */
interface RunStep {
  instruction: RunInstruction;
  settings: ImageSettings;
  args: Record<string, string>;
}

async function runGroup(stage: Stage, group: readonly RunStep[], host: BuildHost): Promise<void> {
  const problem = memoryProblem(stage.rootfs, host.memoryMb);
  if (problem) failAt(group[0]!.instruction.line, problem);
  const machine = await host.boot();
  try {
    await startProgram(machine, { name: 'build', rootfs: stage.rootfs, script: guestScript({ argv: IDLE, env: {}, user: { uid: 0, gid: 0, home: '/root' } }) });
    for (const { instruction, settings, args } of group) {
      const { line, command } = instruction;
      const argv = commandOf({ ...stage, settings }, command);
      host.log(`RUN ${command.form === 'exec' ? argv.join(' ') : command.text}\n`);
      const user = resolveGuestUser(stage.rootfs, settings.User);
      if (!user.ok) return failAt(line, user.reason);
      const { exitCode, output } = await execInGuest(machine, guestScript({ argv, env: { ...args, ...imageEnv(settings) }, workingDir: settings.WorkingDir, user: user.user }));
      host.log(output);
      if (exitCode !== 0) failAt(line, `RUN exited with code ${exitCode}.`);
    }
    const snapshot = machine.next(['snapshot-ready', 'snapshot-failed']);
    machine.send('snapshot');
    if ((await snapshot).kind === 'snapshot-failed') failAt(group.at(-1)!.instruction.line, 'The files could not be read back.');
    stage.rootfs = applyLayers([untar(await machine.takeFile('snapshot.tar'))]);
    for (const path of MACHINE_PATHS) stage.rootfs.delete(path);
  } finally {
    await machine.destroy();
  }
}

/** Applies an instruction that neither copies files nor runs a command. */
function applySetting(stage: Stage, instruction: SettingInstruction, input: BuildInput, globalArgs: Readonly<Record<string, string>>): void {
  const { settings } = stage;
  const variables = variablesOf(stage);
  const expand = (word: string) => expandWord(word, variables);
  switch (instruction.kind) {
    case 'ARG': {
      const value = input.args?.[instruction.name] ?? (instruction.value === undefined ? globalArgs[instruction.name] : expand(instruction.value));
      if (value !== undefined) stage.args[instruction.name] = value;
      return;
    }
    case 'ENV': {
      const env = { ...imageEnv(settings), ...Object.fromEntries(instruction.pairs.map(([name, value]) => [name, expand(value)])) };
      settings.Env = Object.entries(env).map(([name, value]) => `${name}=${value}`);
      return;
    }
    case 'LABEL':
      settings.Labels = { ...settings.Labels, ...Object.fromEntries(instruction.pairs.map(([name, value]) => [expand(name), expand(value)])) };
      return;
    case 'WORKDIR':
      settings.WorkingDir = absolutePath(stage, expand(instruction.value));
      makeDirectory(stage.rootfs, settings.WorkingDir);
      return;
    case 'USER':
      settings.User = expand(instruction.value);
      return;
    case 'STOPSIGNAL':
      settings.StopSignal = expand(instruction.value);
      return;
    case 'EXPOSE':
      settings.ExposedPorts = { ...settings.ExposedPorts, ...Object.fromEntries(instruction.values.map((value) => [expand(value), {}])) };
      return;
    case 'VOLUME':
      settings.Volumes = { ...settings.Volumes, ...Object.fromEntries(instruction.values.map((value) => [expand(value), {}])) };
      return;
    case 'SHELL':
      settings.Shell = instruction.argv;
      return;
    case 'CMD':
      settings.Cmd = commandOf(stage, instruction.command);
      stage.hasOwnCommand = true;
      return;
    case 'ENTRYPOINT':
      settings.Entrypoint = commandOf(stage, instruction.command);
      // As in Docker, a new entry point drops the base image's arguments.
      if (!stage.hasOwnCommand) settings.Cmd = null;
      return;
  }
}

/** The stages `target` needs, itself included: the others are not built. */
function neededStages(stages: readonly DockerfileStage[], target: string | undefined, fromOf: (stage: DockerfileStage) => string): Set<DockerfileStage> {
  const find = (name: string, before = stages.length) => stages.find((stage, index) => index < before && (stage.name === name.toLowerCase() || String(index) === name));
  const last = target === undefined ? stages.at(-1)! : find(target);
  if (!last) throw new Error(`The Dockerfile has no stage "${target}".`);
  const needed = new Set<DockerfileStage>();
  const add = (stage: DockerfileStage): void => {
    if (needed.has(stage)) return;
    needed.add(stage);
    const at = stages.indexOf(stage);
    const names = [fromOf(stage), ...stage.instructions.flatMap((instruction) => (instruction.kind === 'COPY' && instruction.from ? [instruction.from] : []))];
    for (const name of names) {
      const other = find(name, at);
      if (other) add(other);
    }
  };
  add(last);
  return needed;
}

export async function buildImage(input: BuildInput, host: BuildHost): Promise<BuiltImage> {
  const file = parseDockerfile(input.dockerfile);
  for (const { line, message } of file.issues.filter(({ severity }) => severity === 'warning')) host.log(`Dockerfile line ${line}: ${message}\n`);
  const errors = file.issues.filter(({ severity }) => severity === 'error');
  if (errors.length > 0) throw new Error(errors.map(({ line, message }) => `Dockerfile line ${line}: ${message}`).join('\n'));

  const globalArgs: Record<string, string> = {};
  for (const { name, value } of file.globalArgs) globalArgs[name] = input.args?.[name] ?? expandWord(value ?? '', globalArgs);
  const fromOf = (stage: DockerfileStage) => expandWord(stage.from, globalArgs);
  const needed = neededStages(file.stages, input.target, fromOf);
  const built = new Map<string, Stage>();
  const context = contextTree(input.files);
  /** An image named by `FROM` or `COPY --from` that is not a stage. */
  const pull = async (name: string): Promise<Stage> => {
    if (name === EMPTY_BASE) return { rootfs: new Map(), settings: {}, args: {} };
    host.log(`Pulling ${name}\n`);
    const image = await host.pull(name);
    return { rootfs: await unpackImage(image), settings: cloneSettings(image.config.config), args: {} };
  };
  /** Each image is downloaded and unpacked once, however many lines name it. A stage copies it before changing it. */
  const images = new Map<string, Promise<Stage>>();
  const pulled = (name: string): Promise<Stage> => {
    const image = images.get(name) ?? pull(name);
    images.set(name, image);
    return image;
  };

  let result: Stage | undefined;
  for (const [index, definition] of file.stages.entries()) {
    if (!needed.has(definition)) continue;
    const from = fromOf(definition);
    const base = built.get(from.toLowerCase()) ?? (await pulled(from));
    const stage: Stage = { rootfs: new Map(base.rootfs), settings: cloneSettings(base.settings), args: {} };
    let group: RunStep[] = [];
    const flush = async () => {
      if (group.length > 0) await runGroup(stage, group, host);
      group = [];
    };
    for (const instruction of definition.instructions) {
      if (instruction.kind === 'RUN') group.push({ instruction, settings: structuredClone(stage.settings), args: { ...stage.args } });
      else if (instruction.kind === 'COPY' || instruction.kind === 'ADD') {
        await flush();
        if (!instruction.from) copyInto(stage, instruction, context, false);
        else {
          const source = expandWord(instruction.from, variablesOf(stage));
          copyInto(stage, instruction, (built.get(source.toLowerCase()) ?? (await pulled(source))).rootfs, true);
        }
      } else {
        if (READS_FILES.has(instruction.kind)) await flush();
        applySetting(stage, instruction, input, globalArgs);
      }
    }
    await flush();
    built.set(String(index), stage);
    if (definition.name) built.set(definition.name, stage);
    result = stage;
  }
  if (effectiveCommand(result!.settings, {}).length === 0) host.log('The image names no command; the service must give one.\n');
  return { rootfs: result!.rootfs, settings: result!.settings };
}
