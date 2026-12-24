import TurndownService from "turndown";

const service = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
  emDelimiter: "_",
});
service.remove(["style", "script"]);
service.addRule("dropEmptyImage", {
  filter: (node) => node.nodeName === "IMG" && !node.getAttribute("src"),
  replacement: () => "",
});
/** Markdown of each cell, kept for the table around it: turndown converts from the inside out. */
const cellContents = new WeakMap<Node, string>();
service.addRule("tableCell", {
  filter: ["th", "td"],
  replacement: (content, node) => {
    cellContents.set(node, content);
    return "";
  },
});
service.addRule("table", {
  filter: "table",
  replacement: (_content, node) => tableToMarkdown(node),
});
// turndown pads bullet/number markers to 4 chars; use a single space instead.
service.addRule("listItem", {
  filter: "li",
  replacement: (content, node) => {
    const cleaned = content.replace(/^\n+/, "").replace(/\n+$/, "\n");
    const parent = node.parentElement;
    let prefix = `${service.options.bulletListMarker} `;
    if (parent?.nodeName === "OL") {
      const start = parent.getAttribute("start");
      const index = Array.prototype.indexOf.call(parent.children, node);
      prefix = `${start ? Number(start) + index : index + 1}. `;
    }
    const indented = cleaned.replace(/\n/g, `\n${" ".repeat(prefix.length)}`);
    return prefix + indented + (node.nextSibling ? "\n" : "");
  },
});

function cellText(cell: Element): string {
  // Strip the default hard-break padding so <br> collapses to a bare \n.
  return (cellContents.get(cell) ?? "").trim().replace(/ +\n/g, "\n");
}

/** The cells of a table itself, without those of tables inside its cells. */
function ownCells(table: Element): string[][] {
  return Array.from(table.children)
    .flatMap((child) =>
      child.nodeName === "TR" ? [child] : Array.from(child.children),
    )
    .map((row) => Array.from(row.children).map(cellText))
    .filter((cells) => cells.length > 0);
}

function tableToMarkdown(table: Element): string {
  const cells = ownCells(table);
  // A Markdown cell cannot hold a table, so an inner one becomes lines of text.
  if (table.parentElement?.closest("th, td"))
    return `\n\n${cells
      .filter((row) => row.some(Boolean))
      .map((row) => row.map((text) => text.replace(/\n+/g, " ")).join(" | "))
      .join("\n")}\n\n`;
  // turndown has escaped the text already; only what ends a cell is left.
  const [header, ...body] = cells.map((row) =>
    row.map((text) => text.replace(/\|/g, "\\|").replace(/\n/g, "<br>")),
  );
  if (!header) return "";
  const width = Math.max(header.length, ...body.map((row) => row.length));
  const pad = (row: string[]) => [
    ...row,
    ...Array.from({ length: width - row.length }, () => ""),
  ];
  const line = (row: string[]) => `| ${pad(row).join(" | ")} |`;
  return `\n\n${[line(header), line(Array.from({ length: width }, () => "---")), ...body.map(line)].join("\n")}\n\n`;
}

export function htmlToMarkdown(html: string): string {
  const markdown = service
    .turndown(html)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return markdown.length === 0 ? "" : `${markdown}\n`;
}
