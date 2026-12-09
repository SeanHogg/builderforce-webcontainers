import { rewriteDynamicImports } from './esm.js';

/**
 * A process's global object, as its code sees it (`global`, `globalThis`).
 *
 * - In a dedicated worker the real global object is the process's own: Node's
 *   names are installed on it.
 * - Where several processes share one realm (tests, the in-process kernel), each
 *   gets a view: its own names first, everything else read from the real global
 *   WITH the real one as receiver, because host getters (`crypto`, `navigator`)
 *   check what `this` is. Code the process compiles with `new Function` sees the
 *   same view (esbuild-wasm's launcher compiles Go's loader that way and the two
 *   hand `globalThis.Go` and `globalThis.crypto` to each other).
 *
 * Either way, assigning a global works as in Node. A browser's `crypto` (and a
 * host Node's) is a getter with no setter, so `globalThis.crypto = …` (Go's
 * WebAssembly loader, which esbuild-wasm runs) would throw in strict code; Node's
 * own globals let it replace the value.
 *
 * Adds `global`, `globalThis` and `Function` to `globals`, so module code finds
 * them in its outer scope. For a view it returns the `with` scope module code is
 * compiled in, so a bare name another module put on `globalThis` (Go's loader
 * sets `globalThis.fs`, then calls `fs.writeSync`) resolves as it would on a
 * real global.
 *
 * `Function`: code compiled with it may call `import()` (Vite 4 loads its bundled
 * config with `new Function('file', 'return import(file)')`; lilconfig loads an
 * ESM `postcss.config` the same way). Left alone that is the HOST's native
 * `import()`, which in a browser Worker asks the browser for `file:///home/…`
 * ("Not allowed to load local resource"). With `dynamicImport` (the process's
 * module system) it loads from the virtual file system instead, as an ES
 * module's own `import()` does. In a dedicated worker this `Function` is module
 * code's outer-scope name only: the real global keeps the native constructor,
 * which the runtime's own compiles use.
 */
export function installGlobalObject(globals: Record<string, unknown>, installOnRealGlobal: boolean, dynamicImport?: DynamicImport): object | undefined {
  makeAssignable(globalThis, ['crypto', 'performance', 'navigator']);
  if (installOnRealGlobal) {
    Object.assign(globalThis, globals, { global: globalThis });
    globals.global = globals.globalThis = globalThis;
    if (dynamicImport) globals.Function = createProcessFunction(dynamicImport);
    return undefined;
  }
  // Own data properties, defined rather than assigned: an assignment would run a setter inherited from the
  // real global (Node's `process`) and replace the host's value instead of shadowing it.
  const own = Object.create(globalThis) as Record<PropertyKey, unknown>;
  defineOwn(own, globals);
  const view: Record<PropertyKey, unknown> = new Proxy(own, {
    get: (target, key) => (Object.hasOwn(target, key) ? target[key as string] : Reflect.get(globalThis, key)),
    // An assignment lands on this process's view: never on the shared real global, and
    // never refused by a getter-only accessor inherited from it.
    set: (target, key, value) => Reflect.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true }),
    // Redefining an inherited global without a value (`defineProperty(globalThis, 'crypto',
    // { writable: true })`) keeps the value it had, as it would on the real global.
    defineProperty: (target, key, descriptor) =>
      Reflect.defineProperty(target, key, Object.hasOwn(target, key) || 'value' in descriptor || descriptor.get || descriptor.set ? descriptor : { value: Reflect.get(globalThis, key), ...descriptor }),
  });
  // For `with`: claims only the view's own names, so everything else falls through to the real global.
  const scope = new Proxy(view, {
    has: (_target, key) => typeof key === 'string' && Object.hasOwn(own, key),
    get: (target, key) => (key === Symbol.unscopables ? undefined : Reflect.get(target, key)),
  });
  const scopedFunction = createProcessFunction(dynamicImport, scope);
  defineOwn(own, { global: view, globalThis: view, Function: scopedFunction });
  globals.global = globals.globalThis = view;
  globals.Function = scopedFunction;
  return scope;
}

/** Give `target` an own, writable data property per entry, never invoking an inherited setter. */
function defineOwn(target: object, values: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(values)) Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
}

/** Load `specifier` as `import()` does, through the process's module system. */
export type DynamicImport = (specifier: string) => Promise<unknown>;

/** The native constructor, captured before any process code runs. */
const NativeFunction = Function;

/**
 * The process's `Function`. With `scope` (a view), compiled code resolves free names through it (the view's own
 * names, then the real global), as code compiled in a process's own realm would. With `dynamicImport`, an `import()`
 * in the compiled body loads through it (see {@link installGlobalObject}). Without a scope, a body with no `import()`
 * is compiled by the native constructor itself, unchanged.
 */
export function createProcessFunction(dynamicImport: DynamicImport | undefined, scope?: object): FunctionConstructor {
  const compile = (args: unknown[]) => {
    const written = args.length ? String(args[args.length - 1]) : '';
    const body = dynamicImport ? rewriteDynamicImports(written) : written;
    if (!scope && body === written) return Reflect.construct(NativeFunction, args) as Function;
    const params = args.slice(0, -1).map(String).join(', ');
    const inner = `return function anonymous(${params}\n) {\n${body}\n};`;
    // Sloppy outer function: `with` routes free names through the view; the body may still be strict.
    return scope
      ? new NativeFunction('__bfwc_scope', '__bfwc_dynamic', `with (__bfwc_scope) { ${inner} }`)(scope, dynamicImport)
      : new NativeFunction('__bfwc_dynamic', inner)(dynamicImport);
  };
  return new Proxy(NativeFunction, { apply: (_target, _this, args) => compile(args), construct: (_target, args) => compile(args) });
}

/** Give each getter-only global (own or inherited) a writable own value, as Node's are. */
function makeAssignable(target: object, names: readonly string[]): void {
  for (const name of names) {
    let holder: object | null = target;
    let descriptor: PropertyDescriptor | undefined;
    while (holder && !(descriptor = Object.getOwnPropertyDescriptor(holder, name))) holder = Object.getPrototypeOf(holder);
    if (!descriptor || descriptor.set || 'value' in descriptor) continue;
    try {
      Object.defineProperty(target, name, { value: Reflect.get(target, name), writable: true, enumerable: true, configurable: true });
    } catch {
      // a non-configurable own accessor: leave it as the host made it
    }
  }
}
