/**
 * `sort` and `uniq`. `sort` takes -r -n -u -f -b -t SEP and -k F[.C][bfnr][,F[.C][bfnr]]; a key
 * with modifiers of its own ignores the global ones, as in GNU sort, and the global -r
 * orders the last-resort whole-line comparison. `uniq` takes -c -d -u -i -f N, and writes to
 * its second operand when given.
 */
import { parseFlags, resolvePath, type Command } from './context.js';
import { inputs, lines } from './textCommands.js';

interface KeyPart {
  field: number;
  /** 1-based character within the field; 0 = the field's end (end part) or its start (start part). */
  char: number;
}

interface SortKey {
  from: KeyPart;
  to: KeyPart | undefined;
  /** Modifiers written on the key; none means the global ones apply. */
  mods: string;
}

const KEY = /^(\d+)(?:\.(\d+))?([bdfgiMnrh]*)(?:,(\d+)(?:\.(\d+))?([bdfgiMnrh]*))?$/;

/** `-k F[.C][mods][,F[.C][mods]]`. */
function parseKey(spec: string): SortKey | undefined {
  const m = KEY.exec(spec);
  if (!m || Number(m[1]) < 1) return undefined;
  return {
    from: { field: Number(m[1]), char: m[2] ? Number(m[2]) : 0 },
    to: m[4] ? { field: Number(m[4]), char: m[5] ? Number(m[5]) : 0 } : undefined,
    mods: (m[3] ?? '') + (m[6] ?? ''),
  };
}

/** `sort -n` reads blanks, an optional `-`, digits and one `.`: no exponent, no `+`, no hex. */
const NUMBER = /^\s*-?(?:\d+\.?\d*|\.\d+)/;
const leadingNumber = (text: string) => {
  const m = NUMBER.exec(text);
  return m ? parseFloat(m[0]) : 0;
};

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const sort: Command = async (ctx) => {
  const { flags, values, operands } = parseFlags(ctx.args, ['k', 't']);
  const key = values.k === undefined ? undefined : parseKey(values.k);
  if (values.k !== undefined && !key) {
    ctx.io.stderr(`sort: invalid key '${values.k}'\n`);
    return 2;
  }
  const separator = values.t;
  const files = await inputs(ctx, operands, 'sort');
  if (typeof files === 'number') return files;

  // The ordering options in force for the key: its own when it has any, else the global ones.
  const effective = key?.mods ? key.mods : [...flags].filter((f) => 'bfnr'.includes(f)).join('');
  const numeric = effective.includes('n');
  const fold = effective.includes('f');
  const reverse = effective.includes('r');
  const skipBlanks = effective.includes('b');

  const fieldsOf = (line: string) => (separator ? line.split(separator) : line.match(/\s*\S+/g) ?? []);
  const keyText = (line: string) => {
    if (!key) return skipBlanks ? line.trimStart() : line;
    const fields = fieldsOf(line);
    const startField = fields[key.from.field - 1] ?? '';
    const start = skipBlanks ? startField.trimStart() : startField;
    const sliceStart = key.from.char > 0 ? start.slice(key.from.char - 1) : start;
    if (!key.to) return [sliceStart, ...fields.slice(key.from.field)].join(separator ?? '');
    const sameField = key.to.field === key.from.field;
    const last = fields[key.to.field - 1] ?? '';
    const lastCut = key.to.char > 0 ? last.slice(0, key.to.char) : last;
    if (sameField) return key.to.char > 0 ? (skipBlanks ? last.trimStart() : last).slice(key.from.char > 0 ? key.from.char - 1 : 0, key.to.char) : sliceStart;
    return [sliceStart, ...fields.slice(key.from.field, key.to.field - 1), lastCut].join(separator ?? '');
  };
  const comparable = (line: string) => {
    const text = keyText(line);
    return fold ? text.toLowerCase() : text;
  };
  const compareKeys = (a: string, b: string) => {
    const ka = comparable(a);
    const kb = comparable(b);
    const order = numeric ? leadingNumber(ka) - leadingNumber(kb) : compareText(ka, kb);
    return reverse ? -order : order;
  };
  const sorted = files
    .flatMap((f) => lines(f.text))
    .sort((a, b) => compareKeys(a, b) || compareText(a, b) * (flags.has('r') ? -1 : 1));
  const out = flags.has('u') ? sorted.filter((line, i) => i === 0 || compareKeys(sorted[i - 1]!, line) !== 0) : sorted;
  if (out.length) ctx.io.stdout(out.join('\n') + '\n');
  return 0;
};

export const uniq: Command = async (ctx) => {
  const { flags, values, operands } = parseFlags(ctx.args, ['f']);
  const skip = values.f === undefined ? 0 : Number(values.f);
  if (!Number.isInteger(skip) || skip < 0) {
    ctx.io.stderr(`uniq: ${values.f}: invalid number of fields to skip\n`);
    return 1;
  }
  const [input, output] = operands;
  const files = await inputs(ctx, input === undefined ? [] : [input], 'uniq');
  if (typeof files === 'number') return files;
  const keyOf = (line: string) => {
    let rest = line;
    for (let i = 0; i < skip; i++) rest = rest.replace(/^\s*\S+/, '');
    return flags.has('i') ? rest.toLowerCase() : rest;
  };
  const groups: Array<{ line: string; key: string; count: number }> = [];
  for (const line of lines(files[0]!.text)) {
    const key = keyOf(line);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.count++;
    else groups.push({ line, key, count: 1 });
  }
  let text = '';
  for (const { line, count } of groups) {
    if (flags.has('d') && count < 2) continue;
    if (flags.has('u') && count > 1) continue;
    text += `${flags.has('c') ? String(count).padStart(7) + ' ' : ''}${line}\n`;
  }
  if (output === undefined) ctx.io.stdout(text);
  else ctx.fs.writeFile(resolvePath(ctx, output), text);
  return 0;
};
