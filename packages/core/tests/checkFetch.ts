import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { libBaseUrlFor, TypeStore } from '../src/check/typeStore.js';
import type { FetchLike } from '../src/check/acquire.js';
import { typecheckProject, type TypecheckOptions, type TypecheckResult } from '../src/check/typecheck.js';

/**
 * A `fetch` for check tests whose project imports nothing from the network: lib
 * files come from the installed `typescript` package (what jsDelivr serves for
 * that version) and every other URL is a 404, so a package is simply untyped.
 */
// `typescript` is the `@typescript/typescript6` shim, which re-exports `@typescript/old`: the lib.*.d.ts files sit beside that one.
const shimRequire = createRequire(createRequire(import.meta.url).resolve('typescript'));
export const LIB_DIR = dirname(shimRequire.resolve('@typescript/old'));
const LIB_BASE = libBaseUrlFor(ts.version);

export const libFetch: FetchLike = async (url) => {
  const response = (ok: boolean, body: string) => ({ ok, url, headers: { get: () => null }, text: async () => body });
  if (!url.startsWith(`${LIB_BASE}/`)) return response(false, 'not found');
  try {
    return response(true, readFileSync(join(LIB_DIR, url.slice(LIB_BASE.length + 1)), 'utf8'));
  } catch {
    return response(false, '');
  }
};

// One store per test file, like a long-lived worker: lib files are parsed once.
const store = new TypeStore();

export const checkWith = (files: Record<string, string>, options: Partial<TypecheckOptions> = {}): Promise<TypecheckResult> =>
  typecheckProject(ts, files, { fetch: libFetch, store, ...options });
