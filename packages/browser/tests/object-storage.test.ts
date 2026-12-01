import 'fake-indexeddb/auto';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { PortRegistry, readBody } from '@seanhogg/builderforce-webcontainers-core';
import { ServiceGraphPolicy } from '@seanhogg/builderforce-webcontainers-core/app';
import { toApplicationSpec } from '@seanhogg/builderforce-webcontainers-core/manifest';
import { startApplicationRuntime } from '../src/app.js';
import { fakeProvider } from './app-fakeProvider.js';

describe('manifest object storage', () => {
  it('serves signed S3 SDK requests only to the declaring backend and reopens its binary data', async () => {
    const result = toApplicationSpec({
      version: 1,
      resources: { files: { type: 'object-storage' } },
      services: {
        api: { runtime: 'fake', command: 'run', uses: ['files'] },
        web: { runtime: 'fake', command: 'run', role: 'frontend' },
      },
      environments: { local: { target: 'browser', tier: 'non-production' } },
    }, 'local', { projectId: 's3-sdk' });
    expect(result.declined).toEqual([]);
    const open = async () => {
      const policy = new ServiceGraphPolicy();
      const ports = new PortRegistry({ policy });
      const fake = fakeProvider({ autoReady: ['api', 'web'] });
      const runtime = startApplicationRuntime(result.spec!, { providers: [fake.provider], runtime: {
        killApplication() {}, portPolicy: policy, listenHttp: (port, handler, owner) => ports.listenExclusive(port, handler, owner!),
      } });
      await runtime.start();
      const env = fake.last('api').env;
      const port = Number(new URL(env.S3_ENDPOINT!).port);
      expect(fake.last('web').env.S3_ENDPOINT).toBeUndefined();
      const guest = { applicationId: runtime.applicationId, serviceId: 'api' };
      const request = { method: 'GET', url: '/files/key', headers: {}, body: null };
      expect(await ports.request(port, request, { ...guest, serviceId: 'web' })).toBeUndefined();
      const client = new S3Client({
        region: env.AWS_REGION!, endpoint: env.S3_ENDPOINT!, forcePathStyle: true,
        credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID!, secretAccessKey: env.AWS_SECRET_ACCESS_KEY! },
        requestHandler: { async handle(req: { query: Record<string, string>; method: string; path: string; headers: Record<string, string>; body?: Uint8Array }) {
          const query = new URLSearchParams(req.query as Record<string, string>);
          const response = await ports.request(port, { method: req.method, url: req.path + '?' + query,
            headers: req.headers, body: req.body ?? null }, guest);
          if (!response) throw new Error('Service port refused the SDK request.');
          return { response: { statusCode: response.status, headers: response.headers as Record<string, string>,
            body: Readable.from([await readBody(response.body)]) } };
        } },
      });
      return { client, runtime };
    };
    const bytes = Uint8Array.of(0, 1, 254, 255);
    const first = await open();
    try {
      const put = await first.client.send(new PutObjectCommand({ Bucket: 'files', Key: 'copy/a b', Body: bytes }));
      expect(put.ETag).toMatch(/^"[a-f0-9]{32}"$/);
    } finally { await first.runtime.dispose(); }
    const replacement = await open();
    try {
      const get = await replacement.client.send(new GetObjectCommand({ Bucket: 'files', Key: 'copy/a b' }));
      expect(await get.Body!.transformToByteArray()).toEqual(bytes);
      await expect(replacement.client.send(new GetObjectCommand({ Bucket: 'other', Key: 'copy/a b' }))).rejects.toThrow();
    } finally { await replacement.runtime.dispose(); }
  });
});
