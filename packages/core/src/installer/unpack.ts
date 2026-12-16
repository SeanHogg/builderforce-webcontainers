/**
 * Unpacking one registry package: gunzip + untar into its directory, text stored as strings and binaries as bytes,
 * gated on the code scanner before anything is written, package.json last (its presence marks the package as
 * installed). Moved out of install.ts unchanged; install.ts re-exports it.
 */
import { gunzipWithFallback, type Gunzip } from './gunzip.js';
import type { VirtualFileSystem } from '../vfs.js';
import { join } from '../paths.js';
import { untar } from './tar.js';
import { refuses, type CodeScanner, type ScanIncompletePolicy } from '../system/codeScanner.js';

/** A package the code scanner refused (or, under `onScanIncomplete: 'refuse'`, could not finish scanning). Nothing of it was written. */
export class InstallBlockedError extends Error {
  constructor(
    readonly packageName: string,
    readonly version: string,
    readonly ruleIds: readonly string[],
    readonly reason: 'malicious' | 'scan-incomplete' = 'malicious',
  ) {
    super(
      reason === 'malicious'
        ? `Installing ${packageName}@${version} was refused: the code scanner blocked it (${ruleIds.join(', ') || 'no rule id'}).`
        : `Installing ${packageName}@${version} was refused: the code scan could not finish.`,
    );
    this.name = 'InstallBlockedError';
  }
}

const fatalDecoder = new TextDecoder('utf-8', { fatal: true });
const BINARY_EXT = /\.(?:png|jpe?g|gif|webp|ico|bmp|wasm|node|gz|tgz|zip|br|woff2?|ttf|otf|eot|pdf|mp[34]|webm|ogg|wav|bin|dat)$/i;

/** Store text as strings (what the module loader reads), binaries as bytes. */
function decodeIfText(path: string, data: Uint8Array): string | Uint8Array {
  if (BINARY_EXT.test(path)) return data.slice();
  const head = data.subarray(0, 8000);
  if (head.includes(0)) return data.slice();
  try {
    return fatalDecoder.decode(data);
  } catch {
    return data.slice();
  }
}

/** What `unpackTarball` needs to gate a package on the code scanner. */
export interface UnpackContext {
  scanner?: CodeScanner;
  onScanIncomplete: ScanIncompletePolicy;
  /** Default: fflate. */
  gunzip?: Gunzip;
  signal?: AbortSignal;
  name: string;
  version: string;
  warn(message: string): void;
}

/** Ask the scanner about a package's text files; throw before anything is written when it must not install. */
async function gate(files: readonly { path: string; content: string | Uint8Array }[], ctx: UnpackContext): Promise<void> {
  const subjects = files.filter((file) => typeof file.content === 'string').map((file) => ({ ...file, packageName: ctx.name, packageVersion: ctx.version }));
  const verdicts = await ctx.scanner!.scan('install', subjects, ctx.signal);
  const blocked = verdicts.filter(refuses);
  if (blocked.length) throw new InstallBlockedError(ctx.name, ctx.version, [...new Set(blocked.flatMap((v) => v.ruleIds))]);
  // A verdict missing for a file is as incomplete as one that says so: never read as clean.
  if (verdicts.length < subjects.length || verdicts.some((v) => !v.complete)) {
    if (ctx.onScanIncomplete === 'refuse') throw new InstallBlockedError(ctx.name, ctx.version, [], 'scan-incomplete');
    ctx.warn(`the code scan of ${ctx.name}@${ctx.version} could not finish`);
  }
}

/** gunzip + untar into `dir`, stripping the archive's top folder (`package/`). With a scanner, nothing is written until it clears the package. */
export async function unpackTarball(fs: VirtualFileSystem, dir: string, tgz: Uint8Array, ctx?: UnpackContext): Promise<string[]> {
  const entries = untar(await gunzipWithFallback(ctx?.gunzip, tgz, ctx ? `${ctx.name}@${ctx.version}` : dir, ctx?.signal));
  ctx?.signal?.throwIfAborted(); // aborted while inflating: nothing is scanned or written
  const files: { path: string; content: string | Uint8Array }[] = [];
  let manifest: Uint8Array | undefined;
  for (const entry of entries) {
    if (entry.type !== 'file') continue;
    const relative = entry.path.split('/').slice(1).join('/');
    if (!relative || relative.split('/').includes('..')) continue;
    // package.json goes last: its presence is what marks the package as installed.
    if (relative === 'package.json') manifest = entry.data;
    else files.push({ path: relative, content: decodeIfText(relative, entry.data) });
  }
  if (!manifest) throw new Error(`The tarball for ${dir} has no package.json.`);
  const manifestFile = { path: 'package.json', content: decodeIfText('package.json', manifest) };
  if (ctx?.scanner) await gate([...files, manifestFile], ctx);
  for (const file of files) fs.writeFile(join(dir, file.path), file.content);
  fs.writeFile(join(dir, manifestFile.path), manifestFile.content);
  return [...files.map((file) => file.path), manifestFile.path]; // what the package ships (native-addon detection)
}
