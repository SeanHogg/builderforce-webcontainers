import { describe, expect, it } from 'vitest';
import { createProxyPackageCdn } from '../../src/packageProxy/client.js';

describe('createProxyPackageCdn', () => {
  it('builds package URLs on the proxy in the contract’s scheme', async () => {
    const factory = createProxyPackageCdn({ baseUrl: 'https://packages.example.com/' });
    const cdn = await factory({}, { dev: true });
    expect(cdn.urlFor('react', '')).toBe('https://packages.example.com/react?dev');
    expect(cdn.urlFor('@scope/pkg', '/sub')).toBe('https://packages.example.com/@scope/pkg/sub?dev');
  });

  it('declares the proxy origin so previews may load from it', () => {
    expect(createProxyPackageCdn({ baseUrl: 'https://packages.example.com/pkg' }).origins).toEqual(['https://packages.example.com']);
  });

  it('keeps a path prefix', async () => {
    const cdn = await createProxyPackageCdn({ baseUrl: 'https://example.com/pkg/' })({}, { dev: false });
    expect(cdn.urlFor('react', '/client')).toBe('https://example.com/pkg/react/client');
  });

  it('allows http for localhost only', () => {
    expect(() => createProxyPackageCdn({ baseUrl: 'http://localhost:8787' })).not.toThrow();
    expect(() => createProxyPackageCdn({ baseUrl: 'http://127.0.0.1:8787' })).not.toThrow();
    expect(() => createProxyPackageCdn({ baseUrl: 'http://packages.example.com' })).toThrow(/https/);
  });

  it('refuses a relative URL or one with a query or fragment', () => {
    expect(() => createProxyPackageCdn({ baseUrl: '/packages' })).toThrow(/absolute/);
    expect(() => createProxyPackageCdn({ baseUrl: 'https://packages.example.com?x=1' })).toThrow(/query/);
    expect(() => createProxyPackageCdn({ baseUrl: 'https://packages.example.com#x' })).toThrow(/query/);
  });
});
