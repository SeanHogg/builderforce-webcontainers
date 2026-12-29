/** Checks a service's `container` block. */
import { CONTAINER_MEMORY_MB, CONTAINER_RUNTIME } from '../app/spec.js';
import { parseImageReference } from '../containers/imageReference.js';
import { checkType, isNonEmptyString, type Issues } from './checks.js';
import { manifestIssue } from './issues.js';
import { isRecord } from './overrides.js';

export const VOLUME_NAME = /^[a-z0-9][a-z0-9_.-]{0,62}$/;
/** An absolute path of plain segments: no space, no `..`, never the root itself. */
export const VOLUME_PATH = /^(?:\/(?!\.\.?(?:\/|$))[\w.@+-]+)+$/;

const PARENT_SEGMENT = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

function validateBuild(build: unknown, path: string, issues: Issues): void {
  if (!isRecord(build)) {
    issues.push(manifestIssue('invalid-value', path, { detail: 'Expected an object.' }));
    return;
  }
  for (const key of ['context', 'dockerfile'] as const) {
    const value = build[key];
    checkType(value, 'string', `${path}.${key}`, issues);
    if (typeof value === 'string' && PARENT_SEGMENT.test(value)) issues.push(manifestIssue('invalid-value', `${path}.${key}`, { value, detail: 'It has a ".." segment.' }));
  }
  checkType(build.target, 'string', `${path}.target`, issues);
  if (build.args !== undefined && !(isRecord(build.args) && Object.values(build.args).every((value) => typeof value === 'string'))) {
    issues.push(manifestIssue('invalid-value', `${path}.args`, { detail: 'Expected an object of string values.' }));
  }
}

function validateVolumes(volumes: unknown, path: string, issues: Issues): void {
  if (volumes === undefined) return;
  if (!isRecord(volumes)) {
    issues.push(manifestIssue('invalid-value', path, { detail: 'Expected an object of volume names and paths.' }));
    return;
  }
  for (const [name, target] of Object.entries(volumes)) {
    if (!VOLUME_NAME.test(name)) issues.push(manifestIssue('invalid-value', `${path}.${name}`, { value: name, detail: 'A volume name has lower-case letters, digits, "_", "." and "-".' }));
    if (typeof target !== 'string' || !VOLUME_PATH.test(target)) {
      issues.push(manifestIssue('invalid-value', `${path}.${name}`, { value: String(target), detail: 'A volume mounts at an absolute path in the container, such as "/data", with no space and no ".." segment.' }));
    }
  }
  if (new Set(Object.values(volumes)).size < Object.keys(volumes).length) issues.push(manifestIssue('invalid-value', path, { detail: 'Two volumes share a path.' }));
}

function validateLimits(limits: unknown, path: string, issues: Issues): void {
  if (limits === undefined) return;
  if (!isRecord(limits)) {
    issues.push(manifestIssue('invalid-value', path, { detail: 'Expected an object.' }));
    return;
  }
  const { memoryMb, cpus } = limits;
  const { min, max } = CONTAINER_MEMORY_MB;
  if (memoryMb !== undefined && !(Number.isInteger(memoryMb) && (memoryMb as number) >= min && (memoryMb as number) <= max)) {
    issues.push(manifestIssue('invalid-value', `${path}.memoryMb`, { value: String(memoryMb), detail: `Expected a whole number from ${min} to ${max}.` }));
  }
  if (cpus !== undefined && !(typeof cpus === 'number' && cpus > 0 && cpus <= 1)) {
    issues.push(manifestIssue('invalid-value', `${path}.cpus`, { value: String(cpus), detail: 'Expected a number above 0, up to 1: a container has one virtual CPU.' }));
  }
}

export function validateContainer(service: Record<string, unknown>, servicePath: string, issues: Issues): void {
  const { container } = service;
  const path = `${servicePath}.container`;
  if (service.runtime !== CONTAINER_RUNTIME) {
    if (container !== undefined) issues.push(manifestIssue('invalid-value', path, { detail: `Only a service with "runtime": "${CONTAINER_RUNTIME}" has one.` }));
    return;
  }
  if (!isRecord(container)) {
    issues.push(manifestIssue('missing-field', servicePath, { value: 'container' }));
    return;
  }
  const { image, build, containerPort } = container;
  if ((image === undefined) === (build === undefined)) issues.push(manifestIssue('invalid-value', path, { detail: 'Give it an image or a build, and not both.' }));
  if (image !== undefined) {
    const parsed = isNonEmptyString(image) ? parseImageReference(image) : { ok: false as const, reason: 'Expected an image name.' };
    if (!parsed.ok) issues.push(manifestIssue('invalid-value', `${path}.image`, { value: String(image), detail: parsed.reason }));
  }
  if (build !== undefined) validateBuild(build, `${path}.build`, issues);
  if (containerPort !== undefined && !(Number.isInteger(containerPort) && (containerPort as number) >= 1 && (containerPort as number) <= 65535)) {
    issues.push(manifestIssue('invalid-port', `${path}.containerPort`, { value: String(containerPort) }));
  }
  if (containerPort !== undefined && service.port === undefined) issues.push(manifestIssue('missing-field', servicePath, { value: 'port' }));
  validateVolumes(container.volumes, `${path}.volumes`, issues);
  validateLimits(container.limits, `${path}.limits`, issues);
}
