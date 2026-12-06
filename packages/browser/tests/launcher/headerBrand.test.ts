// @vitest-environment jsdom
/** The launcher's brand mark: first in the header (decorative), the favicon, and copied by the build. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packagePath } from './sourcePath.js';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import { BRAND_MARK_SRC, createHeaderBar } from '../../src/launcher/page/view/headerBar.js';

const pkg = packagePath();

describe('brand mark', () => {
  it('regression: the header renders the mark first, decorative, about 24px, before the title', () => {
    const { root } = createHeaderBar(labels);
    const main = root.querySelector('.bf-header-main')!;
    const mark = main.firstElementChild as HTMLImageElement;
    expect(mark.tagName).toBe('IMG');
    expect(mark.getAttribute('src')).toBe(BRAND_MARK_SRC);
    expect(mark.getAttribute('alt')).toBe('');
    expect(mark.width).toBe(24);
    expect(main.children[1]!.tagName).toBe('H1');
  });

  it('regression: the page links the mark as its favicon, and the build copies it beside launcher.css', () => {
    expect(readFileSync(join(pkg, 'src/launcher/page/index.html'), 'utf8')).toContain('<link rel="icon" type="image/png" href="/launcher/brand-mark.png" />');
    const build = readFileSync(join(pkg, 'scripts/build-launcher.mjs'), 'utf8');
    expect(build).toContain("copyFile('src/launcher/page/brand-mark.png', 'dist/launcher/brand-mark.png')");
    expect(existsSync(join(pkg, 'src/launcher/page/brand-mark.png'))).toBe(true);
  });

  it('regression: the header shows the runtime version as a chip, and none when absent', () => {
    const bar = createHeaderBar(labels);
    const header = { name: 'shop', environment: 'local', tier: null, target: 'browser' } as const;
    bar.setHeader({ ...header, runtimeVersion: '2026.11.47' });
    const chips = [...bar.root.querySelectorAll('.bf-chip-version')].map((chip) => chip.textContent);
    expect(chips).toEqual(['WebContainers 2026.11.47']);
    bar.setHeader(header);
    expect(bar.root.querySelector('.bf-chip-version')).toBeNull();
  });

  it('the mark has no background of its own (both themes show the image as it is)', () => {
    const css = readFileSync(join(pkg, 'src/launcher/page/launcher.css'), 'utf8');
    const rule = /\.bf-brand-mark\s*\{[^}]*\}/.exec(css)![0];
    expect(rule).not.toMatch(/background/);
  });
});
