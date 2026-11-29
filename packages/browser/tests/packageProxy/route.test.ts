import { describe, expect, it } from 'vitest';
import { moduleQuery, parseRoute } from '../../src/packageProxy/server/route.js';

const parse = (url: string) => {
  const parsed = new URL(url, 'http://proxy.test');
  return parseRoute(parsed.pathname, parsed.searchParams);
};

describe('parseRoute', () => {
  it('parses a module request: name, spec, subpath, dev and pins', () => {
    expect(parse('/react-dom@18.3.1/client?dev&deps=react%4018.3.1')).toEqual({
      route: { kind: 'module', name: 'react-dom', spec: '18.3.1', subpath: '/client', dev: true, pins: { react: '18.3.1' } },
    });
  });

  it('defaults the spec to latest and the subpath to none', () => {
    expect(parse('/lodash')).toEqual({ route: { kind: 'module', name: 'lodash', spec: 'latest', subpath: '', dev: false, pins: {} } });
  });

  it('parses scoped names, with and without a version', () => {
    expect(parse('/@types/react@^18/index')).toMatchObject({ route: { name: '@types/react', spec: '^18', subpath: '/index' } });
    expect(parse('/@scope/pkg')).toMatchObject({ route: { name: '@scope/pkg', spec: 'latest' } });
  });

  it('parses the manifest route', () => {
    expect(parse('/react@^18/package.json')).toEqual({ route: { kind: 'manifest', name: 'react', spec: '^18' } });
    expect(parse('/@scope/pkg/package.json')).toEqual({ route: { kind: 'manifest', name: '@scope/pkg', spec: 'latest' } });
  });

  it('refuses what is not a package path, a spec, a subpath or a pin', () => {
    for (const url of ['/', '/@scope', '/lib@1.0.0/a//b', '/lib@1.0.0/a b', '/lib@1.0.0?deps=react', '/lib@1.0.0?deps=react%40%5E18', '/lib@1%00']) {
      expect('error' in parse(url), url).toBe(true);
    }
  });

  it('refuses a name that could escape the registry URL', () => {
    expect('error' in parseRoute('/..%2f..%2fetc@1.0.0', new URLSearchParams())).toBe(true);
  });
});

describe('moduleQuery', () => {
  it('writes deps (sorted, encoded) then dev, or nothing', () => {
    expect(moduleQuery(false, {})).toBe('');
    expect(moduleQuery(true, {})).toBe('?dev');
    expect(moduleQuery(true, { scheduler: '0.23.2', '@a/b': '1.0.0' })).toBe('?deps=%40a%2Fb%401.0.0,scheduler%400.23.2&dev');
  });

  it('round-trips through parseRoute', () => {
    const query = moduleQuery(true, { react: '18.3.1', '@a/b': '1.0.0-rc.1' });
    expect(parse(`/lib@1.0.0${query}`)).toMatchObject({ route: { dev: true, pins: { react: '18.3.1', '@a/b': '1.0.0-rc.1' } } });
  });
});
