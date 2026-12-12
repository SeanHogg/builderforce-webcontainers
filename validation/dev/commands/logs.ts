import type { ConsoleCommand } from '../context';

/** Splits `[service] [n]`: a lone number is the count. */
export function parseLogsArgs(args: readonly string[]): { service?: string; count: number } {
  const [first, second] = args;
  const isCount = (value: string | undefined) => value !== undefined && /^\d+$/.test(value);
  if (isCount(first) && second === undefined) return { count: Number(first) };
  if (second !== undefined && !isCount(second)) throw new Error('usage: logs [service] [n]');
  return { ...(first !== undefined ? { service: first } : {}), count: second === undefined ? 40 : Number(second) };
}

export const logs: ConsoleCommand = {
  summary: 'Tail the service logs (default 40 lines)',
  usage: 'logs [service] [n]',
  async run({ session }, args) {
    const { service, count } = parseLogsArgs(args);
    const lines = (session.environment.logs?.() ?? []).filter((l) => service === undefined || l.serviceId === service);
    return (count === 0 ? [] : lines.slice(-count)).map((l) => `[${l.serviceId}] ${l.text}`).join('\n') || 'no log lines';
  },
};
