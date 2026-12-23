import { Editor, type JSONContent } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";
import { documentExtensions } from "@weaver/core/editor/extensions";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTableCellGuard } from "./table-cell-guard";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((editor) => editor.destroy()));

const p = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const row = (type: string, ...cells: string[]): JSONContent => ({
  type: "tableRow",
  content: cells.map((cell) => ({ type, content: [p(cell)] })),
});
const mermaid = { type: "mermaid", attrs: { source: "graph TD; A-->B" } };

function setup() {
  const notify = vi.fn();
  const editor = new Editor({
    element: null,
    extensions: [...documentExtensions(), createTableCellGuard(notify)],
    content: {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            row("tableHeader", "head", "b"),
            row("tableCell", "cell", "2"),
          ],
        },
        p("outside"),
        mermaid,
        { type: "horizontalRule" },
        { type: "blockquote", content: [p("quote"), mermaid] },
        { type: "image", attrs: { src: "a.png" } },
        { type: "mathPlot", attrs: { source: "{}" } },
      ],
    },
  });
  editors.push(editor);
  const { doc } = editor.state;
  const inside = (text: string) => {
    let found = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === text) found = pos;
    });
    return found;
  };
  const slice = (type: string) => {
    let found: { node: Node; pos: number } | undefined;
    doc.forEach((node, pos) => {
      if (node.type.name === type) found = { node, pos };
    });
    return NodeSelection.create(doc, found!.pos).content();
  };
  const plugin = editor.extensionManager.plugins.find((candidate) =>
    (candidate as unknown as { key: string }).key.startsWith("tableCellGuard"),
  )!;
  const view = (selection = TextSelection.create(doc, inside("cell"))) =>
    ({
      state: editor.state.apply(editor.state.tr.setSelection(selection)),
      posAtCoords: () => ({ pos: selection.from, inside: -1 }),
    }) as unknown as EditorView;
  const paste = (target: EditorView, type: string) =>
    plugin.props.handlePaste!.call(
      plugin,
      target,
      {} as ClipboardEvent,
      slice(type),
    );
  const drop = (target: EditorView, type: string) =>
    plugin.props.handleDrop!.call(
      plugin,
      target,
      {
        clientX: 1,
        clientY: 1,
        preventDefault: vi.fn(),
      } as unknown as DragEvent,
      slice(type),
      true,
    );
  return { doc, inside, view, paste, drop, notify };
}

describe("table cell guard", () => {
  it.each([
    ["mermaid", "Diagrams must be outside table cells."],
    ["horizontalRule", "Horizontal rules must be outside table cells."],
    ["mathPlot", "Math plots must be outside table cells."],
    ["blockquote", "Diagrams must be outside table cells."],
  ])("refuses a %s pasted or dropped into a cell", (type, message) => {
    for (const cell of ["cell", "head"]) {
      const { doc, inside, view, paste, drop, notify } = setup();
      const target = view(TextSelection.create(doc, inside(cell)));
      expect(paste(target, type)).toBe(true);
      expect(drop(target, type)).toBe(true);
      expect(notify.mock.calls).toEqual([[message], [message]]);
    }
  });

  it("refuses a diagram pasted over selected cells", () => {
    const { doc, inside, view, paste, notify } = setup();
    const cell = doc.resolve(inside("cell")).before(3);
    const target = view(
      CellSelection.create(doc, cell) as unknown as TextSelection,
    );
    expect(paste(target, "mermaid")).toBe(true);
    expect(notify).toHaveBeenCalledOnce();
  });

  it("lets pictures into a cell and diagrams into a paragraph", () => {
    const { doc, inside, view, paste, drop, notify } = setup();
    expect(paste(view(), "image")).toBe(false);
    expect(drop(view(), "image")).toBe(false);
    const outside = view(TextSelection.create(doc, inside("outside")));
    expect(paste(outside, "mermaid")).toBe(false);
    expect(drop(outside, "horizontalRule")).toBe(false);
    expect(notify).not.toHaveBeenCalled();
  });

  it("decides by where a drop lands, not by the cursor", () => {
    const { doc, inside, view, drop, notify } = setup();
    const target = view(TextSelection.create(doc, inside("cell")));
    target.posAtCoords = () => ({ pos: inside("outside"), inside: -1 });
    expect(drop(target, "mermaid")).toBe(false);
    target.posAtCoords = () => null;
    expect(drop(target, "mermaid")).toBe(false);
    expect(notify).not.toHaveBeenCalled();
  });
});
