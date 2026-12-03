/**
 * What the `workers` runtime reads from a `wrangler.toml`: the entry module and
 * the bindings it can stand in for locally. Bindings it cannot provide (queues,
 * D1, service bindings, Containers) are not read; the Worker sees them as unset.
 */
import { parse } from 'smol-toml';
import { resolveFrom, type VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';

export interface DurableObjectBinding {
  name: string;
  className: string;
}

/** Bindings by kind: the keys are the `BINDING_FACTORIES` of the shim's `bfwc:bindings` module. */
export interface WorkerBindings {
  vars: Record<string, unknown>;
  kv: string[];
  r2: string[];
  durable_objects: DurableObjectBinding[];
}

export interface WorkerConfig {
  /** Project path of the Worker's entry module. */
  main: string;
  /** Project path of the tsconfig whose `paths` the bundle honours, when the file names one. */
  tsconfig?: string;
  bindings: WorkerBindings;
  crons: string[];
}

type Table = Record<string, unknown>;

const isTable = (value: unknown): value is Table => typeof value === 'object' && value !== null && !Array.isArray(value);
const tables = (value: unknown): Table[] => (Array.isArray(value) ? value.filter(isTable) : []);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

/** Read `<root>/<file>`; throws a message naming the file when it is missing, unreadable or has no `main`. */
export function readWorkerConfig(fs: VirtualFileSystem, root: string, file = 'wrangler.toml'): WorkerConfig {
  const path = resolveFrom(root, file);
  const source = fs.readText(path);
  if (source === undefined) throw new Error(`The workers runtime needs ${path}; it does not exist.`);
  let toml: Table;
  try {
    toml = parse(source);
  } catch (error) {
    throw new Error(`${path} is not valid TOML: ${error instanceof Error ? error.message : String(error)}`);
  }
  const main = text(toml.main);
  if (!main) throw new Error(`${path} has no "main" entry module.`);
  const durable = isTable(toml.durable_objects) ? tables(toml.durable_objects.bindings) : [];
  const crons = isTable(toml.triggers) && Array.isArray(toml.triggers.crons) ? toml.triggers.crons.filter((cron): cron is string => typeof cron === 'string') : [];
  const tsconfig = text(toml.tsconfig);
  return {
    main: resolveFrom(root, main),
    ...(tsconfig ? { tsconfig: resolveFrom(root, tsconfig) } : {}),
    bindings: {
      vars: isTable(toml.vars) ? { ...toml.vars } : {},
      kv: tables(toml.kv_namespaces).flatMap((entry) => text(entry.binding) ?? []),
      r2: tables(toml.r2_buckets).flatMap((entry) => text(entry.binding) ?? []),
      durable_objects: durable.flatMap((entry) => (text(entry.name) && text(entry.class_name) ? [{ name: text(entry.name)!, className: text(entry.class_name)! }] : [])),
    },
    crons,
  };
}
