/**
 * `topologyLayout(spec)`: the service graph as layers for a diagram. A service sits one layer after the deepest
 * service it depends on (a service with no dependencies is in layer 0), and keeps `serviceGraph`'s start order inside
 * its layer, so the same spec always draws the same picture. An invalid spec (an unknown dependency, a cycle) throws
 * `ApplicationSpecError`, exactly as `serviceGraph` does. Pure.
 */
import { serviceGraph } from '../serviceGraph.js';
import { roleOf, type ApplicationSpec, type ServiceRole } from '../spec.js';
import type { EnvironmentEdge } from './types.js';

export interface TopologyNode {
  id: string;
  role: ServiceRole;
  /** Index into `layers`. */
  layer: number;
  /** Position inside its layer. */
  index: number;
  /** The port the service declares, when it declares one. */
  port?: number;
}

export interface TopologyLayout {
  /** Service ids, layer by layer: everything a layer's services wait for is in an earlier layer. */
  layers: string[][];
  nodes: TopologyNode[];
  /** `from` is the dependency, `to` the service that waits for it. */
  edges: EnvironmentEdge[];
}

export function topologyLayout(spec: ApplicationSpec): TopologyLayout {
  const graph = serviceGraph(spec);
  const roles = new Map(spec.services.map((service) => [service.id, roleOf(service)]));
  const ports = new Map(spec.services.map((service) => [service.id, service.port]));
  const layerOf = new Map<string, number>();
  const layers: string[][] = [];
  const nodes: TopologyNode[] = [];
  const edges: EnvironmentEdge[] = [];
  // Start order: every dependency is placed before its dependents.
  for (const id of graph.startOrder) {
    const dependencies = graph.dependenciesOf(id);
    const layer = dependencies.length === 0 ? 0 : Math.max(...dependencies.map((dependency) => layerOf.get(dependency)!)) + 1;
    layerOf.set(id, layer);
    (layers[layer] ??= []).push(id);
    const port = ports.get(id);
    nodes.push({ id, role: roles.get(id)!, layer, index: layers[layer]!.length - 1, ...(port !== undefined ? { port } : {}) });
    for (const from of dependencies) edges.push({ from, to: id });
  }
  return { layers, nodes, edges };
}
