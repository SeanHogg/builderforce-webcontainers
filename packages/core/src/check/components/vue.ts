import { maskCode, matchBracket } from '../../angular/scanner.js';
import { lineColumn } from '../diagnostics.js';
import type { VueScriptParser, VirtualComponent } from './types.js';
import { VUE_MACROS } from './vueMacros.js';

/**
 * A `.vue` file's TypeScript script as a virtual module. Everything outside the
 * `<script>` / `<script setup>` blocks is blanked to spaces (newlines kept), so
 * a position in the virtual text IS the position in the component: no offset
 * table is needed below {@link bodyEnd}. What follows it is generated glue
 * (the compiler macros, the default export), whose diagnostics are dropped.
 */

/** TS "declared but never used": the template, which would use them, is not analysed. */
export const UNUSED_CODES: ReadonlySet<number> = new Set([6133, 6192, 6196, 6198, 6199, 6205]);

const blank = (text: string): string => text.replace(/[^\r\n]/g, ' ');

/** `source` with everything outside `ranges` blanked, offsets and lines unchanged. */
export function blankOutside(source: string, ranges: ReadonlyArray<{ start: number; end: number }>): string {
  let out = '';
  let cursor = 0;
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    out += blank(source.slice(cursor, range.start)) + source.slice(range.start, range.end);
    cursor = range.end;
  }
  return out + blank(source.slice(cursor));
}

/** The text of `defineProps<…>()`'s type argument in script code, or undefined (runtime declaration, none). */
export function definePropsType(script: string): string | undefined {
  const masked = maskCode(script);
  const match = /\bdefineProps\s*</.exec(masked);
  if (!match) return undefined;
  const open = match.index + match[0].length - 1;
  const close = matchBracket(masked, open);
  return close < 0 ? undefined : script.slice(open + 1, close).trim() || undefined;
}

/** Macro declarations the script does not import itself (an `import { defineProps } from 'vue'` would conflict). */
function macroDeclarations(maskedScript: string): string {
  return VUE_MACROS.filter(([name]) => !new RegExp(`\\bimport\\b[^;]*\\b${name}\\b`).test(maskedScript))
    .map(([, declaration]) => declaration)
    .join('\n');
}

function footer(script: string, hasDefault: boolean): string {
  const props = definePropsType(script);
  const exported = hasDefault
    ? ''
    : props
      ? `type __BfwcProps = ${props};\nexport default {} as unknown as { new (props: __BfwcProps): { $props: __BfwcProps } };`
      : 'export default {} as any;';
  return `\n${macroDeclarations(maskCode(script))}\n${exported}\n`;
}

export interface VueExtraction {
  component?: VirtualComponent;
  /** The parse's first error, or a script this extraction cannot type (JavaScript is left `any`). */
  problem?: { message: string; line: number; column: number };
}

export function extractVueComponent(parser: VueScriptParser, path: string, source: string): VueExtraction {
  const { descriptor, errors } = parser.parse(source, { filename: path, sourceMap: false });
  const first = errors[0];
  if (first) return { problem: { message: typeof first === 'string' ? first : first.message, line: 1, column: 1 } };
  const blocks = [descriptor.script, descriptor.scriptSetup].filter((block) => block !== null && block.loc);
  const lang = blocks[0]?.lang;
  // A plain-JavaScript script would be reported as TypeScript errors it never made: leave it `any`.
  if (!blocks.length || (lang !== 'ts')) return {};

  const ranges = blocks.map((block) => ({ start: block!.loc!.start.offset, end: block!.loc!.end.offset }));
  const body = blankOutside(source, ranges);
  const script = blocks.map((block) => block!.content).join('\n');
  const hasDefault = descriptor.script !== null && /\bexport\s+default\b/.test(maskCode(descriptor.script.content));
  return {
    component: {
      path,
      virtualPath: `${path}.ts`,
      text: body + footer(script, hasDefault),
      locate: (offset) => (offset < body.length ? lineColumn(body, offset) : undefined),
      ignoreCodes: UNUSED_CODES,
    },
  };
}
