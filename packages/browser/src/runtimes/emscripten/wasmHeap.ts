/** An Emscripten module as far as its memory goes. Emscripten replaces `HEAPU8` when the memory grows, so it is read each time. */
export interface EmscriptenHeap {
  readonly HEAPU8?: Uint8Array;
}

/** The module's WebAssembly memory in bytes; undefined before it loads, or when it does not show its heap. */
export const wasmHeapBytes = (module: EmscriptenHeap | undefined): number | undefined => module?.HEAPU8?.byteLength;
