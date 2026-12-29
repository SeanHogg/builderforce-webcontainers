/** Writes the `newc` cpio archive the kernel unpacks as its first root file system. */

const TYPE_BITS = { file: 0o100000, directory: 0o040000, symlink: 0o120000 };
const pad4 = (length) => Buffer.alloc((4 - (length % 4)) % 4);

function record({ path, type, mode, data }, inode) {
  const name = Buffer.from(`${path}\0`);
  const fields = [inode, TYPE_BITS[type] | mode, 0, 0, type === 'directory' ? 2 : 1, 0, data.length, 0, 0, 0, 0, name.length, 0];
  const header = Buffer.from(`070701${fields.map((field) => field.toString(16).padStart(8, '0')).join('')}`);
  return [header, name, pad4(header.length + name.length), data, pad4(data.length)];
}

/** `entries`: `{ path, type: 'file' | 'directory' | 'symlink', mode, data }`, parents first; a symlink's data is its target. */
export function writeCpio(entries) {
  const trailer = [Buffer.from(`070701${'0'.repeat(8 * 11)}0000000b${'0'.repeat(8)}TRAILER!!!\0`), Buffer.alloc(3)];
  return Buffer.concat([...entries.flatMap((entry, index) => record({ ...entry, data: Buffer.from(entry.data ?? '') }, index + 1)), ...trailer]);
}
