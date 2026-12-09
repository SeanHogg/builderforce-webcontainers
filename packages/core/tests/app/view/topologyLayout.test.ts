/** `topologyLayout`: the service graph as layers, consistent with `serviceGraph`. */
import { describe, expect, it } from 'vitest';
import { ApplicationSpecError, serviceGraph, type ApplicationSpec, type ServiceSpec } from '../../../src/app/index.js';
import { topologyLayout } from '../../../src/app/view/index.js';

const svc = (id: string, extra: Partial<ServiceSpec> = {}): ServiceSpec => ({ id, type: 'application', runtime: 'node', command: 'node', ...extra });
const app = (...services: ServiceSpec[]): ApplicationSpec => ({ projectId: 'p1', services });

describe('topologyLayout', () => {
  it('a chain is one service per layer, dependencies first', () => {
    const layout = topologyLayout(app(svc('c', { dependsOn: ['b'] }), svc('b', { dependsOn: ['a'] }), svc('a')));
    expect(layout.layers).toEqual([['a'], ['b'], ['c']]);
    expect(layout.nodes).toEqual([
      { id: 'a', role: 'backend', layer: 0, index: 0 },
      { id: 'b', role: 'backend', layer: 1, index: 0 },
      { id: 'c', role: 'backend', layer: 2, index: 0 },
    ]);
    expect(layout.edges).toEqual([
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
    ]);
  });

  it('a diamond puts the two middle services in one layer, in spec order, and the join after both', () => {
    const layout = topologyLayout(
      app(svc('d', { dependsOn: ['b', 'c'] }), svc('c', { dependsOn: ['a'] }), svc('b', { dependsOn: ['a'] }), svc('a')),
    );
    expect(layout.layers).toEqual([['a'], ['c', 'b'], ['d']]);
    expect(layout.nodes.find((node) => node.id === 'b')).toMatchObject({ layer: 1, index: 1 });
    expect(layout.edges).toContainEqual({ from: 'b', to: 'd' });
    expect(layout.edges).toContainEqual({ from: 'c', to: 'd' });
    expect(layout.edges).toHaveLength(4);
  });

  it('a service that depends on a deep one sits after the deepest dependency, not the nearest', () => {
    const layout = topologyLayout(app(svc('a'), svc('b', { dependsOn: ['a'] }), svc('c', { dependsOn: ['b', 'a'] })));
    expect(layout.layers).toEqual([['a'], ['b'], ['c']]);
  });

  it('an isolated service is in layer 0 beside the other roots', () => {
    const layout = topologyLayout(app(svc('solo'), svc('a'), svc('b', { dependsOn: ['a'] })));
    expect(layout.layers).toEqual([['solo', 'a'], ['b']]);
    expect(layout.nodes.find((node) => node.id === 'solo')).toMatchObject({ layer: 0, index: 0 });
    expect(layout.edges).toEqual([{ from: 'a', to: 'b' }]);
  });

  it('carries each service\'s role', () => {
    const layout = topologyLayout(app(svc('web', { role: 'frontend', port: 3000, dependsOn: ['api'] }), svc('api', { port: 8000 })));
    expect(layout.nodes.map((node) => [node.id, node.role])).toEqual([['api', 'backend'], ['web', 'frontend']]);
  });

  it('an empty application has no layers', () => {
    expect(topologyLayout(app())).toEqual({ layers: [], nodes: [], edges: [] });
  });

  it('lays out in serviceGraph start order', () => {
    const spec = app(svc('web', { dependsOn: ['api'] }), svc('api', { dependsOn: ['db'] }), svc('db'), svc('worker'));
    const layout = topologyLayout(spec);
    expect(layout.nodes.map((node) => node.id)).toEqual([...serviceGraph(spec).startOrder]);
  });

  it('a dependency cycle or an unknown dependency throws ApplicationSpecError, as serviceGraph does', () => {
    const cycle = app(svc('a', { dependsOn: ['b'] }), svc('b', { dependsOn: ['a'] }));
    expect(() => serviceGraph(cycle)).toThrow(ApplicationSpecError);
    expect(() => topologyLayout(cycle)).toThrow(ApplicationSpecError);
    expect(() => topologyLayout(app(svc('a', { dependsOn: ['ghost'] })))).toThrow(ApplicationSpecError);
  });
});
