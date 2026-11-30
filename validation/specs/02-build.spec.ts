import { buildSite, expect, serveBuilt, test } from '../lib/harness';
import { svelte5, viteReact } from '../fixtures/projects';

const HASHED = /^assets\/[\w.-]+-[A-Za-z0-9_-]{6,}\.(js|css)$/;
const page = (script: string) => `<!doctype html><html><head><title>t</title></head><body>${script}</body></html>`;

test.describe('2 Build', () => {
  test('runtime.build() produces hashed output, extracted CSS, and a site that runs', async ({ rt, host }) => {
    await rt.boot({ files: viteReact() });
    const files = await buildSite(rt, { base: './' });
    const paths = files.map((f) => f.path);
    const js = files.filter((f) => /\.js$/.test(f.path));
    const css = files.filter((f) => /\.css$/.test(f.path));
    expect(paths).toContain('index.html');
    expect(js.length, paths.join(', ')).toBeGreaterThan(0);
    for (const file of [...js, ...css]) expect(file.path, 'asset names carry a content hash').toMatch(HASHED);
    expect(css.length, 'CSS is extracted to its own file').toBeGreaterThan(0);
    const html = files.find((f) => f.path === 'index.html')!.text;
    expect(html).toContain(js[0]!.path);
    expect(html).toMatch(/<link[^>]+rel="stylesheet"[^>]+\.css/);
    const allCss = css.map((f) => f.text).join('\n');
    expect(allCss.replace(/s/g, '')).toMatch(/h1{background-color:(#010203|rgb(1,2,3))}/);
    expect(allCss, 'CSS Module classes are scoped').not.toMatch(/\.title\s*\{/);
    // The built site runs on its own (packages stay on esm.sh at pinned URLs).
    const built = await host.context().newPage();
    await serveBuilt(built, files);
    await built.goto('https://built.invalid/index.html');
    await expect(built.locator('#title')).toHaveText('Hello v1', { timeout: 90_000 });
    await expect(built.locator('#env')).toHaveText('hello-env|production');
  });

  test('multi-page rollupOptions.input builds every page with a shared chunk', async ({ rt }) => {
    await rt.boot({
      files: {
        'package.json': JSON.stringify({ devDependencies: { vite: '5.4.11' } }),
        'vite.config.js': `import { resolve } from 'path';\nexport default { build: { rollupOptions: { input: { main: resolve(__dirname, 'index.html'), about: resolve(__dirname, 'about.html'), team: resolve(__dirname, 'nested/team.html') } } } };`,
        'index.html': page('<script type="module" src="/src/home.js"></script>'),
        'about.html': page('<script type="module" src="/src/about.js"></script>'),
        'nested/team.html': page('<script type="module" src="/src/team.js"></script>'),
        'src/shared.js': `export function greet(who) { return 'SHARED-MARKER ' + who; }`,
        'src/home.js': `import { greet } from './shared.js';\ndocument.title = greet('home');`,
        'src/about.js': `import { greet } from './shared.js';\ndocument.title = greet('about');`,
        'src/team.js': `import { greet } from './shared.js';\ndocument.title = greet('team');`,
      },
    });
    const files = await buildSite(rt, { base: './' });
    const paths = files.map((f) => f.path);
    for (const html of ['index.html', 'about.html', 'nested/team.html']) expect(paths, paths.join(', ')).toContain(html);
    const scriptOf = (path: string) => /<script type="module"[^>]*src="([^"]+)"/.exec(files.find((f) => f.path === path)!.text)?.[1];
    expect(new Set([scriptOf('index.html'), scriptOf('about.html'), scriptOf('nested/team.html')]).size, 'each page has its own entry').toBe(3);
    const marker = files.filter((f) => f.path.endsWith('.js') && f.text.includes('SHARED-MARKER'));
    expect(marker.length, 'the shared module is emitted once, as a chunk').toBe(1);
  });

  test('Svelte rune modules (.svelte.ts) are compiled and component CSS is extracted', async ({ rt }) => {
    const files = svelte5();
    files['src/counter.svelte.ts'] = `export const counter: { count: number } = $state({ count: 0 });\nexport function bump() { counter.count += 1; }\n`;
    files['src/App.svelte'] = `<script lang="ts">\n  import { counter, bump } from './counter.svelte';\n</script>\n<h1 class="head">Runes</h1>\n<button id="inc" onclick={bump}>count {counter.count}</button>\n<style>.head { color: rgb(44, 55, 66); }</style>\n`;
    await rt.boot({ files });
    const built = await buildSite(rt, { base: './' });
    const js = built.filter((f) => f.path.endsWith('.js')).map((f) => f.text).join('\n');
    expect(js, 'no raw rune call survives the compiler').not.toMatch(/\$state\(\{/);
    expect(js, 'the rune module became runtime calls').toMatch(/\.proxy\(\{count:0\}\)/);
    const css = built.filter((f) => f.path.endsWith('.css'));
    expect(css.length, built.map((f) => f.path).join(', ')).toBeGreaterThan(0);
    expect(css.map((f) => f.text).join('\n')).toMatch(/\.head\.svelte-[\w-]+|\.svelte-[\w-]+/);
  });
});
