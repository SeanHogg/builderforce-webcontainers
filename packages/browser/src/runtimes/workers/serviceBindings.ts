/**
 * Service bindings (`[[services]]` in a wrangler config): `env.<binding>` of one Worker is a Fetcher whose `fetch()` reaches
 * another Worker of the same application. Here each binding is resolved, before the Worker starts, to the manifest service that
 * runs the Worker it names (by that Worker's wrangler `name`), and to that service's port. The Worker's process then fetches the
 * service on `localhost:<port>`, the runtime's own in-process request path, never a public URL (`createFetcher` in
 * shims/bindingsSource.ts). A binding no service answers fails the start with a message naming it: never a silent undefined.
 */
import type { ServiceSpec } from '@seanhogg/builderforce-webcontainers-core/app';
import type { ServiceBindingConfig } from './wranglerConfig.js';

/** A resolved binding, as the bindings shim takes it. */
export interface ServiceBindingTarget {
  binding: string;
  /** The manifest service that runs the bound Worker. */
  serviceId: string;
  /** Where that service listens. */
  port: number;
}

/** A sibling service, with the Worker `name` its wrangler config gives (undefined for a non-Worker or an unnamed Worker). */
export interface BindableService {
  spec: ServiceSpec;
  workerName?: string;
}

/**
 * Each binding of `service` resolved to the sibling that runs the Worker it names. Throws, naming the binding and the Worker,
 * when no sibling runs it, when that sibling has no port, when `service` does not depend on it (it must be running, and the
 * runtime only lets a service reach the services it depends on), or when the binding names an entrypoint (not supported yet).
 */
export function resolveServiceBindings(service: ServiceSpec, bindings: readonly ServiceBindingConfig[], siblings: readonly BindableService[]): ServiceBindingTarget[] {
  const workers = new Map<string, BindableService>();
  for (const sibling of siblings) {
    const name = sibling.workerName;
    if (sibling.spec.id !== service.id && name !== undefined && !workers.has(name)) workers.set(name, sibling);
  }
  const dependencies = new Set(service.dependsOn);
  return bindings.map(({ binding, service: workerName, entrypoint }) => {
    const named = `Service "${service.id}": its service binding ${binding} names the Worker "${workerName}"`;
    if (entrypoint) throw new Error(`${named} with the entrypoint "${entrypoint}"; the in-browser workers runtime binds a Worker's default export only, not a named entrypoint.`);
    const target = workers.get(workerName);
    if (!target) throw new Error(`${named}, which no workers service of this application runs. Add the service whose wrangler config has name = "${workerName}" to the manifest.`);
    if (target.spec.port === undefined) throw new Error(`${named}, which service "${target.spec.id}" runs without a port; give it one.`);
    if (!dependencies.has(target.spec.id)) throw new Error(`${named}, which service "${target.spec.id}" runs. Add "${target.spec.id}" to the dependsOn of "${service.id}", so it is running and reachable first.`);
    return { binding, serviceId: target.spec.id, port: target.spec.port };
  });
}
