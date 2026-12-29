/** Reads a Dockerfile into stages. What it cannot do is an issue at its line, never a silent skip. */

export interface DockerfileIssue {
  line: number;
  severity: 'error' | 'warning';
  message: string;
}

/** An instruction's text as written: an exec form (`["a", "b"]`), or one line. */
export type CommandForm = { form: 'exec'; argv: string[] } | { form: 'shell'; text: string };

interface InstructionBase {
  line: number;
}

interface CopyArguments {
  sources: string[];
  destination: string;
  from?: string;
  chown?: string;
  chmod?: string;
}

export type DockerfileInstruction = InstructionBase &
  (
    | { kind: 'RUN'; command: CommandForm }
    | { kind: 'CMD' | 'ENTRYPOINT'; command: CommandForm }
    | ({ kind: 'COPY' } & CopyArguments)
    | ({ kind: 'ADD' } & CopyArguments)
    | { kind: 'ENV' | 'LABEL'; pairs: Array<[name: string, value: string]> }
    | { kind: 'ARG'; name: string; value?: string }
    | { kind: 'WORKDIR' | 'USER' | 'STOPSIGNAL'; value: string }
    | { kind: 'EXPOSE' | 'VOLUME'; values: string[] }
    | { kind: 'SHELL'; argv: string[] }
  );

export interface DockerfileStage {
  line: number;
  /** An image, or an earlier stage's name. */
  from: string;
  name?: string;
  instructions: DockerfileInstruction[];
}

export interface Dockerfile {
  /** `ARG`s before the first `FROM`: only `FROM` lines see them. */
  globalArgs: Array<{ name: string; value?: string }>;
  stages: DockerfileStage[];
  issues: DockerfileIssue[];
}

interface LogicalLine {
  line: number;
  text: string;
}

/** Joins `\` continuations and drops comments, which may sit between continued lines. */
function logicalLines(text: string): LogicalLine[] {
  const lines: LogicalLine[] = [];
  let open: LogicalLine | undefined;
  text.split(/\r?\n/).forEach((raw, index) => {
    if (/^\s*#/.test(raw) || (open && raw.trim() === '')) return;
    const continues = /\\\s*$/.test(raw);
    const part = continues ? raw.replace(/\\\s*$/, '') : raw;
    if (open) open.text += part;
    else open = { line: index + 1, text: part };
    if (continues) return;
    if (open.text.trim() !== '') lines.push({ line: open.line, text: open.text.trim() });
    open = undefined;
  });
  if (open && (open as LogicalLine).text.trim() !== '') lines.push(open);
  return lines;
}

/** Splits on spaces outside quotes. Quotes stay when `keepQuotes`, so variables inside single quotes can be told apart later. */
function words(text: string): string[] {
  const found: string[] = [];
  const pattern = /(?:[^\s"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+/g;
  for (const match of text.matchAll(pattern)) found.push(match[0]);
  return found;
}

/** A word's value: quotes removed, `$NAME`, `${NAME}`, `${NAME:-default}` and `${NAME:+other}` replaced outside single quotes. */
export function expandWord(word: string, variables: Readonly<Record<string, string>>): string {
  const pattern = /'([^']*)'|\\(.)|"|\$(\w+)|\$\{(\w+)(?::([-+])([^}]*))?\}/g;
  return word.replace(pattern, (whole, literal?: string, escaped?: string, plain?: string, braced?: string, operator?: string, other?: string) => {
    if (literal !== undefined) return literal;
    if (escaped !== undefined) return escaped;
    if (whole === '"') return '';
    const value = variables[(plain ?? braced)!] ?? '';
    if (operator === '-') return value || other || '';
    if (operator === '+') return value ? (other ?? '') : '';
    return value;
  });
}

function jsonStrings(text: string): string[] | undefined {
  if (!text.startsWith('[')) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : undefined;
  } catch {
    // error-logging: not JSON is the shell form, as Docker reads it.
    return undefined;
  }
}

const commandForm = (text: string): CommandForm => {
  const argv = jsonStrings(text);
  return argv ? { form: 'exec', argv } : { form: 'shell', text };
};

/** `A=1 B="two words"`, or the old `NAME the rest of the line`. */
function pairsOf(text: string): Array<[string, string]> | undefined {
  const parts = words(text);
  if (parts.length > 0 && parts.every((part) => /^[^=]+=/.test(part))) return parts.map((part) => [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)]);
  const old = /^(\S+)\s+(.+)$/.exec(text);
  return old && !old[1]!.includes('=') ? [[old[1]!, old[2]!]] : undefined;
}

interface Flags {
  flags: Record<string, string>;
  rest: string;
}

function takeFlags(text: string): Flags {
  const flags: Record<string, string> = {};
  let rest = text;
  for (let match = /^--([\w-]+)(?:=(\S*))?\s*/.exec(rest); match; match = /^--([\w-]+)(?:=(\S*))?\s*/.exec(rest)) {
    flags[match[1]!] = match[2] ?? '';
    rest = rest.slice(match[0].length);
  }
  return { flags, rest };
}

const COPY_FLAGS: ReadonlySet<string> = new Set(['from', 'chown', 'chmod']);
const REMOTE_SOURCE = /^(?:https?:|git@|git:)/i;

type Reader = (rest: string, flags: Record<string, string>, line: number) => DockerfileInstruction | string;

const refuseFlags = (flags: Record<string, string>, allowed: ReadonlySet<string> = new Set()) => {
  const unknown = Object.keys(flags).find((flag) => !allowed.has(flag));
  return unknown === undefined ? undefined : `--${unknown} is not supported.`;
};

const command = (kind: 'RUN' | 'CMD' | 'ENTRYPOINT'): Reader => (rest, flags, line) => {
  const problem = refuseFlags(flags);
  if (problem) return problem;
  if (/<<-?\s*["']?[A-Za-z_]/.test(rest) && kind === 'RUN') return 'Here-documents are not supported.';
  return rest ? { kind, line, command: commandForm(rest) } : `${kind} needs a command.`;
};

const copy = (kind: 'COPY' | 'ADD'): Reader => (rest, flags, line) => {
  const problem = refuseFlags(flags, COPY_FLAGS);
  if (problem) return problem;
  const paths = jsonStrings(rest) ?? words(rest);
  if (paths.length < 2) return `${kind} needs a source and a destination.`;
  const sources = paths.slice(0, -1);
  if (sources.some((source) => source.startsWith('<<'))) return 'Here-documents are not supported.';
  if (sources.some((source) => REMOTE_SOURCE.test(source))) return `${kind} from a URL is not supported; download the file with RUN.`;
  const { from, chown, chmod } = flags;
  return { kind, line, sources, destination: paths.at(-1)!, ...(from ? { from } : {}), ...(chown ? { chown } : {}), ...(chmod ? { chmod } : {}) };
};

const pairs = (kind: 'ENV' | 'LABEL'): Reader => (rest, _flags, line) => {
  const found = pairsOf(rest);
  return found ? { kind, line, pairs: found } : `${kind} needs name=value.`;
};

const single = (kind: 'WORKDIR' | 'USER' | 'STOPSIGNAL'): Reader => (rest, _flags, line) => (rest ? { kind, line, value: rest } : `${kind} needs a value.`);

const list = (kind: 'EXPOSE' | 'VOLUME'): Reader => (rest, _flags, line) => {
  const values = jsonStrings(rest) ?? words(rest);
  return values.length > 0 ? { kind, line, values } : `${kind} needs a value.`;
};

const READERS: Readonly<Record<string, Reader>> = {
  RUN: command('RUN'),
  CMD: command('CMD'),
  ENTRYPOINT: command('ENTRYPOINT'),
  COPY: copy('COPY'),
  ADD: copy('ADD'),
  ENV: pairs('ENV'),
  LABEL: pairs('LABEL'),
  WORKDIR: single('WORKDIR'),
  USER: single('USER'),
  STOPSIGNAL: single('STOPSIGNAL'),
  EXPOSE: list('EXPOSE'),
  VOLUME: list('VOLUME'),
  ARG: (rest, _flags, line) => {
    const match = /^(\w+)(?:=(.*))?$/.exec(rest);
    return match ? { kind: 'ARG', line, name: match[1]!, ...(match[2] !== undefined ? { value: match[2] } : {}) } : 'ARG needs one name, with or without =value.';
  },
  SHELL: (rest, _flags, line) => {
    const argv = jsonStrings(rest);
    return argv && argv.length > 0 ? { kind: 'SHELL', line, argv } : 'SHELL needs a JSON list.';
  },
};

function readFrom(rest: string, line: number): DockerfileStage | string {
  const { flags, rest: named } = takeFlags(rest);
  const problem = refuseFlags(flags, new Set(['platform']));
  if (problem) return problem;
  const match = /^(\S+)(?:\s+as\s+(\S+))?$/i.exec(named);
  return match ? { line, from: match[1]!, ...(match[2] ? { name: match[2].toLowerCase() } : {}), instructions: [] } : 'FROM needs an image, with or without "AS name".';
}

export function parseDockerfile(text: string): Dockerfile {
  const file: Dockerfile = { globalArgs: [], stages: [], issues: [] };
  const error = (line: number, message: string) => file.issues.push({ line, severity: 'error', message });
  for (const { line, text: whole } of logicalLines(text)) {
    const [, keyword = '', rest = ''] = /^(\S+)\s*([\s\S]*)$/.exec(whole) ?? [];
    const name = keyword.toUpperCase();
    if (name === 'FROM') {
      const stage = readFrom(rest, line);
      if (typeof stage === 'string') error(line, stage);
      else file.stages.push(stage);
      continue;
    }
    if (name === 'HEALTHCHECK') {
      file.issues.push({ line, severity: 'warning', message: 'HEALTHCHECK is ignored; use the service\'s "readiness".' });
      continue;
    }
    const reader = Object.hasOwn(READERS, name) ? READERS[name] : undefined;
    if (!reader) {
      error(line, `${name} is not supported.`);
      continue;
    }
    const { flags, rest: body } = takeFlags(rest);
    const instruction = reader(body, flags, line);
    if (typeof instruction === 'string') error(line, instruction);
    else if (file.stages.length > 0) file.stages.at(-1)!.instructions.push(instruction);
    else if (instruction.kind === 'ARG') file.globalArgs.push({ name: instruction.name, ...(instruction.value !== undefined ? { value: instruction.value } : {}) });
    else error(line, `${name} comes before the first FROM.`);
  }
  if (file.stages.length === 0 && file.issues.every((issue) => issue.severity !== 'error')) error(1, 'It has no FROM.');
  return file;
}
