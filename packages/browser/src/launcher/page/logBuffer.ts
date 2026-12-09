/**
 * Bounded log history for the launcher page: every service merged, capped (2,000 lines by default),
 * counting what it dropped so the view can say so. The view filters it (core's `filterLogLines`).
 */
export interface LogLine {
  serviceId: string;
  source: 'output' | 'runtime';
  text: string;
}

export const LOG_LINE_CAP = 2_000;

export class LogBuffer {
  private lines: LogLine[] = [];
  private dropped = 0;
  constructor(private readonly cap: number = LOG_LINE_CAP) {}

  push(line: LogLine): void {
    this.lines.push(line);
    if (this.lines.length > this.cap) {
      const excess = this.lines.length - this.cap;
      this.lines.splice(0, excess);
      this.dropped += excess;
    }
  }

  /** Every service's lines, merged, and how many were dropped. */
  view(): { lines: readonly LogLine[]; dropped: number } {
    return { lines: this.lines, dropped: this.dropped };
  }
}
