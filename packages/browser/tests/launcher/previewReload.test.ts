// @vitest-environment jsdom
/** The preview's reload: the frame's own reload when it is ours to call, else blank-then-restore (a #fragment change would not reload a frame). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import { createPreviewPanel } from '../../src/launcher/page/view/previewPanel.js';

const URL_SHOWN = 'https://web-3000.preview.localhost/app';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (HTMLIFrameElement.prototype as { contentWindow?: unknown }).contentWindow;
  document.body.replaceChildren();
});

function mount() {
  const panel = createPreviewPanel(labels);
  document.body.append(panel.root);
  panel.show(URL_SHOWN, 'web');
  panel.sites({ services: [], targetId: 'web', url: URL_SHOWN });
  const frame = panel.root.querySelector('iframe')!;
  const reload = panel.root.querySelector<HTMLButtonElement>('button.bf-iconbtn')!;
  return { panel, frame, reload };
}

describe('previewPanel reload', () => {
  it('regression: when the frame location is not ours, src goes to about:blank, then back to the url on the next task', () => {
    vi.useFakeTimers();
    const { frame, reload } = mount();
    // A cross-origin frame: reading its contentWindow location throws.
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      configurable: true,
      get: () => ({ location: { reload: () => { throw new DOMException('blocked', 'SecurityError'); } } }),
    });
    const sources: string[] = [];
    const setAttribute = frame.setAttribute.bind(frame);
    vi.spyOn(frame, 'setAttribute').mockImplementation((name: string, value: string) => {
      if (name === 'src') sources.push(value);
      setAttribute(name, value);
    });
    reload.click();
    expect(sources).toEqual(['about:blank']);
    expect(frame.getAttribute('src')).toBe('about:blank');
    vi.runAllTimers();
    expect(sources).toEqual(['about:blank', URL_SHOWN]);
    expect(frame.getAttribute('src')).toBe(URL_SHOWN);
  });

  it('regression: the frame is not restored when the preview moved on meanwhile', () => {
    vi.useFakeTimers();
    const { panel, frame, reload } = mount();
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      configurable: true,
      get: () => ({ location: { reload: () => { throw new DOMException('blocked', 'SecurityError'); } } }),
    });
    reload.click();
    panel.show(undefined);
    vi.runAllTimers();
    expect(frame.getAttribute('src')).toBe('about:blank');
  });

  it('uses the frame\'s own reload when it is ours to call', () => {
    vi.useFakeTimers();
    const { frame, reload } = mount();
    const own = vi.fn();
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { configurable: true, get: () => ({ location: { reload: own } }) });
    reload.click();
    vi.runAllTimers();
    expect(own).toHaveBeenCalledTimes(1);
    expect(frame.getAttribute('src')).toBe(URL_SHOWN);
  });
});
