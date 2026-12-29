/**
 * The published JSON Schema (draft 2020-12) of a v1 manifest, for editors and
 * external tooling. It matches `types.ts`; `validateManifest` is still the
 * authority (references between entries, cron, tiers are beyond a schema).
 */
import { AGENT_BUDGET_SCHEMA, AGENT_ROLE_PATTERN, BUILTIN_CAPABILITIES, EVENT_NAME_PATTERN, TOOL_LIST_SCHEMA } from '../capabilities/agents.js';
import { CONTAINER_MEMORY_MB, CONTAINER_RUNTIME } from '../app/spec.js';
import { VOLUME_NAME, VOLUME_PATH } from './container.js';
import { APP_MANIFEST_SCHEMA_URL, ENVIRONMENT_TIERS, HTTP_METHODS, MANIFEST_TARGETS } from './types.js';

export { APP_MANIFEST_SCHEMA_URL };

const ID_PATTERN = '^[A-Za-z][A-Za-z0-9_-]*$';
const DURATION_PATTERN = '^\\d+(ms|s|m|h|d)$';
const ref = (name: string) => ({ $ref: `#/$defs/${name}` });
const keyedBy = (name: string) => ({ type: 'object', propertyNames: { pattern: ID_PATTERN }, additionalProperties: ref(name) });
const stringList = { type: 'array', items: { type: 'string' } };
const availability = { enum: ['session', 'always-on'] };
const ROLE_SCHEMA = { type: 'string', pattern: AGENT_ROLE_PATTERN.source };
const strictObject = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });

const resource = (type: string, properties: Record<string, unknown> = {}, required: string[] = []) => ({
  type: 'object',
  properties: { type: { const: type }, ...properties },
  required: ['type', ...required],
  additionalProperties: false,
});

const readiness = (kind: string, value: unknown) => ({
  type: 'object',
  properties: { [kind]: value, timeout: ref('duration') },
  required: [kind],
  additionalProperties: false,
});

export const APP_MANIFEST_SCHEMA_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: APP_MANIFEST_SCHEMA_URL,
  title: 'Builderforce app manifest v1 (builderforce.json)',
  type: 'object',
  properties: {
    $schema: { type: 'string' },
    version: { const: 1 },
    name: { type: 'string' },
    resources: keyedBy('resource'),
    services: keyedBy('service'),
    jobs: keyedBy('job'),
    ingress: ref('ingress'),
    environments: { type: 'object', additionalProperties: ref('environment') },
    paths: ref('paths'),
    // Open: a third-party capability brings its own config; every built-in one is described from the registry.
    capabilities: { type: 'object', properties: Object.fromEntries(BUILTIN_CAPABILITIES.ids().map((id) => [id, BUILTIN_CAPABILITIES.get(id)!.configSchema])) },
    agents: keyedBy('agent'),
    setup: { type: 'array', items: { type: 'string', minLength: 1 }, description: 'Command lines run once, in order, before the services start; the first non-zero exit stops the launch.' },
    startPage: { type: 'string', pattern: '^/[^/\\\\]+\\.html?$', description: 'An HTML file directly in the project, shown at "/" instead of index.html.' },
    egress: { type: 'array', items: { type: 'string', pattern: '^(https|wss)://' }, description: 'Origins previews may reach beyond their own and the package CDN. https/wss origins, no path; a wildcard needs two labels after "*.".' },
    cdnPins: { type: 'array', items: { type: 'string', pattern: '^.+@.+$' }, description: 'Package versions pinned on the CDN, "name@range".' },
  },
  required: ['version'],
  additionalProperties: false,
  $defs: {
    duration: { type: 'string', pattern: DURATION_PATTERN },
    budget: AGENT_BUDGET_SCHEMA,
    trigger: {
      oneOf: [
        strictObject({ manual: { const: true } }, ['manual']),
        strictObject({ cron: { type: 'string', minLength: 1 }, timezone: { type: 'string' } }, ['cron']),
        strictObject({ service: { type: 'string' }, event: { type: 'string', minLength: 1 } }, ['service', 'event']),
        strictObject({ event: { type: 'string', pattern: EVENT_NAME_PATTERN.source } }, ['event']),
      ],
    },
    agent: {
      type: 'object',
      properties: {
        role: ROLE_SCHEMA,
        workload: ROLE_SCHEMA,
        instructions: { type: 'string', description: 'Project-relative. No absolute path, no .. segment.' },
        skills: stringList,
        tools: TOOL_LIST_SCHEMA,
        memory: { type: 'string', pattern: ID_PATTERN },
        triggers: { type: 'array', items: ref('trigger') },
        budget: ref('budget'),
      },
      // A role or a workload; a `model` key is not a property, so it is refused.
      oneOf: [{ required: ['role'] }, { required: ['workload'] }],
      additionalProperties: false,
    },
    resource: {
      oneOf: [
        resource('postgres', { persistent: { type: 'boolean' }, extensions: stringList, name: { type: 'string' } }),
        resource('redis', { persistent: { type: 'boolean' }, maxMemoryMb: { type: 'number', exclusiveMinimum: 0 } }),
        resource('queue', { engine: { enum: ['redis', 'native'] }, on: { type: 'string' } }, ['engine']),
        resource('object-storage'),
        resource('mail'),
        resource('graph', { engine: { enum: ['neo4j', 'memgraph', 'age'] } }, ['engine']),
        resource('connection', { connection: { type: 'string', minLength: 1 } }, ['connection']),
        resource('ai', { models: stringList }),
        resource('external', { module: { type: 'string', minLength: 1 }, outputs: stringList }, ['module']),
      ],
    },
    readiness: {
      oneOf: [
        readiness('http', { type: 'string', pattern: '^/' }),
        readiness('port', { const: true }),
        readiness('query', { const: true }),
        readiness('exitZero', { const: true }),
        readiness('started', { const: true }),
      ],
    },
    service: {
      type: 'object',
      properties: {
        runtime: { type: 'string', minLength: 1 },
        root: { type: 'string' },
        command: { type: 'string', minLength: 1 },
        args: stringList,
        port: { type: 'integer', minimum: 1, maximum: 65535 },
        role: { enum: ['frontend', 'backend'] },
        uses: stringList,
        dependsOn: stringList,
        reads: stringList,
        container: ref('container'),
        preview: { type: 'boolean' },
        readiness: ref('readiness'),
        restart: { enum: ['never', 'on-failure', 'always'] },
        env: { type: 'object', additionalProperties: { type: 'string' } },
        availability,
        enabled: { type: 'boolean' },
        scale: {
          type: 'object',
          properties: { min: { type: 'integer', minimum: 0 }, max: { type: 'integer', minimum: 0 }, metric: { enum: ['concurrency', 'cpu', 'requests'] } },
          additionalProperties: false,
        },
      },
      required: ['runtime'],
      // A container's image has a command of its own.
      if: { properties: { runtime: { const: CONTAINER_RUNTIME } }, required: ['runtime'] },
      then: { required: ['container'] },
      else: { required: ['command'], not: { required: ['container'] } },
      additionalProperties: false,
    },
    container: {
      type: 'object',
      properties: {
        image: { type: 'string', minLength: 1 },
        build: {
          type: 'object',
          properties: { context: { type: 'string' }, dockerfile: { type: 'string' }, target: { type: 'string' }, args: { type: 'object', additionalProperties: { type: 'string' } } },
          additionalProperties: false,
        },
        containerPort: { type: 'integer', minimum: 1, maximum: 65535 },
        volumes: { type: 'object', propertyNames: { pattern: VOLUME_NAME.source }, additionalProperties: { type: 'string', pattern: VOLUME_PATH.source } },
        limits: {
          type: 'object',
          properties: {
            memoryMb: { type: 'integer', minimum: CONTAINER_MEMORY_MB.min, maximum: CONTAINER_MEMORY_MB.max, default: CONTAINER_MEMORY_MB.default },
            cpus: { type: 'number', exclusiveMinimum: 0, maximum: 1, default: 1 },
          },
          additionalProperties: false,
        },
      },
      oneOf: [{ required: ['image'] }, { required: ['build'] }],
      additionalProperties: false,
    },
    job: {
      type: 'object',
      properties: {
        schedule: { type: 'string', minLength: 1 },
        timezone: { type: 'string' },
        run: {
          type: 'object',
          properties: { service: { type: 'string' }, command: { type: 'string', minLength: 1 } },
          required: ['service', 'command'],
          additionalProperties: false,
        },
        invoke: {
          type: 'object',
          properties: { service: { type: 'string' }, method: { enum: [...HTTP_METHODS] }, path: { type: 'string', pattern: '^/' } },
          required: ['service', 'path'],
          additionalProperties: false,
        },
        concurrency: { enum: ['allow', 'forbid', 'replace'] },
        timeout: ref('duration'),
        missed: { enum: ['skip', 'run-once'] },
        availability,
      },
      required: ['schedule'],
      oneOf: [{ required: ['run'] }, { required: ['invoke'] }],
      additionalProperties: false,
    },
    ingress: {
      type: 'object',
      properties: {
        routes: {
          type: 'array',
          items: {
            type: 'object',
            properties: { path: { type: 'string', pattern: '^/' }, service: { type: 'string' } },
            required: ['path', 'service'],
            additionalProperties: false,
          },
        },
        proxies: {
          type: 'array',
          description: 'Same-origin proxies to a host-side service (the local launcher). Loopback targets only.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', pattern: '^/[^?#\\\\]+$', description: 'Starts with "/", not "/__bf" or "/__bfwc".' },
              target: { type: 'string', pattern: '^https?://', description: 'An http(s) URL without credentials, query or fragment.' },
            },
            required: ['path', 'target'],
            additionalProperties: false,
          },
        },
      },
      anyOf: [{ required: ['routes'] }, { required: ['proxies'] }],
      additionalProperties: false,
    },
    overrides: {
      type: 'object',
      properties: {
        services: { type: 'object', additionalProperties: { type: 'object' } },
        resources: { type: 'object', additionalProperties: { type: 'object' } },
        jobs: { type: 'object', additionalProperties: { type: 'object' } },
      },
      additionalProperties: false,
    },
    paths: {
      type: 'object',
      properties: {
        logs: { type: 'string', description: 'Project-relative. Default .builderforce/logs. No absolute path, no .. segment.' },
        diagnostics: { type: 'string', description: 'Project-relative. Default .builderforce/diagnostics. No absolute path, no .. segment.' },
        methodology: { type: 'string', description: 'Project-relative. Default .builderforce/methodology. No absolute path, no .. segment.' },
      },
      additionalProperties: false,
    },
    environment: {
      type: 'object',
      properties: {
        target: { enum: [...MANIFEST_TARGETS] },
        connection: { type: 'string' },
        tier: { enum: [...ENVIRONMENT_TIERS] },
        debug: { type: 'boolean' },
        overrides: ref('overrides'),
      },
      required: ['target', 'tier'],
      // debug only on non-production.
      if: { properties: { tier: { const: 'production' } } },
      then: { properties: { debug: { const: false } } },
      additionalProperties: false,
    },
  },
} as const;
