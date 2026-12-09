/**
 * Which framework bundle runs an already-built assembly (`dotnet app.dll`). The signals, strongest first:
 *   1. the `<name>.runtimeconfig.json` next to the dll (the build writes it, also into a `-o` directory):
 *      `runtimeOptions.tfm`, else the major of `runtimeOptions.framework(s)[].version` (11.0.0 → net11.0);
 *   2. the nearest tfm-looking segment of the path (`bin/Debug/net11.0/app.dll`);
 *   3. nothing: net10.0, with one line on stderr saying so.
 * A tfm either signal names that the runtime does not support (net12.0, net4.0) throws, never falls back.
 */
import { DOTNET_BUNDLE, bundleFrameworkFor } from './dotnetBundle.js';

interface RuntimeConfig {
  runtimeOptions?: {
    tfm?: unknown;
    framework?: { version?: unknown };
    frameworks?: Array<{ version?: unknown }>;
  };
}

/** The slice of the virtual file system the probe reads. */
export interface AssemblyProbeFiles {
  readText(path: string): string | undefined;
}

/** Where a runtimeconfig for `assemblyPath` lives. */
export const runtimeConfigPathOf = (assemblyPath: string) => `${assemblyPath.replace(/\.dll$/i, '')}.runtimeconfig.json`;

/** The tfm a runtimeconfig names (`net11.0`), from `tfm` or the major of a framework's version; undefined when it names none. */
export function tfmOfRuntimeConfig(text: string): string | undefined {
  const options = (JSON.parse(text) as RuntimeConfig)?.runtimeOptions;
  if (typeof options?.tfm === 'string' && options.tfm) return options.tfm;
  for (const framework of [options?.framework, ...(options?.frameworks ?? [])]) {
    const major = typeof framework?.version === 'string' ? /^(\d+)\./.exec(framework.version)?.[1] : undefined;
    if (major) return `net${major}.0`;
  }
  return undefined;
}

/**
 * The framework bundle for the assembly at `assemblyPath` (an absolute VFS path). `files` lets the runtimeconfig be
 * read; `stderr` receives the notes (a runtimeconfig that is not JSON, the assumed default).
 */
export function frameworkOfAssembly(assemblyPath: string, files?: AssemblyProbeFiles, stderr?: (text: string) => void): string {
  const configPath = runtimeConfigPathOf(assemblyPath);
  const config = files?.readText(configPath);
  if (config !== undefined) {
    try {
      const tfm = tfmOfRuntimeConfig(config);
      if (tfm) return bundleFrameworkFor(tfm);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      stderr?.(`${configPath} is not valid JSON; choosing the runtime from the path instead.\n`);
    }
  }
  for (const segment of assemblyPath.split(/[\\/]/).reverse()) {
    if (/^net\d+\.\d+$/i.test(segment)) return bundleFrameworkFor(segment);
  }
  stderr?.(`No runtimeconfig.json or target framework folder found for ${assemblyPath}: running it on ${DOTNET_BUNDLE.targetFramework}.\n`);
  return DOTNET_BUNDLE.targetFramework;
}
