# BuilderForce WebContainers validation report

Generated 2026-11-30T04:55:13.569Z (76s, Chromium via Playwright).

## Summary

| Capability | Pass | Fail | Skip |
|---|---:|---:|---:|
| 1 Preview | 0 | 1 | 0 |

## 1 Preview

| Case | Result | ms | Detail |
|---|---|---:|---|
| Vite + React renders | FAIL | 60100 | Test timeout of 60000ms exceeded. Error: expect(locator).toBeVisible() failed Locator: locator('#preview').contentFrame().locator('#title').first() Expected: visible Error: element(s) not found Call log: - Expect "toBeVisible" locator('#preview').contentFrame().locator('#title').first() with timeout 120000ms - waiting for locator('#preview').contentFrame().locator('#title').first() - Test timeout  |

## Failures

### 1 Preview > Vite + React renders

```
Test timeout of 60000ms exceeded.
Error: expect(locator).toBeVisible() failed

Locator: locator('#preview').contentFrame().locator('#title').first()
Expected: visible
Error: element(s) not found

Call log:
  - Expect "toBeVisible" locator('#preview').contentFrame().locator('#title').first() with timeout 120000ms
  - waiting for locator('#preview').contentFrame().locator('#title').first()
  - Test timeout of 60000ms exceeded.

```


## Build notes

- **tsc core** (4): src/node/syncChild.ts(66,7): error TS2322: Type 'Error & { code: string; }' is not assignable to type '(Error & Record<string, unknown>) | undefined'. / src/node/syncChild.ts(68,24): error TS2322: Type 'Error & { code: SyncFailureCode; }' is not assignable to type '(Error & Record<string, unknown>) | undefined'. / src/rootedFs.ts(37,7): error TS2415: Class 'RootedFileSystem' incorrectly extends base class 'VirtualFileSystem'. / src/rootedFs.ts(142,29): error TS2322: Type 'RootedFileSystem' is not assignable to type 'VirtualFileSystem'.
- **tsc browser** (7): src/ml.ts(11,52): error TS2307: Cannot find module '@seanhogg/builderforce-local-inference' or its corresponding type declarations. / src/residency/storageSink.ts(14,50): error TS2307: Cannot find module '@seanhogg/builderforce-local-inference/model-store' or its corresponding type declarations. / src/residency/storageSink.ts(122,26): error TS7006: Parameter 'key' implicitly has an 'any' type. / src/residency/storageSink.ts(122,69): error TS7006: Parameter 'key' implicitly has an 'any' type.
- **launcher page** (1): X [ERROR] Could not resolve "./idb.js"      src/shared/runtimeLease.ts:20:29:       20 │ import { lazyIdbStore } from './idb.js';          ╵                              ~~~~~~~~~~ 
- **launcher page** (1): scripts/build-launcher.mjs failed; the page was bundled by the harness with the idb helper of @seanhogg/builderforce-memory resolved from its dist/storage (the installed package predates its ./idb export)
