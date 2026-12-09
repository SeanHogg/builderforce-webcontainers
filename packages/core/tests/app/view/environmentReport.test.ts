/** `environmentReport` + `renderDiagnosticsText`: sections, every word from the labels, empty inputs. */
import { describe, expect, it } from 'vitest';
import {
  environmentReport,
  fillTemplate,
  projectEnvironment,
  renderDiagnosticsText,
  REPORT_MAX_ISSUES,
  REPORT_MAX_LOG_LINES,
  sectionLines,
  type DiagnosticsSection,
  type EnvironmentIssue,
  type EnvironmentReportLabels,
  type ServiceStateInput,
} from '../../../src/app/view/index.js';
import type { ServiceSpec } from '../../../src/app/index.js';

// Not English: proves every word comes from the labels.
const labels: EnvironmentReportLabels = {
  environmentTitle: 'APP',
  name: 'N',
  environment: 'E',
  production: 'P',
  yes: 'Y',
  no: 'NO',
  unknown: '?',
  none: '-',
  servicesTitle: 'SVC {count}',
  fields: { runtime: 'rt', state: 'st', port: 'pt', restarts: 'rs', exit: 'ex', url: 'ur' },
  failure: 'FAIL <{phase}{exit}{restart}> {message}',
  failureExit: '/x{code}',
  failureWillRestart: '/again',
  issuesTitle: 'ISS {count}',
  issueDeclined: 'DECL',
  issueSkipped: 'SKIP {severity}',
  issuesMore: '+{count} more',
  errorsTitle: 'ERR {count}',
  errorLine: '({phase}) {serviceId} => {message}',
  logsTitle: 'LOG {count}',
  logsTitleCut: 'LOG {shown}/{total} -{omitted}',
  logsTitleDropped: 'LOG {count} +{dropped}',
  logRuntimeMark: '<rt>',
  noOutput: 'silence',
};

const svc = (id: string, extra: Partial<ServiceSpec> = {}): ServiceSpec => ({ id, type: 'application', runtime: 'node', command: 'node', ...extra });
const up = (id: string, extra: Partial<ServiceStateInput> = {}): ServiceStateInput => ({ id, state: 'running', restarts: 0, ...extra });
const view = (reported: ServiceStateInput[] = [], issues: EnvironmentIssue[] = [], extra: { tier?: 'production' | 'non-production' | null; environment?: string | null } = {}) =>
  projectEnvironment({
    id: 'e',
    name: 'shop',
    environment: 'local',
    tier: 'non-production',
    spec: { services: [svc('api', { port: 8000 }), svc('web', { port: 3000, dependsOn: ['api'] })] },
    services: reported,
    issues,
    updatedAt: 1,
    ...extra,
  });
const byId = (sections: DiagnosticsSection[], id: string) => sections.find((section) => section.id === id)!;

describe('environmentReport', () => {
  it('gives the sections in order: environment, services, issues, logs (errors only when given)', () => {
    expect(environmentReport(view(), {}, labels).map((section) => section.id)).toEqual(['environment', 'services', 'issues', 'logs']);
    expect(environmentReport(view(), { errors: [] }, labels).map((section) => section.id)).toEqual(['environment', 'services', 'issues', 'errors', 'logs']);
  });

  it('the application section names the application, its environment and tier through the labels', () => {
    const application = byId(environmentReport(view(), {}, labels), 'environment');
    expect(application.title).toBe('APP');
    expect(application.lines).toEqual(['N: shop', 'E: local', 'P: NO']);
    expect(byId(environmentReport(view([], [], { tier: 'production' }), {}, labels), 'environment').lines).toContain('P: Y');
    expect(byId(environmentReport(view([], [], { tier: null, environment: null }), {}, labels), 'environment').lines).toEqual(['N: shop', 'E: -', 'P: ?']);
  });

  it('the surface\'s own lines go after Environment and at the end of the section', () => {
    const lines = byId(environmentReport(view(), { afterEnvironment: ['T: browser'], trailing: ['S: ok'] }, labels), 'environment').lines;
    expect(lines).toEqual(['N: shop', 'E: local', 'T: browser', 'P: NO', 'S: ok']);
  });

  it('lists each service with its fields, and a failure under it', () => {
    const failed = up('api', { state: 'failed', port: 8000, restarts: 2, exitCode: 127, lastError: { phase: 'start', message: 'boom', exitCode: 127, willRestart: true } });
    const services = byId(environmentReport(view([failed, up('web', { url: 'https://w/' })]), {}, labels), 'services');
    expect(services.title).toBe('SVC 2');
    expect(services.lines).toEqual([
      '- api rt=node st=failed pt=8000 rs=2 ex=127\n  FAIL <start/x127/again> boom',
      '- web rt=node st=running pt=3000 rs=0 ur=https://w/',
    ]);
  });

  it('says none for no services', () => {
    const empty = projectEnvironment({ id: 'e', name: 'n', spec: { services: [] }, services: [], updatedAt: 1 });
    expect(byId(environmentReport(empty, {}, labels), 'services').lines).toEqual(['-']);
  });

  it('lists issues worst first: errors, declines, warnings, info, then one-file skips', () => {
    const issues: EnvironmentIssue[] = [
      { severity: 'warning', kind: 'skipped', subject: 'a.bin', text: 'not read' },
      { severity: 'info', kind: 'issue', text: 'fyi' },
      { severity: 'warning', kind: 'issue', subject: 'x', text: 'careful', details: ['one', 'two'] },
      { severity: 'warning', kind: 'declined', subject: 'cache', text: 'no redis' },
      { severity: 'error', kind: 'issue', subject: 'services.api', text: 'bad' },
    ];
    const section = byId(environmentReport(view([], issues), {}, labels), 'issues');
    expect(section.title).toBe('ISS 5');
    expect(section.lines).toEqual([
      '- [error] services.api: bad',
      '- [DECL] cache: no redis',
      '- [warning] x: careful\n  - one\n  - two',
      '- [info] fyi',
      '- [SKIP warning] a.bin: not read',
    ]);
  });

  it('caps the issues and counts what is not listed', () => {
    const issues = Array.from({ length: REPORT_MAX_ISSUES + 3 }, (_, index): EnvironmentIssue => ({ severity: 'warning', kind: 'issue', text: `w${index}` }));
    const section = byId(environmentReport(view([], issues), {}, labels), 'issues');
    expect(section.lines).toHaveLength(REPORT_MAX_ISSUES + 1);
    expect(section.lines.at(-1)).toBe('- +3 more');
  });

  it('lists the errors a surface heard', () => {
    const section = byId(environmentReport(view(), { errors: [{ serviceId: 'api', phase: 'start', message: 'no' }] }, labels), 'errors');
    expect(section).toEqual({ id: 'errors', title: 'ERR 1', lines: ['- (start) api => no'] });
  });

  it('logs: every line, runtime lines marked; with none, the silence line', () => {
    const logs = byId(environmentReport(view(), { logs: [{ serviceId: 'web', source: 'output', text: 'ready' }, { serviceId: 'api', source: 'runtime', text: 'exited' }] }, labels), 'logs');
    expect(logs).toEqual({ id: 'logs', title: 'LOG 2', lines: ['[web] ready', '[api] <rt> exited'] });
    expect(byId(environmentReport(view(), {}, labels), 'logs')).toEqual({ id: 'logs', title: 'LOG 0', lines: ['silence'] });
  });

  it('logs: dropped history is counted; a cut list says how many earlier lines it left out', () => {
    const line = (index: number) => ({ serviceId: 'api', source: 'output' as const, text: `l${index}` });
    expect(byId(environmentReport(view(), { logs: [line(0)], droppedLogs: 4 }, labels), 'logs').title).toBe('LOG 1 +4');
    const many = Array.from({ length: REPORT_MAX_LOG_LINES + 10 }, (_, index) => line(index));
    const cut = byId(environmentReport(view(), { logs: many, droppedLogs: 5 }, labels), 'logs');
    expect(cut.title).toBe(`LOG ${REPORT_MAX_LOG_LINES}/${REPORT_MAX_LOG_LINES + 15} -15`);
    expect(cut.lines).toHaveLength(REPORT_MAX_LOG_LINES);
    expect(cut.lines.at(-1)).toBe(`[api] l${REPORT_MAX_LOG_LINES + 9}`);
  });

  it('puts the sections other surfaces contribute at the end', () => {
    const extra: DiagnosticsSection = { id: 'run', title: 'RUN', lines: ['step 1'] };
    expect(environmentReport(view(), { extra: [extra] }, labels).at(-1)).toBe(extra);
  });
});

describe('renderDiagnosticsText', () => {
  it('a titled section is a blank line, "## title" and its lines; the text ends with a newline', () => {
    expect(renderDiagnosticsText([{ id: 'a', title: 'A', lines: ['x', 'y'] }, { id: 'b', title: 'B', lines: ['z'] }])).toBe('\n## A\nx\ny\n\n## B\nz\n');
  });

  it('a section with no title is raw lines', () => {
    const raw: DiagnosticsSection = { id: 'raw', title: '', lines: ['first', 'second'] };
    expect(sectionLines(raw)).toEqual(['first', 'second']);
    expect(renderDiagnosticsText([raw, { id: 'a', title: 'A', lines: ['x'] }])).toBe('first\nsecond\n\n## A\nx\n');
  });

  it('redacts every line it joins', () => {
    const text = renderDiagnosticsText([{ id: 'a', title: 'A', lines: ['token=abc', 'plain'] }], { redact: (line) => line.replace('abc', '[redacted]') });
    expect(text).toBe('\n## A\ntoken=[redacted]\nplain\n');
  });

  it('renders a whole environment report', () => {
    const text = renderDiagnosticsText(environmentReport(view([up('api')]), {}, labels));
    expect(text.startsWith('\n## APP\nN: shop\n')).toBe(true);
    expect(text).toContain('\n## SVC 2\n- api rt=node st=running pt=8000 rs=0\n- web rt=node st=discovered pt=3000 rs=0\n');
    expect(text.endsWith('\n## LOG 0\nsilence\n')).toBe(true);
  });
});

describe('fillTemplate', () => {
  it('fills {name} and leaves an unknown one as written', () => {
    expect(fillTemplate('{a} of {b} {c}', { a: 1, b: 'two' })).toBe('1 of two {c}');
  });
});
