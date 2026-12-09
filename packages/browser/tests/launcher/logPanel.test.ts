// @vitest-environment jsdom
/** The merged log panel: one view across services, filtered by service, source and text through core's filter. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LAUNCHER_LABELS } from '../../src/launcher/labels.js';
import { createLogPanel } from '../../src/launcher/page/view/logPanel.js';

const labels = DEFAULT_LAUNCHER_LABELS;

beforeEach(() => {
  // A frame runs at once, so every change is painted by the time it returns.
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => (run(), 1));
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function mount() {
  const panel = createLogPanel(labels);
  document.body.append(panel.root);
  panel.setServices(['web', 'api']);
  const [service, source] = panel.root.querySelectorAll<HTMLSelectElement>('select');
  const search = panel.root.querySelector<HTMLInputElement>('input[type=search]')!;
  const output = panel.root.querySelector<HTMLElement>('pre.bf-log')!;
  const status = panel.root.querySelector<HTMLElement>('[role=status]')!;
  const choose = (select: HTMLSelectElement, value: string) => {
    select.value = value;
    select.dispatchEvent(new Event('change'));
  };
  const type = (text: string) => {
    search.value = text;
    search.dispatchEvent(new Event('input'));
  };
  return { panel, service: service!, source: source!, search, output, status, choose, type };
}

describe('merged log panel', () => {
  it('shows every service merged, prefixed, and the empty text before any line', () => {
    const { panel, output } = mount();
    expect(output.textContent).toBe(labels.noLogs);
    panel.append({ serviceId: 'web', source: 'output', text: 'listening' });
    panel.append({ serviceId: 'api', source: 'runtime', text: 'restarting' });
    expect(output.textContent).toBe('[web] listening\n[api] restarting');
  });

  it('filters by service (no prefix), by source and by text, together', () => {
    const { panel, service, source, output, choose, type } = mount();
    panel.append({ serviceId: 'web', source: 'output', text: 'GET /health' });
    panel.append({ serviceId: 'api', source: 'output', text: 'GET /users' });
    panel.append({ serviceId: 'api', source: 'runtime', text: 'exit 1' });
    choose(service, 'api');
    expect(output.textContent).toBe('GET /users\nexit 1');
    choose(source, 'runtime');
    expect(output.textContent).toBe('exit 1');
    choose(source, '');
    type('USERS');
    expect(output.textContent).toBe('GET /users');
  });

  it('regression: the source select lists the sources seen and keeps the choice as lines arrive', () => {
    const { panel, source, output, choose } = mount();
    panel.append({ serviceId: 'web', source: 'output', text: 'a' });
    expect([...source.options].map((o) => o.value)).toEqual(['', 'output']);
    panel.append({ serviceId: 'web', source: 'runtime', text: 'b' });
    expect([...source.options].map((o) => [o.value, o.text])).toEqual([['', labels.logsAllSources], ['output', labels.logsSourceOutput], ['runtime', labels.logsSourceRuntime]]);
    choose(source, 'runtime');
    panel.append({ serviceId: 'web', source: 'output', text: 'c' });
    expect(source.value).toBe('runtime');
    expect(output.textContent).toBe('[web] b');
  });

  it('regression: a filter that hides every line says so in a polite live region; no lines at all says noLogs', () => {
    const { panel, output, status, type } = mount();
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent).toBe('');
    panel.append({ serviceId: 'web', source: 'output', text: 'hello' });
    type('zzz');
    expect(status.textContent).toBe(labels.logsNoMatch);
    expect(output.textContent).toBe('');
    type('');
    expect(status.textContent).toBe('');
    expect(output.textContent).toBe('[web] hello');
  });

  it('regression: show(service) selects it and clears the source and the search', () => {
    const { panel, service, source, search, output, choose, type } = mount();
    panel.append({ serviceId: 'api', source: 'output', text: 'one' });
    panel.append({ serviceId: 'api', source: 'runtime', text: 'two' });
    choose(source, 'runtime');
    type('two');
    panel.show('api');
    expect(service.value).toBe('api');
    expect(source.value).toBe('');
    expect(search.value).toBe('');
    expect(output.textContent).toBe('one\ntwo');
  });

  it('the filters are labelled for assistive technology, and allLines ignores them', () => {
    const { panel, service, source, search, choose } = mount();
    expect([service.getAttribute('aria-label'), source.getAttribute('aria-label'), search.getAttribute('aria-label')]).toEqual([labels.logsServiceLabel, labels.logsSourceLabel, labels.logsSearch]);
    panel.append({ serviceId: 'web', source: 'output', text: 'a' });
    panel.append({ serviceId: 'api', source: 'output', text: 'b' });
    choose(service, 'web');
    expect(panel.allLines().lines).toHaveLength(2);
  });
});
