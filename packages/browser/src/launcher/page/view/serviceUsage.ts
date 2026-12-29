/**
 * A service's measured CPU and memory on its card. The figures change every few seconds, so they are rewritten in place
 * ({@link updateServiceUsage}) instead of redrawing the card, which keeps focus and text selection where they are.
 */
import { ACTIVE_STATES } from '@seanhogg/builderforce-webcontainers-core/app';
import type { ServiceView } from '@seanhogg/builderforce-webcontainers-core/app/view';
import { formatBytes } from '@seanhogg/builderforce-webcontainers-core';
import { formatLabel, type LauncherLabels } from '../../labels.js';
import { el } from './dom.js';

export type MeasuredService = Pick<ServiceView, 'id' | 'state' | 'resources' | 'limits'>;

const BYTES_PER_MB = 1024 * 1024;

/** Its CPU and memory as text; nothing for a service that is down or not measured. A figure that cannot be read says why. */
export function usageTexts({ state, resources, limits }: MeasuredService, labels: LauncherLabels): string[] {
  if (!resources || !ACTIVE_STATES.has(state)) return [];
  const { cpu, memory } = resources;
  const cpuText = !cpu.available
    ? formatLabel(labels.cpuUnavailable, { reason: cpu.reason })
    : cpu.percent === undefined
      ? labels.cpuMeasuring
      : formatLabel(cpu.estimated ? labels.cpuEstimated : labels.cpu, { percent: Math.round(cpu.percent) });
  const memoryText = !memory.available
    ? formatLabel(labels.memoryUnavailable, { reason: memory.reason })
    : limits
      ? formatLabel(labels.memoryOfLimit, { used: formatBytes(memory.heapUsedBytes), limit: formatBytes(limits.memoryMb * BYTES_PER_MB) })
      : formatLabel(labels.memory, { used: formatBytes(memory.heapUsedBytes) });
  return [cpuText, memoryText];
}

export function createServiceUsage(service: MeasuredService, labels: LauncherLabels): HTMLElement {
  const root = el('div', { className: 'bf-service-meta bf-service-usage', attrs: { 'data-usage': service.id } });
  updateServiceUsage(root, service, labels);
  return root;
}

export function updateServiceUsage(root: HTMLElement, service: MeasuredService, labels: LauncherLabels): void {
  const texts = usageTexts(service, labels);
  while (root.children.length > texts.length) root.lastElementChild!.remove();
  texts.forEach((text, index) => {
    const line = root.children[index] ?? root.appendChild(el('span'));
    if (line.textContent !== text) line.textContent = text;
  });
  root.hidden = texts.length === 0;
}
