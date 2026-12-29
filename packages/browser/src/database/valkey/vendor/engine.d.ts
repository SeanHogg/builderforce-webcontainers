import type { ByteSocket } from '../engine.js';
import type { databaseStorage } from '../storage.js';
export class WasmHost {
  constructor(module: WebAssembly.Module, storage: ReturnType<typeof databaseStorage>, options: {
    args: string[]; log(line: string): void; fatal(reason: unknown): void;
  });
  serve(socket: ByteSocket): Promise<void>;
  drain(): Promise<unknown>;
  flushFiles(): void;
  stats(): { wasmMemoryBytes: number; vfs: { writes: number } };
}
