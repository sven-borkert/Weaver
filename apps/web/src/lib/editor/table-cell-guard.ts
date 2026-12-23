import { Extension } from "@tiptap/core";
import type { ResolvedPos, Slice } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import {
  inTableCell,
  OUTSIDE_TABLE_CELLS,
} from "@weaver/core/editor/tableCells";

function refusedBlock($pos: ResolvedPos, slice: Slice): string | undefined {
  if (!inTableCell($pos)) return undefined;
  let refused: string | undefined;
  slice.content.descendants((node) => {
    refused ??= OUTSIDE_TABLE_CELLS.get(node.type.name);
    return refused === undefined;
  });
  return refused;
}

/** Refuses to paste or drop a block into a table cell that a Markdown cell cannot keep. */
export function createTableCellGuard(notify: (message: string) => void) {
  return Extension.create({
    name: "tableCellGuard",
    // The table extension fills selected cells itself, so this has to come first.
    priority: 1000,
    addProseMirrorPlugins() {
      const refuse = ($pos: ResolvedPos, slice: Slice): boolean => {
        const refused = refusedBlock($pos, slice);
        if (!refused) return false;
        notify(
          `${refused[0]!.toUpperCase()}${refused.slice(1)} must be outside table cells.`,
        );
        return true;
      };
      return [
        new Plugin({
          key: new PluginKey("tableCellGuard"),
          props: {
            handlePaste: ({ state }, _event, slice) =>
              refuse(state.selection.$from, slice),
            handleDrop: (view, event, slice) => {
              const target = view.posAtCoords({
                left: event.clientX,
                top: event.clientY,
              });
              return target
                ? refuse(view.state.doc.resolve(target.pos), slice)
                : false;
            },
          },
        }),
      ];
    },
  });
}
