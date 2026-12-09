// @vitest-environment jsdom
/** A service card offers Start for every state a service can be started from, including never-started ones. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import { createServiceCard, type CardService } from '../../src/launcher/page/view/serviceCard.js';

const card = (state: CardService['state']) => {
  const service: CardService = { id: 'api', runtime: 'node', state, restarts: 0 };
  return createServiceCard(service, { labels, previewing: false, restart: () => undefined, showLogs: () => undefined, stop: () => undefined, start: () => undefined });
};
const hasStart = (state: CardService['state']) => card(state).querySelector('[data-focus="api:start"]') !== null;

describe('service card Start button', () => {
  it('regression: a never-started (discovered) service offers Start', () => {
    expect(hasStart('discovered')).toBe(true);
  });
  it('stopped and failed services still offer Start', () => {
    expect(hasStart('stopped')).toBe(true);
    expect(hasStart('failed')).toBe(true);
  });
  it('a running service offers Stop, not Start', () => {
    expect(hasStart('running')).toBe(false);
    expect(card('running').querySelector('[data-focus="api:stop"]')).not.toBeNull();
  });
});
