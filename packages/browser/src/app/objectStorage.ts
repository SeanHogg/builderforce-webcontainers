import { bytesStream, bytesToBase64, hashAlgorithm, type HttpHandler, type HttpStreamResponse } from '@seanhogg/builderforce-webcontainers-core';
import { envName, receivesDatabaseCredentials, type ApplicationSpec } from '@seanhogg/builderforce-webcontainers-core/app';
import type { AiGatewayListen } from './aiGateway.js';

interface StoredObject { bytes: Uint8Array; contentType: string; etag: string; modified: string }
const empty = new Uint8Array();
const encoder = new TextEncoder();

function s3Error(status: number, code: string): HttpStreamResponse {
  return { status, headers: { 'content-type': 'application/xml' }, body: bytesStream(encoder.encode(`<Error><Code>${code}</Code></Error>`)) };
}

/** One transaction per request. An acknowledged PUT has passed strict native durability. */
async function transact(project: string, bucket: string, key: string, method: string, value?: StoredObject): Promise<StoredObject | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('bfwc-s3-' + JSON.stringify([project, bucket]), 1);
    open.onupgradeneeded = () => open.result.createObjectStore('objects');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<StoredObject | undefined>((resolve, reject) => {
      const write = method === 'PUT' || method === 'DELETE';
      const tx = db.transaction('objects', write ? 'readwrite' : 'readonly', { durability: write ? 'strict' : 'default' });
      const store = tx.objectStore('objects');
      let read: IDBRequest<StoredObject | undefined> | undefined;
      if (method === 'PUT') store.put(value, key);
      else if (method === 'DELETE') store.delete(key);
      else read = store.get(key);
      tx.oncomplete = () => resolve(read?.result);
      tx.onabort = () => reject(tx.error ?? new Error('Object storage transaction aborted.'));
    });
  } finally {
    db.close();
  }
}

function crc32(bytes: Uint8Array): string {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  const buffer = new ArrayBuffer(4);
  new DataView(buffer).setUint32(0, ~crc);
  return bytesToBase64(new Uint8Array(buffer));
}

/** Path-style single-object S3 operations. The exclusive service port authorizes its caller. */
export function storageHandler(project: string, buckets: readonly string[]): HttpHandler {
  return async request => {
    const url = new URL(request.url, 'http://localhost');
    const [, bucket, ...segments] = url.pathname.split('/');
    if (!bucket || !buckets.includes(bucket)) return s3Error(404, 'NoSuchBucket');
    if (!segments.length || Array.from(url.searchParams.keys()).some(key => key !== 'x-id')) return s3Error(501, 'NotImplemented');
    let key: string;
    try { key = decodeURIComponent(segments.join('/')); } catch { return s3Error(400, 'InvalidURI'); }
    if (!key) return s3Error(400, 'InvalidObjectName');
    const headers = new Headers(request.headers);
    if (['range', 'if-match', 'if-none-match', 'x-amz-copy-source', 'x-amz-trailer', 'x-amz-checksum-crc32c', 'x-amz-checksum-sha256', 'x-amz-checksum-sha1'].some(name => headers.has(name))) {
      return s3Error(501, 'NotImplemented');
    }
    const method = request.method;
    if (method === 'PUT') {
      const bytes = request.body ?? empty;
      const md5 = hashAlgorithm('md5').digest(bytes);
      const checksum = headers.get('x-amz-checksum-crc32');
      if ((checksum && checksum !== crc32(bytes)) || (headers.has('content-md5') && headers.get('content-md5') !== bytesToBase64(md5))) return s3Error(400, 'BadDigest');
      const etag = '"' + Array.from(md5, byte => byte.toString(16).padStart(2, '0')).join('') + '"';
      await transact(project, bucket, key, method, { bytes, etag, contentType: headers.get('content-type') ?? 'application/octet-stream', modified: new Date().toUTCString() });
      return { status: 200, headers: { etag, ...(checksum ? { 'x-amz-checksum-crc32': checksum } : {}) }, body: bytesStream(empty) };
    }
    if (method === 'DELETE') {
      await transact(project, bucket, key, method);
      return { status: 204, headers: {}, body: bytesStream(empty) };
    }
    if (method !== 'GET' && method !== 'HEAD') return s3Error(501, 'NotImplemented');
    const value = await transact(project, bucket, key, method);
    if (!value) return s3Error(404, 'NoSuchKey');
    return { status: 200, headers: { etag: value.etag, 'last-modified': value.modified, 'content-type': value.contentType, 'content-length': String(value.bytes.length) }, body: bytesStream(method === 'HEAD' ? empty : value.bytes) };
  };
}

export function bindObjectStorage(spec: ApplicationSpec, applicationId: string, listen?: AiGatewayListen['listen']) {
  const bindings: Array<{ open(): void; close(): void }> = [];
  const environment = new Map<string, Record<string, string>>();
  try {
    for (const service of spec.services) {
      const buckets = service.resourceUses?.filter(use => use.type === 'object-storage').map(use => use.id) ?? [];
      if (!buckets.length || !receivesDatabaseCredentials(service)) continue;
      if (!listen || !globalThis.indexedDB) throw new Error('Object storage requires a private service port and IndexedDB.');
      const owner = { applicationId, serviceId: service.id };
      const handler = storageHandler(spec.projectId, buckets);
      let listener: ReturnType<typeof listen> | undefined = listen(0, handler, owner);
      const port = listener.port;
      const endpoint = `http://localhost:${port}`;
      environment.set(service.id, {
        AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'browser', AWS_SECRET_ACCESS_KEY: crypto.randomUUID(),
        AWS_ENDPOINT_URL_S3: endpoint, S3_ENDPOINT: endpoint, ...Object.fromEntries(buckets.map(id => [envName(id) + '_BUCKET', id])),
      });
      bindings.push({
        open() { listener ??= listen(port, handler, owner); },
        close() { listener?.close(); listener = undefined; },
      });
    }
  } catch (error) {
    for (const binding of bindings) binding.close();
    throw error;
  }
  return {
    environment,
    open() { for (const binding of bindings) binding.open(); },
    close() { for (const binding of bindings) binding.close(); },
  };
}
