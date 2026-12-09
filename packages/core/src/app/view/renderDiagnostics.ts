/**
 * Diagnostics as sections of text, and the one place they become a string. Every surface contributes sections
 * (the environment's, a run's, a canvas build's …); this joins them. A section with a title renders as a blank line,
 * `## title` and its lines; one without a title (`''`) is raw lines, placed as they are.
 */
export interface DiagnosticsSection {
  /** Stable id, so a surface can place its own sections among a report's. */
  id: string;
  title: string;
  lines: string[];
}

/** A section's lines as they appear in the text: its heading (with the blank line before it) and its lines. */
export function sectionLines(section: DiagnosticsSection): string[] {
  return section.title === '' ? [...section.lines] : ['', `## ${section.title}`, ...section.lines];
}

/** A section of `lines`, or of the one `empty` line when there are none (a list that is empty still says so). */
export function diagnosticsSection(id: string, title: string, lines: readonly string[], empty: string): DiagnosticsSection {
  return { id, title, lines: lines.length > 0 ? [...lines] : [empty] };
}

export interface RenderOptions {
  /** Applied to every line before it is joined (scrub credentials here). */
  redact?: (line: string) => string;
}

/** The sections as plain text, one line per element, ending with a newline. */
export function renderDiagnosticsText(sections: readonly DiagnosticsSection[], options: RenderOptions = {}): string {
  const lines = sections.flatMap(sectionLines);
  return `${(options.redact ? lines.map(options.redact) : lines).join('\n')}\n`;
}
