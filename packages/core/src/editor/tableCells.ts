/** Childless blocks a one-line Markdown cell cannot hold, in the words a refusal uses. */
export const OUTSIDE_TABLE_CELLS: ReadonlyMap<string, string> = new Map([
  ["mathPlot", "math plots"],
  ["mermaid", "diagrams"],
  ["horizontalRule", "horizontal rules"],
]);

type Position = {
  depth: number;
  node: (depth: number) => { type: { name: string } };
};

export function inTableCell($pos: Position, depth = $pos.depth): boolean {
  for (; depth > 0; depth--) {
    const { name } = $pos.node(depth).type;
    if (name === "tableCell" || name === "tableHeader") return true;
  }
  return false;
}
