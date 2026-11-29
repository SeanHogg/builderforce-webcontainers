import { describe, expect, it } from 'vitest';
import { buildProject, type BuildResult } from '../src/build.js';
import { findInlineModules, rewriteBuiltHtml } from '../src/buildHtml.js';
import { discoverPages, inlineModuleSources, pageBase, pageEntryPoints } from '../src/buildPages.js';
import { readViteHtmlInputs } from '../src/viteInputs.js';
import { bundler, project, text } from './helpers.js';

const PAGE = (script: string) => `<!doctype html><html><head><title>t</title></head><body>${script}</body></html>`;

const VITE_CONFIG = `import { resolve } from 'path';
export default {
  build: { rollupOptions: { input: {
    main: resolve(__dirname, 'index.html'),
    about: resolve(__dirname, 'about.html'),
    team: resolve(__dirname, 'nested/team.html'),
  } } },
};`;

function multiPageFiles(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'package.json': JSON.stringify({ devDependencies: { vite: '^5.4.0' } }),
    'vite.config.js': VITE_CONFIG,
    'index.html': PAGE('<script type="module" src="/src/home.js"></script>'),
    'about.html': PAGE('<script type="module" src="/src/about.js"></script>'),
    'nested/team.html': PAGE('<script type="module" src="/src/team.js"></script><link rel="icon" href="/icon.svg">'),
    'src/shared.js': `export function greet(who) { return 'SHARED-MARKER ' + who + ' '.repeat(3); }`,
    'src/home.js': `import { greet } from './shared.js';\ndocument.title = greet('home');`,
    'src/about.js': `import { greet } from './shared.js';\ndocument.title = greet('about');`,
    'src/team.js': `import { greet } from './shared.js';\ndocument.title = greet('team');`,
    'public/icon.svg': '<svg/>',
    ...extra,
  };
}

const byPath = (result: BuildResult) => new Map(result.files.map((file) => [file.path, text(file.data)]));

function scriptSrc(html: string): string {
  const match = /<script type="module" src="([^"]+)"><\/script>/.exec(html);
  if (!match) throw new Error(`no module script in ${html}`);
  return match[1]!;
}

describe('readViteHtmlInputs', () => {
  const fsWith = (config: string, extra: Record<string, string> = {}) =>
    project({ 'vite.config.ts': config, 'index.html': '', 'a.html': '', 'docs/b.html': '', ...extra });

  it('reads an object whose values wrap path literals', () => {
    expect(readViteHtmlInputs(project({ ...multiPageFiles() }))).toEqual(['/index.html', '/about.html', '/nested/team.html']);
  });

  it('reads a string, an array, and fileURLToPath(new URL(...))', () => {
    expect(readViteHtmlInputs(fsWith(`export default { build: { rollupOptions: { input: 'a.html' } } }`))).toEqual(['/a.html']);
    expect(readViteHtmlInputs(fsWith(`export default { build: { rollupOptions: { input: ['./index.html', "/docs/b.html"] } } }`))).toEqual(['/index.html', '/docs/b.html']);
    expect(readViteHtmlInputs(fsWith(`export default { build: { rollupOptions: { input: { a: fileURLToPath(new URL('./a.html', import.meta.url)) }, output: {} } } }`))).toEqual(['/a.html']);
  });

  it('ignores commented-out inputs, missing files, non-html values, computed paths and a config with no input', () => {
    const config = `export default { build: { rollupOptions: { input: {
      // old: resolve(__dirname, 'a.html'),
      main: resolve(__dirname, 'index.html'),
      gone: resolve(__dirname, 'missing.html'),
      script: 'src/main.js',
      dyn: \`\${dir}/a.html\`,
    } } } }`;
    expect(readViteHtmlInputs(fsWith(config))).toEqual(['/index.html']);
    expect(readViteHtmlInputs(fsWith(`export default { build: { outDir: 'dist' } }`))).toEqual([]);
    expect(readViteHtmlInputs(project({ 'index.html': '' }))).toEqual([]);
  });

  it('does not take an input from outside rollupOptions, or from a later key', () => {
    expect(readViteHtmlInputs(fsWith(`export default { input: 'a.html', build: { rollupOptions: {} }, other: 'docs/b.html' }`))).toEqual([]);
  });
});

describe('inline module scripts', () => {
  it('finds only inline module scripts with code, named after the page', () => {
    const html = `<script>var classic = 1;</script><script type="module">import './x.js';</script><script type="module" src="/a.js"></script><script type="module">  </script><script type="module">export {};</script>`;
    expect(findInlineModules(html, '/docs/a.html')).toEqual([
      { path: '/docs/a.inline-0.js', source: `import './x.js';` },
      { path: '/docs/a.inline-1.js', source: 'export {};' },
    ]);
  });

  it('rewriteBuiltHtml swaps each inline module for its bundle and leaves classic scripts alone', () => {
    const html = `<head></head><body><script>var c = 1;</script><script type="module">import './x.js';</script></body>`;
    const inlineModules = findInlineModules(html, '/index.html');
    const out = rewriteBuiltHtml(html, { base: './', entries: [], inlineModules, outputs: { '/index.inline-0.js': { js: 'assets/index.inline-0-AB.js', css: 'assets/index.inline-0-AB.css' } } });
    expect(out).toContain('<script>var c = 1;</script>');
    expect(out).toContain('<script type="module" src="./assets/index.inline-0-AB.js"></script>');
    expect(out).toContain('<link rel="stylesheet" href="./assets/index.inline-0-AB.css">\n</head>');
    expect(out).not.toContain(`import './x.js'`);
  });
});

describe('page discovery', () => {
  it('without a configured input, the profile page is the only page and the entry list is as before', () => {
    const fs = project({ 'index.html': PAGE('<script type="module" src="/src/main.js"></script>'), 'src/main.js': '', 'about.html': PAGE('') });
    const pages = discoverPages(fs, { htmlPath: '/index.html' });
    expect(pages.map((page) => page.outputPath)).toEqual(['index.html']);
    expect(pageEntryPoints(pages)).toEqual(['/src/main.js']);
  });

  it('lists every configured page once, the profile page as index.html and the rest at their own path', () => {
    const pages = discoverPages(project(multiPageFiles()), { htmlPath: '/index.html' });
    expect(pages.map((page) => page.outputPath)).toEqual(['index.html', 'about.html', 'nested/team.html']);
    expect(pageEntryPoints(pages)).toEqual(['/src/home.js', '/src/about.js', '/src/team.js']);
  });

  it('adds inline modules as virtual entries after the real ones', () => {
    const fs = project(multiPageFiles({ 'about.html': PAGE('<script type="module">console.log(1)</script>') }));
    const pages = discoverPages(fs, { htmlPath: '/index.html' });
    expect(pageEntryPoints(pages)).toEqual(['/src/home.js', '/src/team.js', '/about.inline-0.js']);
    expect(inlineModuleSources(pages)).toEqual(new Map([['/about.inline-0.js', 'console.log(1)']]));
  });

  it('writes a relative base from the page, so a nested page climbs to the site root', () => {
    expect(pageBase('./', 'index.html')).toBe('./');
    expect(pageBase('./', 'nested/team.html')).toBe('../');
    expect(pageBase('./', 'a/b/c.html')).toBe('../../');
    expect(pageBase('/app/', 'nested/team.html')).toBe('/app/');
  });
});

describe('buildProject with several pages', () => {
  it('builds every configured page at its own path, with the code they share in one chunk', async () => {
    const result = await buildProject({ files: multiPageFiles(), bundler, minify: false });
    const files = byPath(result);
    for (const page of ['index.html', 'about.html', 'nested/team.html']) expect(files.has(page)).toBe(true);

    const shared = [...files].filter(([path, code]) => path.endsWith('.js') && code.includes('SHARED-MARKER'));
    expect(shared).toHaveLength(1);
    const chunk = shared[0]![0];
    for (const entry of ['home', 'about', 'team']) {
      const [, code] = [...files].find(([path]) => new RegExp(`^assets/${entry}-[A-Z0-9]+\\.js$`).test(path))!;
      expect(code).not.toContain('SHARED-MARKER');
      expect(code).toContain(chunk.slice('assets/'.length));
    }

    expect(scriptSrc(files.get('index.html')!)).toMatch(/^\.\/assets\/home-[A-Z0-9]+\.js$/);
    expect(scriptSrc(files.get('about.html')!)).toMatch(/^\.\/assets\/about-[A-Z0-9]+\.js$/);
    // Under nested/, ./ would be nested/: the page climbs to the site root, as Vite's output does.
    expect(scriptSrc(files.get('nested/team.html')!)).toMatch(/^\.\.\/assets\/team-[A-Z0-9]+\.js$/);
    expect(files.get('nested/team.html')).toContain('href="../icon.svg"');
    expect(files.get('icon.svg')).toBe('<svg/>');
  });

  it('uses an absolute base the same on every page', async () => {
    const files = byPath(await buildProject({ files: multiPageFiles(), bundler, base: '/app/', minify: false }));
    expect(scriptSrc(files.get('nested/team.html')!)).toMatch(/^\/app\/assets\/team-[A-Z0-9]+\.js$/);
    expect(files.get('nested/team.html')).toContain('href="/app/icon.svg"');
  });

  it('bundles an inline module script, resolving its imports from the page', async () => {
    const files = byPath(await buildProject({
      files: multiPageFiles({ 'about.html': PAGE(`<script type="module">import { greet } from './src/shared.js';\ndocument.body.append(greet('INLINE-BODY'));</script>`) }),
      bundler,
      minify: false,
    }));
    const about = files.get('about.html')!;
    expect(about).not.toContain('INLINE-BODY');
    const src = scriptSrc(about);
    expect(src).toMatch(/^\.\/assets\/about\.inline-0-[A-Z0-9]+\.js$/);
    const code = files.get(src.slice(2))!;
    expect(code).toContain('INLINE-BODY');
    expect(code).not.toContain('SHARED-MARKER'); // the shared function is in the shared chunk
  });

  it('bundles an inline module script on a single-page project too', async () => {
    const files = byPath(await buildProject({
      files: { 'index.html': PAGE(`<script type="module">document.body.append('INLINE-ONLY');</script>`) },
      bundler,
      minify: false,
    }));
    expect(files.get('index.html')).not.toContain('INLINE-ONLY');
    expect(files.get(scriptSrc(files.get('index.html')!).slice(2))).toContain('INLINE-ONLY');
  });

  it('regression: a single-page project with no inline module is built exactly as before, config or no config', async () => {
    const single = {
      'package.json': JSON.stringify({ devDependencies: { vite: '^5.4.0' } }),
      'index.html': PAGE('<script type="module" src="/src/home.js"></script>'),
      'about.html': PAGE('<script type="module" src="/src/about.js"></script>'),
      'src/shared.js': `export const greet = (who) => 'hi ' + who;`,
      'src/home.js': `import { greet } from './shared.js';\ndocument.title = greet('home');`,
      'src/about.js': `document.title = 'about';`,
    };
    const plain = await buildProject({ files: single, bundler, minify: false });
    const explicit = await buildProject({
      files: { ...single, 'vite.config.js': `export default { build: { rollupOptions: { input: { main: resolve(__dirname, 'index.html') } } } };` },
      bundler,
      minify: false,
    });
    // Only index.html and its bundle: about.html is not a page of this project (Vite builds what the config lists).
    expect(plain.files.map((file) => file.path).filter((path) => path.endsWith('.html'))).toEqual(['index.html']);
    expect(plain.files.map((file) => file.path)).not.toContain('about.html');
    expect(explicit.files.map((file) => [file.path, text(file.data)])).toEqual(plain.files.map((file) => [file.path, text(file.data)]));
    expect(byPath(plain).get('index.html')).toMatch(/<script type="module" src="\.\/assets\/home-[A-Z0-9]+\.js"><\/script>/);
  });
});
