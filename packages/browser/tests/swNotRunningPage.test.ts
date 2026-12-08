import { describe, expect, it } from 'vitest';
import { NOT_RUNNING_LABELS, notRunningPage } from '../src/swNotRunningPage.js';
import { escapeHtml } from '../src/shared/escapeHtml.js';

describe('escapeHtml', () => {
  it('escapes every character that can end a text node or a quoted attribute', () => {
    expect(escapeHtml(`<a href="x" onclick='y'>&</a>`)).toBe('&#60;a href=&#34;x&#34; onclick=&#39;y&#39;&#62;&#38;&#60;/a&#62;');
  });
});

describe('notRunningPage', () => {
  it('explains that the starting Builderforce tab must stay open, and offers a plain-link Retry (no script, no external resource)', () => {
    const html = notRunningPage({ reason: 'timeout', retryPath: '/__bfwc/p1/' });
    expect(html).toContain(NOT_RUNNING_LABELS.explain);
    expect(html).toContain('<a href="/__bfwc/p1/">Retry</a>');
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/(?:src|href)="https?:/i);
  });

  it('names the reason: no tab answered, or the tab did not reconnect in time', () => {
    expect(notRunningPage({ reason: 'no-tab' })).toContain('No Builderforce tab answered');
    expect(notRunningPage({ reason: 'timeout' })).toContain('did not reconnect in time');
    expect(notRunningPage({ reason: 'timeout' })).not.toContain('No Builderforce tab answered');
  });

  it('escapes the retry path so a crafted URL cannot break out of the attribute', () => {
    const html = notRunningPage({ reason: 'no-tab', retryPath: '/__bfwc/p1/"><script>alert(1)</script>' });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&#34;&#62;&#60;script&#62;');
  });

  it('retries the current URL when the path is missing or not a same-origin absolute path', () => {
    for (const retryPath of [undefined, '', 'https://evil.example/', '//evil.example/', 'javascript:alert(1)']) {
      expect(notRunningPage({ reason: 'no-tab', retryPath })).toContain('<a href="">Retry</a>');
    }
  });
});
