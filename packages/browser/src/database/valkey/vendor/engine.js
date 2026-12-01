// Generated from Vado 695e4717f00faa75e2e6d9620d25d26e2295127f (Apache-2.0). See scripts/vendor-valkey.mjs.
// packages/server/src/wasm-shard/vfs/config.ts
var VFS_CHUNK = 1 << 20;
var VFS_TAIL = 16 << 10;
var VFS_SWEEP_BYTES = 2 << 20;
var VFS_SWEEP_MS = 50;
var VFS_SWEEP_ROWS = 4096;

// packages/server/src/wasm-shard/vfs/memory.ts
function viewOf(memory, View) {
  let view = null;
  return () => {
    const buffer = memory().buffer;
    if (view?.buffer !== buffer) view = new View(buffer);
    return view;
  };
}
function iovecs(memory, view, iovs, count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push(new Uint8Array(memory, view.getUint32(iovs + i * 8, true), view.getUint32(iovs + i * 8 + 4, true)));
  }
  return out;
}
var viewsOf = (memory) => ({ u8: viewOf(memory, Uint8Array), dv: viewOf(memory, DataView) });

// packages/server/src/migrate.ts
import { DOQB } from "workers-qb";
function addMissingColumns(sql2, { table, columns }) {
  const have = new Set(
    sql2.exec(`PRAGMA table_info(${table})`).toArray().map((c) => c.name)
  );
  if (!have.size) return;
  for (const [name, type] of columns) if (!have.has(name)) sql2.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
}
function migrate(storage, migrations, legacy) {
  storage.transactionSync(() => {
    if (legacy) addMissingColumns(storage.sql, legacy);
    new DOQB(storage.sql).migrations({
      migrations: migrations.map((m) => ({ name: m.name, sql: m.up })),
      tableName: "durability_migrations"
    }).apply();
  });
}

// packages/server/src/wasm-shard/vfs/migrations.ts
var vfsMigrations = [
  {
    name: "vfs_0001_tables",
    up: `CREATE TABLE IF NOT EXISTS vfs_node (path TEXT PRIMARY KEY, is_dir INTEGER NOT NULL, size INTEGER NOT NULL, chunks TEXT);
CREATE TABLE IF NOT EXISTS vfs_chunk (path TEXT NOT NULL, seq INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (path, seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS vfs_trash (key TEXT PRIMARY KEY);`,
    down: "SELECT 1;"
  }
];
var vfsLegacy = { table: "vfs_node", columns: [["chunks", "TEXT"]] };

// packages/server/src/shared.ts
var encoder = new TextEncoder();
var decoder = new TextDecoder();
var noop = () => {
};
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var messageOf = (cause) => cause instanceof Error ? cause.message : String(cause);
function withTimeout(work, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took over ${ms / 1e3} s`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
var within = (work, ms) => withTimeout(work, ms, "work").then(
  () => true,
  () => false
);

// packages/server/src/protocol/resp.ts
var CR = 13;
var LF = 10;
var CRLF = encoder.encode("\r\n");
function lineEnd(b, i, end) {
  for (let j = i; j + 1 < end; j++) if (b[j] === CR && b[j + 1] === LF) return j;
  return -1;
}
function num(b, from, to) {
  let n = 0;
  let neg = false;
  let i = from;
  if (b[i] === 45) {
    neg = true;
    i++;
  }
  for (; i < to; i++) n = n * 10 + (b[i] - 48);
  return neg ? -n : n;
}
function frameEnd(b, i, end, resume = null) {
  if (i >= end) return -1;
  const t = b[i];
  const le = lineEnd(b, i + 1, end);
  if (le < 0) return -1;
  switch (t) {
    case 43:
    case 45:
    case 58:
    case 95:
    case 35:
    case 44:
    case 40:
      return le + 2;
    case 36:
    case 33:
    case 61: {
      const n = num(b, i + 1, le);
      if (n < 0) return le + 2;
      const e = le + 2 + n + 2;
      return e <= end ? e : -1;
    }
    case 42:
    case 126:
    case 62:
    case 37:
    case 124: {
      let n = num(b, i + 1, le);
      if (n < 0) return le + 2;
      if (t === 37 || t === 124) n *= 2;
      if (t === 124) resume = null;
      let k = 0;
      let j = le + 2;
      if (resume?.k && resume.rel !== void 0) {
        k = resume.k;
        j = i + resume.rel;
      }
      for (; k < n; k++) {
        const e = frameEnd(b, j, end);
        if (e < 0) {
          if (resume) {
            resume.k = k;
            resume.rel = j - i;
          }
          return -1;
        }
        j = e;
      }
      if (resume) resume.k = 0;
      return t === 124 ? frameEnd(b, j, end) : j;
    }
    default:
      throw new Error(`RESP protocol error: unexpected byte ${t} at ${i}`);
  }
}
var toBytes = (x) => x instanceof Uint8Array ? x : encoder.encode(String(x));
function command(args) {
  const parts = [encoder.encode(`*${args.length}\r
`)];
  for (const a of args) {
    const b = toBytes(a);
    parts.push(encoder.encode(`$${b.length}\r
`), b, CRLF);
  }
  return concat(parts);
}
function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
var latin1 = Function.prototype.apply.bind(String.fromCharCode);
var EMPTY = new Uint8Array(0);
var TYPE = { simple: 43, error: 45, integer: 58, bulk: 36, push: 62 };
var HELLO3 = command(["HELLO", "3"]);

// packages/server/src/wasm-shard/vfs/chunks.ts
function rowAt(rows, pos) {
  let lo = 0;
  let hi = rows.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    if (rows[mid].start <= pos) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}
function indexRows(list) {
  let start = 0;
  return list.map(({ seq: seq2, len }) => {
    const row = { seq: seq2, start, len };
    start += len;
    return row;
  });
}

// packages/server/src/wasm-shard/vfs/listing.ts
var Listing = class {
  #statements;
  #entries = null;
  #files = /* @__PURE__ */ new Map();
  // by chunk key
  constructor(statements) {
    this.#statements = statements;
  }
  entries() {
    if (!this.#entries) {
      this.#entries = [];
      for (const row of this.#statements.listing.all()) {
        const entry = { path: row.path, is_dir: row.isDir, size: row.size, rows: row.rows };
        this.#entries.push(entry);
        if (!row.isDir) this.#files.set(row.key, entry);
      }
    }
    return this.#entries.map((e) => ({ ...e }));
  }
  grew(key2, bytes2, rows) {
    const entry = this.#files.get(key2);
    if (entry) {
      entry.size += bytes2;
      entry.rows += rows;
    }
  }
  reset() {
    this.#entries = null;
    this.#files.clear();
  }
};

// packages/server/src/wasm-shard/vfs/statements.ts
import { and, asc, desc, eq, gte, like, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

// packages/server/src/wasm-shard/vfs/schema.ts
import { customType, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
var bytes = customType({
  dataType: () => "blob",
  fromDriver: (value) => new Uint8Array(value)
});
var vfsNode = sqliteTable("vfs_node", {
  path: text("path").primaryKey(),
  isDir: integer("is_dir").notNull(),
  size: integer("size").notNull(),
  chunks: text("chunks")
});
var vfsChunk = sqliteTable(
  "vfs_chunk",
  {
    path: text("path").notNull(),
    seq: integer("seq").notNull(),
    data: bytes("data").notNull()
  },
  (table) => [primaryKey({ columns: [table.path, table.seq] })]
);
var vfsTrash = sqliteTable("vfs_trash", { key: text("key").primaryKey() });

// packages/server/src/wasm-shard/vfs/statements.ts
var key = sql.placeholder("key");
var seq = sql.placeholder("seq");
var path = sql.placeholder("path");
var fileKey = sql`coalesce(${vfsNode.chunks}, ${vfsNode.path})`;
var fileSize = sql`coalesce((SELECT sum(length(${vfsChunk.data})) FROM ${vfsChunk} WHERE ${vfsChunk.path} = ${fileKey}), 0)`;
var fileRows = sql`(SELECT count(*) FROM ${vfsChunk} WHERE ${vfsChunk.path} = ${fileKey})`;
var length = sql`length(${vfsChunk.data})`;
function counting(storage, stats) {
  const client = {
    sql: {
      exec: (query, ...bindings) => {
        const cursor = storage.sql.exec(query, ...bindings);
        stats.rowsWritten += cursor.rowsWritten;
        return cursor;
      }
    },
    transactionSync: (closure) => storage.transactionSync(closure)
  };
  return client;
}
function prepareStatements(storage, stats) {
  const db = drizzle(counting(storage, stats));
  const ofKey = eq(vfsChunk.path, key);
  const chunkAt = and(ofKey, eq(vfsChunk.seq, seq));
  const rowLengths = () => db.select({ seq: vfsChunk.seq, len: length }).from(vfsChunk).where(ofKey);
  return {
    updateChunk: db.update(vfsChunk).set({ data: sql`${sql.placeholder("data")}` }).where(chunkAt).prepare(),
    insertChunk: db.insert(vfsChunk).values({ path: key, seq, data: sql.placeholder("data") }).prepare(),
    readChunk: db.select({ data: vfsChunk.data }).from(vfsChunk).where(chunkAt).limit(1).prepare(),
    chunkRows: rowLengths().orderBy(asc(vfsChunk.seq)).prepare(),
    lastChunk: db.select({ seq: vfsChunk.seq, data: vfsChunk.data }).from(vfsChunk).where(ofKey).orderBy(desc(vfsChunk.seq)).limit(1).prepare(),
    lastSeq: db.select({ seq: sql`max(${vfsChunk.seq})` }).from(vfsChunk).where(ofKey).limit(1).prepare(),
    deleteChunks: db.delete(vfsChunk).where(ofKey).prepare(),
    node: db.select({ isDir: vfsNode.isDir, key: fileKey, size: fileSize }).from(vfsNode).where(eq(vfsNode.path, path)).limit(1).prepare(),
    insertFile: db.insert(vfsNode).values({ path, isDir: 0, size: 0, chunks: key }).prepare(),
    insertDir: db.insert(vfsNode).values({ path, isDir: 1, size: 0 }).prepare(),
    deleteNode: db.delete(vfsNode).where(eq(vfsNode.path, path)).prepare(),
    renameNode: db.update(vfsNode).set({ path: sql`${sql.placeholder("to")}`, chunks: sql`coalesce(${vfsNode.chunks}, ${path})` }).where(eq(vfsNode.path, path)).prepare(),
    children: db.select({ path: vfsNode.path, isDir: vfsNode.isDir }).from(vfsNode).where(like(vfsNode.path, sql.placeholder("pattern"))).orderBy(asc(vfsNode.path)).prepare(),
    listing: db.select({ path: vfsNode.path, isDir: vfsNode.isDir, key: fileKey, size: fileSize, rows: fileRows }).from(vfsNode).orderBy(asc(vfsNode.path)).prepare(),
    trash: db.insert(vfsTrash).values({ key }).onConflictDoNothing().prepare(),
    firstTrash: db.select({ key: vfsTrash.key }).from(vfsTrash).limit(1).prepare(),
    untrash: db.delete(vfsTrash).where(eq(vfsTrash.key, key)).prepare(),
    trashRows: rowLengths().orderBy(desc(vfsChunk.seq)).limit(VFS_SWEEP_ROWS).prepare(),
    deleteChunksFrom: db.delete(vfsChunk).where(and(ofKey, gte(vfsChunk.seq, seq))).prepare()
  };
}

// packages/server/src/wasm-shard/vfs/store.ts
var DELETED = "\0deleted:";
var isDeleted = (n) => n.path.startsWith(DELETED);
var VfsStore = class {
  #q;
  #stats;
  #trashed;
  #nodes = /* @__PURE__ */ new Map();
  #listing;
  constructor(storage, stats, trashed) {
    this.#stats = stats;
    this.#trashed = trashed;
    this.#q = prepareStatements(storage, stats);
    this.#listing = new Listing(this.#q);
  }
  row(path2) {
    return this.#q.node.get({ path: path2 });
  }
  cached(path2) {
    return this.#nodes.get(path2);
  }
  node(path2) {
    const cached = this.#nodes.get(path2);
    if (cached) return cached;
    const row = this.row(path2);
    if (!row || row.isDir) return null;
    const last = this.#q.lastSeq.get({ key: row.key })?.seq ?? -1;
    return this.#cache(path2, row.key, row.size, last + 1, void 0);
  }
  create(path2) {
    const key2 = `#${crypto.randomUUID()}`;
    this.#q.insertFile.run({ path: path2, key: key2 });
    this.#listing.reset();
    return this.#cache(path2, key2, 0, 0, null);
  }
  #cache(path2, key2, size, nextSeq, tail) {
    const n = { path: path2, key: key2, size, nextSeq, pending: [], pendingLen: 0, rows: null, cache: null, tail };
    this.#nodes.set(path2, n);
    return n;
  }
  nodes() {
    return this.#nodes.values();
  }
  // The node now owns `bytes`.
  append(n, bytes2, writeThrough) {
    n.pending.push(bytes2);
    n.pendingLen += bytes2.length;
    n.size += bytes2.length;
    if (writeThrough || n.pendingLen >= VFS_CHUNK) this.flush(n);
  }
  flush(n) {
    if (!n.pendingLen) return;
    if (n.tail === void 0) n.tail = this.#lastTail(n.key);
    const tail = n.tail;
    if (tail && tail.data.length + n.pendingLen <= VFS_TAIL) {
      const data = concat([tail.data, ...n.pending]);
      this.#q.updateChunk.run({ data, key: n.key, seq: tail.seq });
      tail.data = data;
      const last = n.rows?.at(-1);
      if (last?.seq === tail.seq) last.len = data.length;
      else n.rows = null;
      if (n.cache?.seq === tail.seq) n.cache = tail;
      this.#listing.grew(n.key, n.pendingLen, 0);
    } else {
      const all = n.pending.length === 1 ? n.pending[0] : concat(n.pending);
      for (let i = 0; i < all.length; i += VFS_CHUNK) {
        const part = all.subarray(i, i + VFS_CHUNK);
        const seq2 = n.nextSeq++;
        this.#q.insertChunk.run({ key: n.key, seq: seq2, data: part });
        n.tail = part.length < VFS_TAIL ? { seq: seq2, data: part.slice() } : null;
        const last = n.rows?.at(-1);
        n.rows?.push({ seq: seq2, start: last ? last.start + last.len : 0, len: part.length });
        this.#listing.grew(n.key, part.length, 1);
      }
    }
    this.#stats.writes++;
    this.#stats.writeBytes += n.pendingLen;
    n.pending.length = 0;
    n.pendingLen = 0;
  }
  #lastTail(key2) {
    const last = this.#q.lastChunk.get({ key: key2 });
    return last && last.data.length < VFS_TAIL ? last : null;
  }
  readAt(n, pos, dst) {
    const rows = this.#rows(n);
    let done = 0;
    for (let i = rowAt(rows, pos); i >= 0 && i < rows.length && done < dst.length; i++) {
      const r = rows[i];
      const from = pos + done - r.start;
      if (from < 0 || from >= r.len) continue;
      if (n.cache?.seq !== r.seq) {
        const chunk = this.#q.readChunk.get({ key: n.key, seq: r.seq });
        if (!chunk) throw new Error(`vfs: chunk ${r.seq} of ${n.path} is missing`);
        n.cache = { seq: r.seq, data: chunk.data };
      }
      const take = Math.min(r.len - from, dst.length - done);
      dst.set(n.cache.data.subarray(from, from + take), done);
      done += take;
    }
    this.#stats.reads++;
    this.#stats.readBytes += done;
    return done;
  }
  #rows(n) {
    this.flush(n);
    n.rows ??= indexRows(this.#q.chunkRows.all({ key: n.key }));
    return n.rows;
  }
  rewrite(n, bytes2) {
    this.#q.deleteChunks.run({ key: n.key });
    Object.assign(n, { nextSeq: 0, size: 0, pendingLen: 0, rows: null, cache: null, tail: null });
    n.pending.length = 0;
    this.#listing.reset();
    this.append(n, bytes2, true);
  }
  truncate(n, size) {
    if (isDeleted(n)) return;
    this.flush(n);
    if (size > n.size) this.append(n, new Uint8Array(size - n.size), true);
    else if (size < n.size) {
      const keep = new Uint8Array(size);
      this.readAt(n, 0, keep);
      this.rewrite(n, keep);
    }
  }
  mkdir(path2) {
    this.#q.insertDir.run({ path: path2 });
    this.#listing.reset();
  }
  unlink(path2) {
    const n = this.#nodes.get(path2);
    const key2 = n ? n.key : this.row(path2)?.key;
    if (n) {
      n.pending.length = 0;
      n.pendingLen = 0;
      this.#nodes.delete(path2);
      n.path = DELETED + path2;
    }
    if (key2 !== void 0) {
      this.#q.trash.run({ key: key2 });
      this.#trashed();
    }
    this.#q.deleteNode.run({ path: path2 });
    this.#listing.reset();
  }
  rename(from, to) {
    const n = this.#nodes.get(from);
    if (n) this.flush(n);
    this.unlink(to);
    this.#q.renameNode.run({ to, path: from });
    if (n) {
      this.#nodes.delete(from);
      n.path = to;
      this.#nodes.set(to, n);
    }
  }
  children(prefix) {
    return this.#q.children.all({ pattern: prefix + "%" }).filter((r) => !r.path.slice(prefix.length).includes("/"));
  }
  sweep(bytes2) {
    const trash = this.#q.firstTrash.get();
    if (!trash) return false;
    let from = null;
    let sum = 0;
    for (const r of this.#q.trashRows.all({ key: trash.key })) {
      from = r.seq;
      if ((sum += r.len) >= bytes2) break;
    }
    if (from === null) this.#q.untrash.run({ key: trash.key });
    else this.#q.deleteChunksFrom.run({ key: trash.key, seq: from });
    return true;
  }
  listing() {
    return this.#listing.entries();
  }
};

// packages/server/src/wasm-shard/vfs/wasi-abi.ts
var PREOPEN_FD = 3;
var PREOPEN_NAME = "/data";
var E = { OK: 0, BADF: 8, EXIST: 20, INVAL: 28, ISDIR: 31, NOENT: 44, NOSYS: 52, NOTDIR: 54 };
var FILETYPE = { CHAR: 2, DIR: 3, FILE: 4 };
var OFLAG = { CREAT: 1, DIRECTORY: 2, EXCL: 4, TRUNC: 8 };
var FD_APPEND = 1;
function writeFilestat(dv, ptr, filetype, size) {
  for (let i = 0; i < 64; i += 8) dv.setBigUint64(ptr + i, 0n, true);
  dv.setUint8(ptr + 16, filetype);
  dv.setBigUint64(ptr + 24, 1n, true);
  dv.setBigUint64(ptr + 32, BigInt(size), true);
  const now = BigInt(Date.now()) * 1000000n;
  dv.setBigUint64(ptr + 40, now, true);
  dv.setBigUint64(ptr + 48, now, true);
  dv.setBigUint64(ptr + 56, now, true);
}
var FdTable = class {
  #open = /* @__PURE__ */ new Map();
  // The lowest free fd, as POSIX does: file fds must stay below sock_shim's pipes (3072) and host sockets (4096).
  add(entry) {
    let fd = PREOPEN_FD + 1;
    while (this.#open.has(fd)) fd++;
    this.#open.set(fd, entry);
    return fd;
  }
  get(fd) {
    return this.#open.get(fd);
  }
  file(fd) {
    const entry = this.#open.get(fd);
    return entry?.dir === false ? entry : void 0;
  }
  delete(fd) {
    this.#open.delete(fd);
  }
  set(fd, entry) {
    this.#open.set(fd, entry);
  }
};

// packages/server/src/wasm-shard/vfs/wasi-fds.ts
var PREOPEN = encoder.encode(PREOPEN_NAME);
function fdImports(fds, store, { u8, dv }) {
  return {
    fd_prestat_get: (fd, ptr) => {
      if (fd !== PREOPEN_FD) return E.BADF;
      dv().setUint8(ptr, 0);
      dv().setUint32(ptr + 4, PREOPEN.length, true);
      return E.OK;
    },
    fd_prestat_dir_name: (fd, ptr, len) => {
      if (fd !== PREOPEN_FD) return E.BADF;
      u8().set(PREOPEN.subarray(0, len), ptr);
      return E.OK;
    },
    fd_close: (fd) => {
      const f = fds.get(fd);
      if (!f) return fd <= 2 ? E.OK : E.BADF;
      if (!f.dir) store.flush(f.node);
      fds.delete(fd);
      return E.OK;
    },
    fd_sync: (fd) => {
      const f = fds.file(fd);
      if (f) store.flush(f.node);
      return E.OK;
    },
    fd_read: (fd, iovs, count, nreadPtr) => {
      const f = fds.file(fd);
      if (!f) return E.BADF;
      let total = 0;
      for (const buffer of iovecs(u8().buffer, dv(), iovs, count)) {
        const n = store.readAt(f.node, f.pos, buffer);
        f.pos += n;
        total += n;
        if (n < buffer.length) break;
      }
      dv().setUint32(nreadPtr, total, true);
      return E.OK;
    },
    fd_seek: (fd, offset, whence, outPtr) => {
      const f = fds.file(fd);
      if (!f) return E.BADF;
      const pos = (whence === 0 ? 0 : whence === 1 ? f.pos : f.node.size) + Number(offset);
      if (pos < 0) return E.INVAL;
      f.pos = pos;
      dv().setBigUint64(outPtr, BigInt(pos), true);
      return E.OK;
    },
    fd_filestat_get: (fd, ptr) => {
      if (fd <= 2) writeFilestat(dv(), ptr, FILETYPE.CHAR, 0);
      else if (fd === PREOPEN_FD) writeFilestat(dv(), ptr, FILETYPE.DIR, 0);
      else {
        const f = fds.get(fd);
        if (!f) return E.BADF;
        if (f.dir) writeFilestat(dv(), ptr, FILETYPE.DIR, 0);
        else writeFilestat(dv(), ptr, FILETYPE.FILE, f.node.size);
      }
      return E.OK;
    },
    fd_filestat_set_size: (fd, size) => {
      const f = fds.file(fd);
      if (!f) return E.BADF;
      store.truncate(f.node, Number(size));
      return E.OK;
    },
    fd_fdstat_get: (fd, ptr) => {
      const view = dv();
      u8().fill(0, ptr, ptr + 24);
      let filetype = FILETYPE.CHAR;
      if (fd === PREOPEN_FD) filetype = FILETYPE.DIR;
      else if (fd > 2) {
        const f = fds.get(fd);
        if (!f) return E.BADF;
        filetype = f.dir ? FILETYPE.DIR : FILETYPE.FILE;
        if (!f.dir && f.append) view.setUint16(ptr + 2, FD_APPEND, true);
      }
      view.setUint8(ptr, filetype);
      view.setBigUint64(ptr + 8, 0xffffffffffffffffn, true);
      view.setBigUint64(ptr + 16, 0xffffffffffffffffn, true);
      return E.OK;
    },
    fd_fdstat_set_flags: (fd, flags) => {
      const f = fds.file(fd);
      if (f) f.append = (flags & FD_APPEND) !== 0;
      return E.OK;
    },
    fd_readdir: (fd, buf, bufLen, cookie, usedPtr) => {
      const f = fds.get(fd);
      const dir = fd === PREOPEN_FD ? "" : f?.dir ? f.path : null;
      if (dir === null) return E.BADF;
      const prefix = dir ? dir + "/" : "";
      const names = store.children(prefix);
      const memory = u8();
      let used = 0;
      for (let i = Number(cookie); i < names.length && used < bufLen; i++) {
        const name = encoder.encode(names[i].path.slice(prefix.length));
        const entry = new Uint8Array(24 + name.length);
        const view = new DataView(entry.buffer);
        view.setBigUint64(0, BigInt(i + 1), true);
        view.setBigUint64(8, BigInt(i + 1), true);
        view.setUint32(16, name.length, true);
        view.setUint8(20, names[i].isDir ? FILETYPE.DIR : FILETYPE.FILE);
        entry.set(name, 24);
        const take = Math.min(entry.length, bufLen - used);
        memory.set(entry.subarray(0, take), buf + used);
        used += take;
      }
      dv().setUint32(usedPtr, used, true);
      return E.OK;
    },
    fd_renumber: (from, to) => {
      const f = fds.get(from);
      if (!f) return E.BADF;
      fds.delete(from);
      fds.set(to, f);
      return E.OK;
    }
  };
}

// packages/server/src/wasm-shard/vfs/wasi-paths.ts
var parentOf = (path2) => path2.includes("/") ? path2.slice(0, path2.lastIndexOf("/")) : "";
function resolvePath(dir, path2) {
  const parts = dir ? dir.split("/") : [];
  for (const p of path2.split("/")) {
    if (p === "" || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  return parts.join("/");
}
function pathImports(fds, store, { u8, dv }) {
  const resolve = (dirfd, ptr, len) => {
    let dir = "";
    if (dirfd !== PREOPEN_FD) {
      const f = fds.get(dirfd);
      if (!f?.dir) return null;
      dir = f.path;
    }
    return resolvePath(dir, decoder.decode(u8().subarray(ptr, ptr + len)));
  };
  const onPath = (f) => (dirfd, ptr, len) => {
    const path2 = resolve(dirfd, ptr, len);
    return path2 === null ? E.BADF : f(path2);
  };
  return {
    path_open: (dirfd, _dirflags, pathPtr, pathLen, oflags, _rightsBase, _rightsInheriting, fdflags, fdOut) => {
      const path2 = resolve(dirfd, pathPtr, pathLen);
      if (path2 === null) return E.BADF;
      const row = path2 === "" ? { isDir: 1 } : store.row(path2);
      if (row?.isDir) {
        if (oflags & (OFLAG.CREAT | OFLAG.TRUNC) && !(oflags & OFLAG.DIRECTORY)) return E.ISDIR;
        dv().setUint32(fdOut, fds.add({ dir: true, path: path2 }), true);
        return E.OK;
      }
      if (oflags & OFLAG.DIRECTORY) return row ? E.NOTDIR : E.NOENT;
      if (row && oflags & OFLAG.CREAT && oflags & OFLAG.EXCL) return E.EXIST;
      if (!row) {
        if (!(oflags & OFLAG.CREAT)) return E.NOENT;
        const parent = parentOf(path2);
        if (parent && !store.row(parent)?.isDir) return E.NOENT;
      }
      const node = row ? store.node(path2) : store.create(path2);
      if (!node) return E.NOENT;
      if (oflags & OFLAG.TRUNC && node.size) store.truncate(node, 0);
      dv().setUint32(fdOut, fds.add({ dir: false, node, pos: 0, append: (fdflags & FD_APPEND) !== 0 }), true);
      return E.OK;
    },
    path_filestat_get: (dirfd, _flags, pathPtr, pathLen, ptr) => {
      const path2 = resolve(dirfd, pathPtr, pathLen);
      if (path2 === null) return E.BADF;
      if (path2 === "") {
        writeFilestat(dv(), ptr, FILETYPE.DIR, 0);
        return E.OK;
      }
      const cached = store.cached(path2);
      const row = cached ? { isDir: 0, size: cached.size } : store.row(path2);
      if (!row) return E.NOENT;
      writeFilestat(dv(), ptr, row.isDir ? FILETYPE.DIR : FILETYPE.FILE, row.size);
      return E.OK;
    },
    path_create_directory: onPath((path2) => {
      if (path2 === "" || store.row(path2)) return E.EXIST;
      store.mkdir(path2);
      return E.OK;
    }),
    path_rename: (oldDir, oldPtr, oldLen, newDir, newPtr, newLen) => {
      const from = resolve(oldDir, oldPtr, oldLen);
      const to = resolve(newDir, newPtr, newLen);
      if (from === null || to === null) return E.BADF;
      if (!store.row(from)) return E.NOENT;
      if (from !== to) store.rename(from, to);
      return E.OK;
    },
    path_unlink_file: onPath((path2) => {
      const row = store.row(path2);
      if (!row) return E.NOENT;
      if (row.isDir) return E.ISDIR;
      store.unlink(path2);
      return E.OK;
    })
  };
}

// packages/server/src/wasm-shard/vfs/vfs.ts
var noMemory = () => {
  throw new Error("this Vfs runs no wasm");
};
var Vfs = class {
  stats = { writes: 0, writeBytes: 0, reads: 0, readBytes: 0, rowsWritten: 0 };
  onAppend = null;
  onTrash = null;
  #store;
  #fds = new FdTable();
  #views;
  constructor(storage, views = viewsOf(noMemory)) {
    migrate(storage, vfsMigrations, vfsLegacy);
    this.#store = new VfsStore(storage, this.stats, () => this.onTrash?.());
    this.#views = views;
  }
  imports() {
    return { ...fdImports(this.#fds, this.#store, this.#views), ...pathImports(this.#fds, this.#store, this.#views) };
  }
  // null: `fd` is stdio.
  write(fd, chunks) {
    const f = this.#fds.get(fd);
    if (!f) return null;
    if (f.dir) return E.BADF;
    const n = f.node;
    if (isDeleted(n)) return E.OK;
    let total = 0;
    for (const c of chunks) total += c.length;
    const pos = f.append ? n.size : f.pos;
    if (pos !== n.size) {
      const all = new Uint8Array(Math.max(n.size, pos + total));
      this.#store.readAt(n, 0, all.subarray(0, n.size));
      all.set(concat(chunks), pos);
      this.#store.rewrite(n, all);
    } else {
      const bytes2 = chunks.length === 1 ? chunks[0].slice() : concat(chunks);
      this.#store.append(n, bytes2, f.append);
      if (this.onAppend && n.path.endsWith(".incr.aof")) this.onAppend(bytes2);
    }
    f.pos = pos + total;
    return E.OK;
  }
  read(path2, pos, len) {
    const n = this.#store.node(path2);
    if (!n) return null;
    const dst = new Uint8Array(Math.max(0, Math.min(len, n.size - pos)));
    this.#store.readAt(n, pos, dst);
    return dst;
  }
  size(path2) {
    return this.#store.node(path2)?.size ?? null;
  }
  sweep(bytes2) {
    return this.#store.sweep(bytes2);
  }
  append(path2, bytes2) {
    let n = this.#store.node(path2);
    if (!n) {
      const dir = parentOf(path2);
      if (dir && !this.#store.row(dir)) this.#store.mkdir(dir);
      n = this.#store.create(path2);
    }
    this.#store.append(n, bytes2.slice(), false);
  }
  flush() {
    for (const n of this.#store.nodes()) this.#store.flush(n);
  }
  remove(path2) {
    if (this.#store.row(path2)) this.#store.unlink(path2);
  }
  listing() {
    return this.#store.listing();
  }
};

// packages/server/src/wasm-shard/host/aof-rewrite.ts
function aofRewrite(deps) {
  const { state } = deps;
  return (ptr, len, rdb, generation) => {
    const tmp = deps.text(ptr, len);
    const job = state.rewriting ? null : state.onRewrite?.(tmp, rdb === 1);
    if (!job) return 0;
    state.rewriting = finishRewrite(deps, job, tmp, generation);
    return 1;
  };
}
async function finishRewrite(deps, job, tmp, generation) {
  await Promise.resolve();
  let ok = false;
  try {
    ok = await job();
  } catch (e) {
    deps.log(`rewrite: ${e instanceof Error ? e.stack : String(e)}`);
  }
  try {
    const t = Date.now();
    if (!deps.finish(ok, generation)) deps.remove(tmp);
    await deps.sync?.();
    deps.state.rewriteDoneMs = Date.now() - t;
  } catch (e) {
    deps.log(`rewrite finish: ${e instanceof Error ? e.stack : String(e)}`);
  } finally {
    deps.state.rewriting = null;
    deps.schedule();
  }
}

// packages/server/src/wasm-shard/host/config.ts
var CLIENT_HIGH_WATER = 256 << 10;
var CLIENT_LOW_WATER = 64 << 10;
var SHARD_HIGH_WATER = 16 << 20;
var SHARD_LOW_WATER = 8 << 20;
var SHARD_COMMITS = 2;
var POOL_MAX = 64;
var DRAIN_WAIT_MS = 5e3;

// packages/server/src/wasm-shard/host/gauge.ts
var Gauge = class {
  count = 0;
  #waiters = [];
  up() {
    this.count++;
  }
  down() {
    if (--this.count) return;
    for (const wake of this.#waiters.splice(0)) wake();
  }
  async zero() {
    while (this.count) await new Promise((resolve) => this.#waiters.push(resolve));
  }
};

// packages/server/src/wasm-shard/host/internal.ts
var QUIT = command(["QUIT"]);
var WRITTEN = Promise.resolve();
function received(c, bytes2) {
  if (c.len + bytes2.length > c.out.length) {
    if (!c.len) c.out = bytes2;
    else {
      const out = new Uint8Array(Math.max(c.out.length * 2, c.len + bytes2.length));
      out.set(c.out.subarray(0, c.len));
      out.set(bytes2, c.len);
      c.out = out;
    }
  } else c.out.set(bytes2, c.len);
  c.len += bytes2.length;
  for (let e; c.frames < c.want && (e = frameEnd(c.out, c.pos, c.len, c.resume)) >= 0; c.pos = e) {
    if (c.out[c.pos] !== TYPE.push) c.frames++;
  }
}
function reset(c, want) {
  c.out = EMPTY;
  c.len = 0;
  c.pos = 0;
  c.frames = 0;
  c.want = want;
  c.resume.k = 0;
}
var InternalClients = class {
  batches = new Gauge();
  #pool = { 2: [], 3: [] };
  #sockets;
  #loop;
  constructor(sockets, loop) {
    this.#sockets = sockets;
    this.#loop = loop;
  }
  get pooled() {
    return this.#pool[2].length + this.#pool[3].length;
  }
  async execBatch(bytes2, count, proto) {
    const c = this.#pool[proto].pop() ?? await this.#client(proto);
    const out = await this.#batch(c, bytes2, count);
    if (c.alive && this.#pool[proto].length < POOL_MAX) this.#pool[proto].push(c);
    else if (c.alive) {
      c.alive = false;
      c.socket.chunks.push(QUIT);
      this.#loop.schedule();
    }
    return out;
  }
  async #client(proto) {
    const writer = {
      write: (bytes2) => {
        received(c, bytes2);
        return WRITTEN;
      }
    };
    const c = {
      alive: true,
      socket: this.#sockets.add(writer, true),
      out: EMPTY,
      len: 0,
      pos: 0,
      frames: 0,
      want: 0,
      resume: { k: 0, rel: 0 }
    };
    void c.socket.closed.promise.then(() => {
      c.alive = false;
    });
    if (proto === 3) await this.#batch(c, HELLO3, 1);
    return c;
  }
  async #batch(c, bytes2, count) {
    this.batches.up();
    try {
      reset(c, count);
      c.socket.chunks.push(bytes2);
      await this.#loop.stepUntil(() => c.frames >= c.want || !c.alive);
      const replies = c.out.subarray(0, c.pos);
      reset(c, 0);
      return replies;
    } finally {
      this.batches.down();
    }
  }
};

// packages/server/src/wasm-shard/host/loop.ts
var Loop = class {
  commits = new Gauge();
  #vk;
  #sockets;
  #vfs;
  #sync;
  #fatal;
  #log;
  #hzMs;
  #broken = null;
  #queued = false;
  #timer = null;
  #lastTick = 0;
  constructor(vk, sockets, vfs, sync, fatal, log) {
    this.#vk = vk;
    this.#sockets = sockets;
    this.#vfs = vfs;
    this.#sync = sync;
    this.#fatal = fatal;
    this.#log = log;
    this.#hzMs = Math.max(20, vk.rk_next_timeout_ms() || 100);
  }
  get cronRunning() {
    return this.#timer !== null;
  }
  step() {
    if (this.#broken) throw this.#broken;
    try {
      this.#vk.rk_tick();
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      this.#broken = error;
      this.#log(`rk_tick threw: ${error.stack}`);
      this.#fatal?.(error);
      throw error;
    }
  }
  schedule() {
    if (this.#queued) return;
    this.#queued = true;
    if (this.commits.count < SHARD_COMMITS) queueMicrotask(() => this.#wake());
  }
  // Group commit: the output gate holds a commit's replies anyway, so input that arrives meanwhile waits for it.
  #wake() {
    this.#queued = false;
    const writes = this.#vfs.writes;
    this.step();
    if (this.#sync && this.#vfs.writes !== writes) {
      this.commits.up();
      this.#sync().catch((e) => this.#log(`sync failed: ${e.stack}`)).finally(() => {
        this.commits.down();
        if (this.#queued) this.#wake();
      });
    }
  }
  // serverCron runs only while clients are connected, so an idle object can be evicted; an alarm would wake it.
  updateTimer() {
    const clients = this.#sockets.clients().length > 0;
    if (clients && !this.#timer) this.#timer = setInterval(() => this.step(), this.#hzMs);
    else if (!clients && this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }
  async stepUntil(done) {
    for (let i = 0; i < 6 && !done(); i++) this.step();
    while (!done()) {
      await sleep(1);
      const now = Date.now();
      if (now !== this.#lastTick) {
        this.#lastTick = now;
        this.step();
      }
    }
  }
};

// packages/server/src/wasm-shard/host/serve.ts
async function serve(sockets, loop, sink, socket, greeting, quiet, farewell) {
  const writer = socket.writable.getWriter();
  if (greeting) writer.write(encoder.encode(greeting)).catch(noop);
  const s = sockets.add(writer, false);
  loop.updateTimer();
  loop.schedule();
  readInput(sockets, loop, sink, s, socket.readable.getReader(), quiet).catch(() => {
    s.eof = true;
    loop.schedule();
  });
  await s.closed.promise;
  if (sockets.draining && farewell) await writer.write(encoder.encode(farewell)).catch(noop);
  await writer.close().catch(noop);
  s.finished.resolve();
}
async function readInput(sockets, loop, sink, s, reader, quiet) {
  for (; ; ) {
    while (!s.eof && !sockets.draining && (s.inflight > CLIENT_HIGH_WATER || sockets.total > SHARD_HIGH_WATER)) {
      await sockets.paused(s);
    }
    if (sockets.draining) return;
    const { value, done } = await reader.read();
    if (sockets.draining) return;
    if (done) break;
    s.chunks.push(value);
    if (!quiet) {
      sink.lastActive = Date.now();
      sink.onInput?.();
    }
    loop.schedule();
  }
  if (quiet) {
    s.chunks = [];
    s.off = 0;
  }
  s.eof = true;
  loop.schedule();
}
async function drain(sockets, loop, batches, sync) {
  sockets.draining = true;
  const clients = sockets.clients();
  for (const s of clients) {
    s.chunks = [];
    s.off = 0;
    s.wake?.();
  }
  sockets.wakeAll();
  await within(batches.zero(), DRAIN_WAIT_MS);
  for (let i = 0, writes = -1; i < 1e3 && writes !== sockets.writes; i++) {
    writes = sockets.writes;
    loop.step();
  }
  await loop.commits.zero();
  await sync?.();
  for (const s of clients) s.eof = true;
  for (let i = 0; i < 4; i++) loop.step();
  const finished = Promise.all(clients.map((s) => s.finished.promise)).then(noop);
  return { clients: clients.length, closed: await within(finished, DRAIN_WAIT_MS) };
}

// packages/server/src/wasm-shard/host/sockets.ts
var FD_BASE = 4096;
var AE_READABLE = 1;
var AE_WRITABLE = 2;
var Sockets = class {
  open = /* @__PURE__ */ new Map();
  #accepting = [];
  #listenFd = -1;
  #nextFd = FD_BASE;
  #free = [];
  // closed fds, reused first: Valkey rejects fds past its setsize
  total = 0;
  // unacknowledged reply bytes across all clients, plus held bytes
  writes = 0;
  draining = false;
  #stalled = /* @__PURE__ */ new Set();
  #allocate() {
    return this.#free.pop() ?? this.#nextFd++;
  }
  add(writer, internal) {
    const socket = {
      fd: this.#allocate(),
      chunks: [],
      off: 0,
      eof: false,
      writer,
      internal,
      inflight: 0,
      wake: null,
      closed: Promise.withResolvers(),
      finished: Promise.withResolvers()
    };
    this.open.set(socket.fd, socket);
    this.#accepting.push(socket.fd);
    return socket;
  }
  clients() {
    return [...this.open.values()].filter((s) => !s.internal);
  }
  release(n) {
    this.total -= n;
    this.wake(null);
  }
  paused(socket) {
    return new Promise((resolve) => {
      if (this.total > SHARD_HIGH_WATER) this.#stalled.add(resolve);
      socket.wake = resolve;
    });
  }
  wake(socket) {
    if (socket?.wake && socket.inflight <= CLIENT_LOW_WATER && this.total <= SHARD_HIGH_WATER) {
      const wake = socket.wake;
      socket.wake = null;
      wake();
    }
    if (this.total <= SHARD_LOW_WATER && this.#stalled.size) this.wakeAll();
  }
  wakeAll() {
    const all = [...this.#stalled];
    this.#stalled.clear();
    for (const wake of all) wake();
  }
  #written(socket, len) {
    socket.inflight -= len;
    this.total -= len;
    this.wake(socket);
  }
  imports({ u8, dv }, events) {
    return {
      socket: () => this.#allocate(),
      listen: (fd) => (this.#listenFd = fd, 0),
      accept: (fd) => fd === this.#listenFd ? this.#accepting.shift() ?? -1 : -1,
      read: (fd, ptr, len) => {
        const s = this.open.get(fd);
        if (!s) return -1;
        if (!s.chunks.length) return s.eof ? 0 : -1;
        const memory = u8();
        let n = 0;
        while (n < len && s.chunks.length) {
          const head = s.chunks[0];
          const take = Math.min(head.length - s.off, len - n);
          memory.set(head.subarray(s.off, s.off + take), ptr + n);
          n += take;
          s.off += take;
          if (s.off === head.length) {
            s.chunks.shift();
            s.off = 0;
          }
        }
        return n;
      },
      write: (fd, ptr, len) => {
        const s = this.open.get(fd);
        if (!s || s.eof) return -1;
        this.writes++;
        s.inflight += len;
        this.total += len;
        s.writer.write(u8().slice(ptr, ptr + len)).then(
          () => this.#written(s, len),
          () => {
            s.eof = true;
            this.#written(s, len);
            events.schedule();
          }
        );
        return len;
      },
      close: (fd) => {
        const s = this.open.get(fd);
        if (!s) return;
        this.open.delete(fd);
        this.#free.push(fd);
        s.closed.resolve();
        events.closed();
      },
      poll: (interestPtr, count, firedPtr, max) => {
        const view = dv();
        let fired = 0;
        for (let i = 0; i < count && fired < max; i++) {
          const fd = view.getInt32(interestPtr + i * 8, true);
          const mask = view.getInt32(interestPtr + i * 8 + 4, true);
          let ready = 0;
          if (fd === this.#listenFd) {
            if (mask & AE_READABLE && this.#accepting.length) ready |= AE_READABLE;
          } else {
            const s = this.open.get(fd);
            if (s) {
              if (mask & AE_READABLE && (s.chunks.length || s.eof)) ready |= AE_READABLE;
              if (mask & AE_WRITABLE) ready |= AE_WRITABLE;
            }
          }
          if (ready) {
            view.setInt32(firedPtr + fired * 8, fd, true);
            view.setInt32(firedPtr + fired * 8 + 4, ready, true);
            fired++;
          }
        }
        return fired;
      }
    };
  }
};

// packages/server/src/wasm-shard/host/wasi.ts
var enosys = () => E.NOSYS;
function wasiImports({ u8, dv }, vfs, log) {
  const partial = ["", "", ""];
  let clockMs = -1;
  let clockNs = 0n;
  return {
    ...vfs.imports(),
    environ_sizes_get: (count, size) => {
      dv().setUint32(count, 0, true);
      dv().setUint32(size, 0, true);
      return 0;
    },
    environ_get: () => 0,
    clock_time_get: (_id, _precision, ptr) => {
      const ms = Date.now();
      if (ms !== clockMs) {
        clockMs = ms;
        clockNs = BigInt(ms) * 1000000n;
      }
      dv().setBigUint64(ptr, clockNs, true);
      return 0;
    },
    poll_oneoff: (_in, _out, _count, events) => {
      dv().setUint32(events, 0, true);
      return 0;
    },
    sched_yield: () => 0,
    proc_exit: (code) => {
      throw new Error(`valkey exited with code ${code}`);
    },
    fd_write: (fd, iovs, count, writtenPtr) => {
      const view = dv();
      const chunks = iovecs(u8().buffer, view, iovs, count);
      const rc = vfs.write(fd, chunks);
      if (rc === null) {
        if (fd !== 1 && fd !== 2) return E.BADF;
        let text2 = partial[fd];
        for (const c of chunks) text2 += decoder.decode(c);
        const lines = text2.split("\n");
        partial[fd] = lines.pop() ?? "";
        for (const line of lines) if (line) log(line);
      } else if (rc !== 0) return rc;
      let written = 0;
      for (const c of chunks) written += c.length;
      view.setUint32(writtenPtr, written, true);
      return 0;
    },
    sock_shutdown: enosys,
    path_link: enosys,
    path_readlink: enosys
  };
}

// packages/server/src/wasm-shard/host/wasm-host.ts
var wasm = WebAssembly;
var Tag = wasm.Tag;
var WasmHost = class {
  onRewrite = null;
  rewriting = null;
  rewriteDoneMs = null;
  lastActive = 0;
  // not moved by quiet sockets
  onInput = null;
  #vk;
  #vfs;
  #sockets = new Sockets();
  #loop;
  #internal;
  #sync;
  #log;
  #sweeping = false;
  constructor(module, storage, options = {}) {
    const { args = [], log = (line) => console.log("[valkey]", line), sync, fatal } = options;
    this.#sync = sync;
    this.#log = log;
    const views = viewsOf(() => this.#vk.memory);
    this.#vfs = new Vfs(storage, views);
    this.#vfs.onTrash = () => void this.#sweep();
    void this.#sweep();
    const host = {
      ...this.#sockets.imports(views, {
        schedule: () => this.#loop.schedule(),
        closed: () => this.#loop.updateTimer()
      }),
      aof_rewrite: aofRewrite({
        state: this,
        text: (ptr, len) => decoder.decode(views.u8().subarray(ptr, ptr + len)),
        finish: (ok, generation) => this.#vk.rk_rewrite_done(ok ? 1 : 0, generation) !== 0,
        remove: (path2) => this.#vfs.remove(path2),
        sync,
        log,
        schedule: () => this.#loop.schedule()
      })
    };
    const instance = new WebAssembly.Instance(module, {
      wasi_snapshot_preview1: wasiImports(views, this.#vfs, log),
      host,
      env: { __c_longjmp: new Tag({ parameters: ["i32"] }) }
    });
    this.#vk = instance.exports;
    this.#vk._initialize();
    const argv = encoder.encode(args.map((a) => a + "\0").join(""));
    if (argv.length > this.#vk.rk_args_cap()) throw new Error("valkey args too long");
    views.u8().set(argv, this.#vk.rk_args_ptr());
    const rc = this.#vk.rk_boot_args(argv.length);
    if (rc !== 0) throw new Error(`valkey boot failed (${rc})`);
    this.#loop = new Loop(this.#vk, this.#sockets, this.#vfs.stats, sync, fatal, log);
    this.#internal = new InternalClients(this.#sockets, this.#loop);
  }
  // Replication bytes: client reading pauses on them too.
  hold(n) {
    this.#sockets.total += n;
  }
  release(n) {
    this.#sockets.release(n);
  }
  execBatch(bytes2, count, proto = 2) {
    return this.#internal.execBatch(bytes2, count, proto);
  }
  serve(socket, greeting = null, quiet = false, farewell = null) {
    return serve(this.#sockets, this.#loop, this, socket, greeting, quiet, farewell);
  }
  drain() {
    return drain(this.#sockets, this.#loop, this.#internal.batches, this.#sync);
  }
  async #sweep() {
    if (this.#sweeping) return;
    this.#sweeping = true;
    try {
      await Promise.resolve();
      while (this.#vfs.sweep(VFS_SWEEP_BYTES)) await sleep(VFS_SWEEP_MS);
    } catch (e) {
      this.#log(`vfs sweep: ${messageOf(e)}`);
    } finally {
      this.#sweeping = false;
    }
  }
  stats() {
    return {
      wasmMemoryBytes: this.#vk.memory.buffer.byteLength,
      sockets: this.#sockets.clients().length,
      pooled: this.#internal.pooled,
      cronRunning: this.#loop.cronRunning,
      vfs: this.#vfs.stats
    };
  }
  files() {
    return this.#vfs.listing();
  }
  readFile(path2, pos, len) {
    return this.#vfs.read(path2, pos, len);
  }
  appendFile(path2, bytes2) {
    this.#vfs.append(path2, bytes2);
  }
  removeFile(path2) {
    this.#vfs.remove(path2);
  }
  flushFiles() {
    this.#vfs.flush();
  }
  fileSize(path2) {
    return this.#vfs.size(path2);
  }
  set onAppend(f) {
    this.#vfs.onAppend = f;
  }
};
export {
  WasmHost
};
