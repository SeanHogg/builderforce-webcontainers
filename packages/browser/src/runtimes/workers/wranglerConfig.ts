/**
 * What the `workers` runtime reads from a `wrangler.toml`: the Worker's `name`, the entry module and
 * the bindings it can stand in for locally, service bindings (`[[services]]`) among them. Bindings it
 * cannot provide (queues, D1, Containers) are not read; the Worker sees them as unset.
 */
import { parse } from 'smol-toml';
import { resolveFrom, type VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import type { ServiceBindingTarget } from './serviceBindings.js';

export interface DurableObjectBinding {
  name: string;
  className: string;
}

/** A `[[services]]` entry: `env.<binding>` reaches the Worker named `service` (its named `entrypoint`, when given). */
export interface ServiceBindingConfig {
  binding: string;
  service: string;
  entrypoint?: string;
}

/** Bindings by kind: the keys are the `BINDING_FACTORIES` of the shim's `bfwc:bindings` module. */
export interface WorkerBindings {
  vars: Record<string, unknown>;
  kv: string[];
  r2: string[];
  durable_objects: DurableObjectBinding[];
  /** Service bindings, resolved to the sibling services they reach (`resolveServiceBindings`); absent when the Worker has none. */
  services?: ServiceBindingTarget[];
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

/** `<root>/<file>` parsed; throws a message naming the file when it is missing or unreadable. */
function readToml(fs: VirtualFileSystem, root: string, file: string): { path: string; toml: Table } {
  const path = resolveFrom(root, file);
  const source = fs.readText(path);
  if (source === undefined) throw new Error(`The workers runtime needs ${path}; it does not exist.`);
  try {
    return { path, toml: parse(source) };
  } catch (error) {
    throw new Error(`${path} is not valid TOML: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** How a Worker is linked to others: its own `name` (what a service binding names it by) and its `[[services]]` bindings. */
export interface WorkerLinks {
  name?: string;
  services: ServiceBindingConfig[];
}

/** Read the `name` and `[[services]]` of `<root>/<file>`; an entry without a `binding` or a `service` is not a binding. */
export function readWorkerLinks(fs: VirtualFileSystem, root: string, file = 'wrangler.toml'): WorkerLinks {
  const { toml } = readToml(fs, root, file);
  const name = text(toml.name);
  return {
    ...(name ? { name } : {}),
    services: tables(toml.services).flatMap((entry) => {
      const binding = text(entry.binding);
      const service = text(entry.service);
      const entrypoint = text(entry.entrypoint);
      return binding && service ? [{ binding, service, ...(entrypoint ? { entrypoint } : {}) }] : [];
    }),
  };
}

/** Read `<root>/<file>`; throws a message naming the file when it is missing, unreadable or has no `main`. */
export function readWorkerConfig(fs: VirtualFileSystem, root: string, file = 'wrangler.toml'): WorkerConfig {
  const { path, toml } = readToml(fs, root, file);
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
