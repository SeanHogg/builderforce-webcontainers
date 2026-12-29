// @vitest-environment jsdom
/** A card's image, CPU and memory, and their refresh in place. */
import { describe, expect, it } from 'vitest';
import type { ServiceSnapshot } from '../../src/app/types.js';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import { createServicesPanel } from '../../src/launcher/page/view/servicesPanel.js';

const MB = 1024 * 1024;
const cache = (percent: number, usedMb: number): ServiceSnapshot => ({
  id: 'cache', type: 'application', runtime: 'container', role: 'backend', state: 'running', restarts: 0,
  container: { image: 'redis:alpine', limits: { memoryMb: 128 } },
  resources: { processes: 1, cpu: { available: true, ms: 10, percent }, memory: { available: true, processesMeasured: 1, heapUsedBytes: usedMb * MB, heapTotalBytes: 128 * MB } },
});
const panelOf = () => createServicesPanel(labels, { restart: () => undefined, showLogs: () => undefined, select: () => undefined });

describe('a card’s usage', () => {
  it('shows the image, CPU and memory against the limit', () => {
    const panel = panelOf();
    panel.render([cache(12.4, 48)]);
    expect(panel.root.textContent).toContain('Image redis:alpine');
    expect(panel.root.querySelector('[data-usage="cache"]')!.textContent).toMatch(/CPU 12%Memory 48(\.0)? MB \/ 128(\.0)? MB/);
  });

  it('gives the reason for a figure that cannot be read, never 0', () => {
    const panel = panelOf();
    panel.render([{ ...cache(0, 0), resources: { processes: 1, cpu: { available: true, ms: 1 }, memory: { available: false, reason: 'No heap here.' } } }]);
    expect(panel.root.querySelector('[data-usage="cache"]')!.textContent).toBe('CPU: measuringMemory not measured: No heap here.');
  });

  it('rewrites the figures without redrawing the card, so focus stays', () => {
    const panel = panelOf();
    document.body.append(panel.root);
    panel.render([cache(1, 48)]);
    const button = panel.root.querySelector<HTMLElement>('[data-focus="cache:restart"]')!;
    button.focus();
    panel.refreshUsage([cache(80, 96)]);
    expect(document.activeElement).toBe(button);
    expect(panel.root.querySelector('[data-usage="cache"]')!.textContent).toMatch(/CPU 80%Memory 96/);
  });
});
