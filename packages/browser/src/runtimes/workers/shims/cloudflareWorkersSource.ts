/**
 * `cloudflare:workers`: the base classes a Worker extends, and `env`, which
 * reads the environment the server built (`globalThis.bfwcEnv`).
 */
export const CLOUDFLARE_WORKERS_SOURCE = String.raw`
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}

export class WorkerEntrypoint {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}

export class RpcTarget {}

export const env = new Proxy({}, { get: (_target, name) => (globalThis.bfwcEnv ? globalThis.bfwcEnv[name] : undefined) });

export function waitUntil(promise) {
  Promise.resolve(promise).catch((error) => console.error('waitUntil rejected: ' + (error && error.message)));
}
`;
