const TAB_WIDTH = 4;

/** The columns of spaces and tabs `line` starts with; `column` is where it stands itself. */
export function indentOf(line: string, column = 0): number {
  let width = column;
  for (const char of line) {
    if (char === "\t") width += TAB_WIDTH - (width % TAB_WIDTH);
    else if (char === " ") width++;
    else break;
  }
  return width - column;
}

/** `line` indented by `columns` less; what stands behind them stays as it is. */
export function dedent(line: string, columns: number, column = 0): string {
  const end = column + columns;
  let width = column;
  let at = 0;
  for (; width < end && /[ \t]/.test(line[at] ?? ""); at++)
    width += line[at] === "\t" ? TAB_WIDTH - (width % TAB_WIDTH) : 1;
  return " ".repeat(Math.max(0, width - end)) + line.slice(at);
}

/** `text` without the spaces, tabs and line breaks at its end; a pattern for them takes quadratic time. */
export function trimSpaceEnd(text: string): string {
  let end = text.length;
  while (end > 0 && " \t\r\n".includes(text[end - 1]!)) end--;
  return text.slice(0, end);
}

/** `text` without the blank lines at its end. */
export function withoutBlankEnd(text: string): string {
  let end = text.length;
  for (;;) {
    const lastLine = text.lastIndexOf("\n", end - 1) + 1;
    if (end === 0 || text.slice(lastLine, end).trim() !== "")
      return text.slice(0, end);
    end = Math.max(0, lastLine - 1);
  }
}

/** The lines of a text, split only as far as they are read. */
export class SourceLines {
  private readonly lines: string[] = [];
  private next: number | undefined = 0;

  constructor(private readonly source: string) {}

  at(index: number): string | undefined {
    while (this.next !== undefined && this.lines.length <= index) {
      const end = this.source.indexOf("\n", this.next);
      this.lines.push(this.source.slice(this.next, end < 0 ? undefined : end));
      this.next = end < 0 ? undefined : end + 1;
    }
    return this.lines[index];
  }

  /** The lines from `first` up to `end`, which have been read, as they stand in the text. */
  between(first: number, end: number): string {
    return this.lines.slice(first, end).join("\n");
  }
}
