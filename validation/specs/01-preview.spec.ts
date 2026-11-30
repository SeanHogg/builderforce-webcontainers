import { expect, test } from '../lib/harness';
import { angular20, astro, cra, staticSite, svelte5, viteReact, vue } from '../fixtures/projects';

test.describe('1 Preview', () => {
  test('Vite + React renders', async ({ rt }) => {
    await rt.mount(viteReact(), '#title');
    await expect(rt.frame().locator('#title')).toHaveText('Hello v1');
  });

  test('Vue renders and reacts to a click', async ({ rt }) => {
    await rt.mount(vue(), 'h1');
    await expect(rt.frame().locator('h1')).toHaveText('Vue ok');
    await rt.frame().locator('#inc').click();
    await expect(rt.frame().locator('#inc')).toHaveText('count 1');
    await expect(rt.frame().locator('h1')).toHaveCSS('color', 'rgb(11, 22, 33)');
  });

  test('Svelte 5 (runes) renders and reacts to a click', async ({ rt }) => {
    await rt.mount(svelte5(), 'h1');
    await rt.frame().locator('#inc').click();
    await expect(rt.frame().locator('#inc')).toHaveText('count 1 / 2');
    await expect(rt.frame().locator('h1')).toHaveCSS('color', 'rgb(44, 55, 66)');
  });

  test('Angular 20 renders and a signal updates on click', async ({ rt }) => {
    await rt.mount(angular20(), 'h1');
    await expect(rt.frame().locator('h1')).toHaveText('Hello, app');
    await expect(rt.frame().locator('h1')).toHaveCSS('color', 'rgb(1, 2, 3)');
    await rt.frame().locator('#inc').click();
    await expect(rt.frame().locator('.count')).toHaveText('Clicked 1 times');
  });

  test('Create React App renders with REACT_APP_* from .env', async ({ rt }) => {
    const info = await rt.mount(cra(), '#cra');
    expect(info.profile.kind).toBe('cra');
    await expect(rt.frame().locator('#cra')).toHaveText('CRA cra-env');
  });

  test('a static project renders its HTML, stylesheet and script', async ({ rt }) => {
    const info = await rt.mount(staticSite(), '#static');
    expect(info.profile.kind).toBe('static');
    await expect(rt.frame().locator('#static')).toHaveCSS('color', 'rgb(9, 8, 7)');
    await expect(rt.frame().locator('body')).toHaveAttribute('data-ran', 'yes');
  });

  test('Fast Refresh keeps React state across an edit', async ({ rt }) => {
    await rt.mount(viteReact(), '#inc');
    await rt.frame().locator('#inc').click();
    await rt.frame().locator('#inc').click();
    await expect(rt.frame().locator('#inc')).toHaveText('count 2');
    const frame = await rt.previewFrame();
    await frame.evaluate(() => ((window as any).__alive = 'same-document'));
    await rt.writeFile('/src/App.tsx', viteReact('Hello v2')['src/App.tsx']!);
    await expect(rt.frame().locator('#title')).toHaveText('Hello v2');
    await expect(rt.frame().locator('#inc')).toHaveText('count 2'); // state kept
    expect(await frame.evaluate(() => (window as any).__alive)).toBe('same-document'); // no reload
  });

  test('CSS, Sass and CSS Modules hot-swap without a reload', async ({ rt }) => {
    await rt.mount(viteReact(), '#title');
    await expect(rt.frame().locator('#title')).toHaveCSS('background-color', 'rgb(1, 2, 3)');
    await expect(rt.frame().locator('#env')).toHaveCSS('color', 'rgb(10, 20, 30)');
    await expect(rt.frame().locator('#title')).toHaveCSS('border-left-color', 'rgb(40, 50, 60)');
    const frame = await rt.previewFrame();
    await frame.evaluate(() => ((window as any).__alive = 1));
    await rt.writeFile('/src/style.css', 'h1 { background-color: rgb(100, 110, 120); }\n');
    await expect(rt.frame().locator('#title')).toHaveCSS('background-color', 'rgb(100, 110, 120)');
    await rt.writeFile('/src/theme.scss', '$tone: rgb(200, 210, 220);\n#env { color: $tone; }\n');
    await expect(rt.frame().locator('#env')).toHaveCSS('color', 'rgb(200, 210, 220)');
    await rt.writeFile('/src/App.module.css', '.title { border-left: 7px solid rgb(70, 80, 90); }\n');
    await expect(rt.frame().locator('#title')).toHaveCSS('border-left-color', 'rgb(70, 80, 90)');
    expect(await frame.evaluate(() => (window as any).__alive)).toBe(1);
    // The module's class is scoped: the generated name is not the source name.
    expect(await rt.frame().locator('#title').getAttribute('class')).not.toBe('title');
  });

  test('.env and import.meta.env reach the app', async ({ rt }) => {
    await rt.mount(viteReact(), '#env');
    await expect(rt.frame().locator('#env')).toHaveText('hello-env|development');
  });

  test('an unsupported framework is declined with a reason', async ({ rt }) => {
    const info = await rt.boot({ files: astro() });
    const profile = await rt.eval<{ supported: boolean; reason?: string }>('return JSON.parse(JSON.stringify(rt.profile()));');
    expect(info.supported).toBe(false);
    expect(profile.supported).toBe(false);
    expect(profile.reason).toMatch(/Astro needs its build pipeline/);
  });
});
