// Fail when the packed .NET bundle (pack-dotnet-runtime.mjs) lacks our LICENSE or an upstream licence text, by name.
// It reads what npm would really publish. Run from packages/browser after `pnpm pack:dotnet`:
//
//   node scripts/check-dotnet-package.mjs
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOTNET_BUNDLE } from '../src/runtimes/dotnet/dotnetBundle.ts';
import { missingTexts } from './lib/dotnetLicenses.mjs';

const hostDir = resolve(dirname(fileURLToPath(import.meta.url)), '../dotnet-host');
const readJson = (name) => JSON.parse(readFileSync(join(hostDir, name), 'utf8'));

const [listing] = JSON.parse(execSync('npm pack --dry-run --json', { cwd: join(hostDir, 'out'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
const files = listing.files.map(({ path }) => path);
const missing = missingTexts(files, { runtimes: readJson('runtimes.json'), lock: readJson('packages.lock.json'), npgsql: DOTNET_BUNDLE.packages.npgsql });
if (missing.length > 0) throw new Error(`The .NET package lacks ${missing.join(', ')}.`);
console.log(`${listing.name}@${listing.version}: LICENSE and ${files.filter((path) => path.startsWith('licenses/')).length} upstream licence texts.`);
