/** The native Valkey AOF is held in the reactor's SQLite-backed filesystem. */
export interface SqlDatabase {
  exec(sql: string, values?: Array<string | number | Uint8Array | null>): Array<{ columns: string[]; values: Array<Array<string | number | Uint8Array | null>> }>;
  export(): Uint8Array;
  getRowsModified(): number;
  close(): void;
}

export function databaseStorage(db: SqlDatabase) {
  let depth = 0;
  return {
    sql: { exec(sql: string, ...values: Array<string | number | Uint8Array | ArrayBuffer | null>) {
      // Vado's migration sends several fixed DDL statements followed by a bound
      // INSERT. SQL.js binds a supplied positional array to *every* statement.
      const statements = sql.split(';').map(value => value.trim()).filter(Boolean);
      for (const statement of statements.slice(0, -1)) db.exec(statement);
      const result = db.exec(statements.at(-1) ?? 'SELECT 1', values.length ? values.map(v => v instanceof ArrayBuffer ? new Uint8Array(v) : v) : undefined).at(-1);
      const columns = result?.columns ?? [];
      const raw = (result?.values ?? []).map(row => row.map(v => v instanceof Uint8Array ? v.slice().buffer : v));
      const rows = raw.map(row => Object.fromEntries(columns.map((key, i) => [key, row[i]])));
      return {
        columnNames: columns, rowsRead: rows.length, rowsWritten: db.getRowsModified(),
        toArray: () => rows, raw: () => raw.values(), [Symbol.iterator]: () => rows.values(),
        one() { if (rows.length !== 1) throw new Error('Expected one storage row.'); return rows[0]; },
      };
    } },
    transactionSync<T>(run: () => T): T {
      const savepoint = 'v' + depth++;
      db.exec('SAVEPOINT ' + savepoint);
      try { const result = run(); db.exec('RELEASE ' + savepoint); return result; }
      catch (error) { db.exec('ROLLBACK TO ' + savepoint); db.exec('RELEASE ' + savepoint); throw error; }
      finally { depth--; }
    },
  };
}

export async function openPersistentState(name: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('bfwc-valkey:' + name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const read = () => new Promise<Uint8Array | undefined>((resolve, reject) => {
    const request = db.transaction('state').objectStore('state').get('aof');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const write = (bytes: Uint8Array) => new Promise<void>((resolve, reject) => {
    const tx = db.transaction('state', 'readwrite', { durability: 'strict' });
    tx.objectStore('state').put(bytes, 'aof');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Valkey storage commit aborted.'));
  });
  return { read, write, close: () => db.close() };
}
