// Project fixtures: file trees, every dependency pinned to an exact version so runs repeat. The Angular tree
// is the `ng new` shape of packages/core/tests/angularRuntime.test.ts case (a); the SvelteKit tree is that of
// packages/core/tests/e2e/sveltekit.test.ts (the existing, previously network-gated e2e fixtures).
export type Tree = Record<string, string>;

export const PINS = {
  react: '18.3.1',
  vue: '3.5.13',
  svelte: '5.19.0',
  angular: '20.3.0',
  zone: '0.15.0',
  sass: '1.83.0',
  vite: '5.4.11',
} as const;

const json = (value: unknown) => JSON.stringify(value, null, 2);
const reactDeps = { react: PINS.react, 'react-dom': PINS.react };

const REACT_APP = (title: string) => `import { useState } from 'react';
import './style.css';
import styles from './App.module.css';
export default function App() {
  const [n, setN] = useState(0);
  return (
    <div>
      <h1 id="title" className={styles.title}>${title}</h1>
      <p id="env">{import.meta.env.VITE_GREETING}|{import.meta.env.MODE}</p>
      <button id="inc" onClick={() => setN(n + 1)}>count {n}</button>
    </div>
  );
}
`;

/** Vite + React with CSS, Sass and a CSS Module, `.env` and `import.meta.env`. */
export function viteReact(title = 'Hello v1'): Tree {
  return {
    'package.json': json({ name: 'vite-react', private: true, type: 'module', scripts: { dev: 'vite', build: 'vite build' }, dependencies: reactDeps, devDependencies: { vite: PINS.vite, sass: PINS.sass } }),
    '.env': 'VITE_GREETING=hello-env\n',
    'index.html': '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
    'src/main.tsx': `import { createRoot } from 'react-dom/client';\nimport './theme.scss';\nimport App from './App';\ncreateRoot(document.getElementById('root')!).render(<App />);\n`,
    'src/App.tsx': REACT_APP(title),
    'src/style.css': 'h1 { background-color: rgb(1, 2, 3); }\n',
    'src/theme.scss': '$tone: rgb(10, 20, 30);\n#env { color: $tone; }\n',
    'src/App.module.css': '.title { border-left: 7px solid rgb(40, 50, 60); }\n',
  };
}

export function vue(): Tree {
  return {
    'package.json': json({ name: 'vue-app', private: true, type: 'module', dependencies: { vue: PINS.vue }, devDependencies: { vite: PINS.vite } }),
    'index.html': '<!doctype html><html><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>',
    'src/main.ts': `import { createApp } from 'vue';\nimport App from './App.vue';\ncreateApp(App).mount('#app');\n`,
    'src/App.vue': `<script setup lang="ts">\nimport { ref } from 'vue';\nconst n = ref(0);\n</script>\n<template><h1>Vue ok</h1><button id="inc" @click="n++">count {{ n }}</button></template>\n<style scoped>h1 { color: rgb(11, 22, 33); }</style>\n`,
  };
}

export function svelte5(): Tree {
  return {
    'package.json': json({ name: 'svelte-app', private: true, type: 'module', dependencies: { svelte: PINS.svelte }, devDependencies: { vite: PINS.vite } }),
    'index.html': '<!doctype html><html><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>',
    'src/main.ts': `import { mount } from 'svelte';\nimport App from './App.svelte';\nmount(App, { target: document.getElementById('app')! });\n`,
    'src/App.svelte': `<script lang="ts">\n  let n = $state(0);\n  const doubled = $derived(n * 2);\n</script>\n<h1>Svelte 5 ok</h1>\n<button id="inc" onclick={() => n++}>count {n} / {doubled}</button>\n<style>h1 { color: rgb(44, 55, 66); }</style>\n`,
  };
}

export function angular20(): Tree {
  return {
    'package.json': json({
      name: 'app',
      dependencies: { '@angular/common': PINS.angular, '@angular/compiler': PINS.angular, '@angular/core': PINS.angular, '@angular/platform-browser': PINS.angular, rxjs: '7.8.1', tslib: '2.8.1', 'zone.js': PINS.zone },
    }),
    'tsconfig.json': '{ "compilerOptions": { "strict": true, "experimentalDecorators": true, "useDefineForClassFields": false, "target": "ES2022", "module": "preserve" } }',
    'angular.json': json({ projects: { app: { projectType: 'application', sourceRoot: 'src', architect: { build: { builder: '@angular/build:application', options: { browser: 'src/main.ts', polyfills: ['zone.js'], styles: ['src/styles.css'] } } } } } }),
    'src/index.html': '<!doctype html><html lang="en"><head><meta charset="utf-8"><base href="/"></head><body><app-root></app-root></body></html>',
    'src/styles.css': 'body { color: rgb(7, 8, 9); }',
    'src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser';\nimport { appConfig } from './app/app.config';\nimport { App } from './app/app';\nbootstrapApplication(App, appConfig).catch((err) => console.error(err));\n`,
    'src/app/app.config.ts': `import { ApplicationConfig, provideBrowserGlobalErrorListeners, provideZoneChangeDetection } from '@angular/core';\nexport const appConfig: ApplicationConfig = { providers: [provideBrowserGlobalErrorListeners(), provideZoneChangeDetection({ eventCoalescing: true })] };\n`,
    'src/app/app.ts': `import { Component, signal } from '@angular/core';\n@Component({ selector: 'app-root', templateUrl: './app.html', styleUrl: './app.css' })\nexport class App {\n  protected readonly title = signal('app');\n  protected readonly count = signal(0);\n  increment() { this.count.update((n) => n + 1); }\n}\n`,
    'src/app/app.html': '<h1>Hello, {{ title() }}</h1>\n<p class="count">Clicked {{ count() }} times</p>\n<button id="inc" (click)="increment()">+1</button>',
    'src/app/app.css': 'h1 { color: rgb(1, 2, 3); }',
  };
}

/** Create React App's shape: `public/index.html` and `src/index.js`, `REACT_APP_*` and `PUBLIC_URL`. */
export function cra(): Tree {
  return {
    'package.json': json({ name: 'cra-app', private: true, dependencies: { ...reactDeps, 'react-scripts': '5.0.1' }, scripts: { start: 'react-scripts start', build: 'react-scripts build' } }),
    '.env': 'REACT_APP_NAME=cra-env\n',
    'public/index.html': '<!doctype html><html><head><meta charset="utf-8"><title>cra</title></head><body><div id="root"></div></body></html>',
    'src/index.js': `import React from 'react';\nimport { createRoot } from 'react-dom/client';\ncreateRoot(document.getElementById('root')).render(<h1 id="cra">CRA {process.env.REACT_APP_NAME}</h1>);\n`,
  };
}

export function staticSite(): Tree {
  return {
    'index.html': '<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head><body><h1 id="static">static ok</h1><script src="/app.js"></script></body></html>',
    'style.css': '#static { color: rgb(9, 8, 7); }',
    'app.js': `document.body.dataset.ran = 'yes';`,
  };
}

/** A project this runtime declines for the instant preview, with a reason (`ownServerReason`). */
export function astro(): Tree {
  return { 'package.json': json({ name: 'astro-app', dependencies: { astro: '5.1.1' } }), 'index.html': '<!doctype html><p>astro</p>' };
}

/**
 * Vite + React 18 on the REAL, installed Vite (not the `vite` handoff to the built-in dev server), with a
 * `vite.config.js`: `node node_modules/vite/bin/vite.js` is what an SSR `server.js` or a service without a
 * preview ends up running. Vite 4 loads the bundled config with `new Function('file', 'return import(file)')`.
 */
export function realViteReact(vite: string, pluginReact: string): Tree {
  return {
    'package.json': json({
      name: 'real-vite-react',
      private: true,
      type: 'module',
      scripts: { dev: 'node node_modules/vite/bin/vite.js --port 5173' },
      dependencies: reactDeps,
      devDependencies: { vite, '@vitejs/plugin-react': pluginReact },
    }),
    'vite.config.js': `import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nexport default defineConfig({ plugins: [react()] });\n`,
    'index.html': '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
    'src/main.jsx': `import { createRoot } from 'react-dom/client';\ncreateRoot(document.getElementById('root')).render(<h1 id="title">Hello real vite</h1>);\n`,
  };
}

/** SvelteKit via `vite dev` (the tree of packages/core/tests/e2e/sveltekit.test.ts, versions pinned). */
export function svelteKit(): Tree {
  return {
    'package.json': json({
      name: 'kit-app',
      type: 'module',
      scripts: { dev: 'vite dev' },
      devDependencies: { '@sveltejs/kit': '2.15.2', '@sveltejs/adapter-auto': '4.0.0', '@sveltejs/vite-plugin-svelte': '5.0.3', svelte: PINS.svelte, vite: '6.0.7' },
    }),
    'svelte.config.js': `import adapter from '@sveltejs/adapter-auto';\nexport default { kit: { adapter: adapter() } };\n`,
    'vite.config.js': `import { sveltekit } from '@sveltejs/kit/vite';\nimport { defineConfig } from 'vite';\nexport default defineConfig({ plugins: [sveltekit()] });\n`,
    'src/app.html': '<!doctype html><html><head>%sveltekit.head%</head><body><div>%sveltekit.body%</div></body></html>\n',
    'src/routes/+page.svelte': '<h1>Hello from kit</h1>\n',
  };
}

/** Next.js (dev server on its wasm SWC), at an exact version of the 14 or 15 line. */
export function nextApp(major: 14 | 15 = 14): Tree {
  const deps = major === 14 ? { next: '14.2.21', react: '18.3.1', 'react-dom': '18.3.1' } : { next: '15.1.3', react: '19.0.0', 'react-dom': '19.0.0' };
  return {
    'package.json': json({ name: 'next-app', scripts: { dev: 'next dev' }, dependencies: deps }),
    'app/layout.js': `export default function Layout({ children }) { return <html><body>{children}</body></html>; }\n`,
    'app/page.js': `export default function Page() { return <h1 id="next">Hello from next</h1>; }\n`,
  };
}

/** Nuxt 4 (needs the isolated host: threaded wasm). */
export function nuxtApp(): Tree {
  return {
    'package.json': json({ name: 'nuxt-app', scripts: { dev: 'nuxt dev' }, dependencies: { nuxt: '4.0.0', vue: PINS.vue } }),
    'app/app.vue': '<template><h1 id="nuxt">Hello from nuxt</h1></template>\n',
    'nuxt.config.ts': 'export default defineNuxtConfig({ compatibilityDate: "2025-07-15", devtools: { enabled: false } });\n',
  };
}
