/**
 * A .NET runtime that records what it was asked to load, for tests of which framework bundle a command boots:
 * an in-memory Emscripten-shaped file system (writes go through open/write/close, as Emscripten's do, so the
 * project mirror hears them) and a host program whose Build writes the plan's output and whose Run exits 0.
 */
import type { DotnetLoadOptions, LoadedDotnet } from '../src/runtimes/dotnet/index.js';
import type { WrappableEmscriptenFs } from '../src/runtimes/emscripten/wrappedFsWrites.js';

function memoryFs(): WrappableEmscriptenFs {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(['/']);
  const fs = {
    mkdirTree(path: string) {
      let at = '';
      for (const part of path.split('/').filter(Boolean)) dirs.add((at += `/${part}`));
    },
    mkdir: (path: string) => void dirs.add(path),
    open: (path: string) => ({ path }),
    write(stream: { path?: string }, data: Uint8Array) {
      files.set(stream.path!, data);
      return data.length;
    },
    close() {},
    writeFile(path: string, data: string | Uint8Array) {
      fs.write(fs.open(path), typeof data === 'string' ? new TextEncoder().encode(data) : data);
    },
    readFile: (path: string) => files.get(path)!,
    readdir: (path: string) => [...files.keys(), ...dirs].filter((entry) => entry !== path && entry.startsWith(`${path}/`) && !entry.slice(path.length + 1).includes('/')).map((entry) => entry.slice(path.length + 1)),
    stat: (path: string) => ({ mode: dirs.has(path) ? 1 : 0 }),
    isDir: (mode: number) => mode === 1,
    unlink: (path: string) => void files.delete(path),
    rmdir: (path: string) => void dirs.delete(path),
    rename() {},
    symlink() {},
    analyzePath: (path: string) => ({ exists: files.has(path) || dirs.has(path) }),
    cwd: () => '/project',
    truncate() {},
    ftruncate() {},
    getStream: () => undefined,
  };
  return fs as unknown as WrappableEmscriptenFs;
}

/** A loader that records every load's options and starts the fake runtime. */
export function recordingRuntime(loads: DotnetLoadOptions[]): (options: DotnetLoadOptions) => Promise<LoadedDotnet> {
  return async (options) => {
    loads.push(options);
    const FS = memoryFs();
    return {
      FS,
      manifest: { references: { netcore: { pack: '', files: [] }, aspnetcore: { pack: '', files: [] } }, packages: {} } as never,
      mountReferences: async () => new Map(),
      exports: {
        Init() {},
        Flush() {},
        async Build(planJson) {
          FS.writeFile((JSON.parse(planJson) as { outputPath: string }).outputPath, 'built');
          return 0;
        },
        async Run() {
          return 0;
        },
        Request() {},
        CancelRequest() {},
        Stop() {},
        TcpData() {},
        TcpClosed() {},
      },
    };
  };
}
