/** Refuses to publish an image that was not built, whose files changed after the build, or that lacks its licence texts. */
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BOOT_FILES, IMAGE_DIR, LEGAL_FILES, sha256 } from './imagePins.mjs';

const read = (name) =>
  readFile(join(IMAGE_DIR, name)).catch((error) => {
    throw new Error(`image/${name} cannot be read (${error.code}). Run "pnpm build:image" first.`);
  });

const { files } = JSON.parse((await read('manifest.json')).toString('utf8'));
await Promise.all(
  BOOT_FILES.map(async (name) => {
    if (sha256(await read(name)) !== files[name]?.sha256) throw new Error(`image/${name} does not match manifest.json.`);
  }),
);
await Promise.all(LEGAL_FILES.map((name) => access(join(IMAGE_DIR, name))));
console.log('The Linux image is complete.');
