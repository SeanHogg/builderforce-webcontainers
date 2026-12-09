/**
 * The services a single-service stop or start has to touch besides the one asked for, read off the service
 * graph. Both answers come back in graph order: a start's in `startOrder` (dependencies first), a stop's in
 * `stopOrder` (dependents first).
 */
import type { ServiceGraph } from '@seanhogg/builderforce-webcontainers-core/app';

/** `serviceId` and everything it depends on, directly or not, in start order. */
export function startClosure(graph: ServiceGraph, serviceId: string): string[] {
  const needed = new Set([serviceId]);
  // Dependents come before what they depend on in `stopOrder`, so one pass finds every transitive dependency.
  for (const id of graph.stopOrder) if (needed.has(id)) for (const dependency of graph.dependenciesOf(id)) needed.add(dependency);
  return graph.startOrder.filter((id) => needed.has(id));
}

/** `serviceId` and everything that depends on it, directly or not, in stop order (dependents first). */
export function stopClosure(graph: ServiceGraph, serviceId: string): string[] {
  const affected = new Set([serviceId]);
  // Dependencies come before their dependents in `startOrder`, so one pass finds every transitive dependent.
  for (const id of graph.startOrder) if (graph.dependenciesOf(id).some((dependency) => affected.has(dependency))) affected.add(id);
  return graph.stopOrder.filter((id) => affected.has(id));
}
