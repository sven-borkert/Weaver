import { OrderedList } from "@tiptap/extension-list";
import { itemParagraph, readListItems } from "./listItems";
import { isLateStart, orderedItemHead } from "./listMarkers";
import { SourceLines } from "./sourceLines";

/** A list that starts with neither `a` nor `i` shows its second item within this many lines. */
const MAX_LINES_TO_SECOND_ITEM = 30;

// marked's own reader refuses letters and the two columns blocks in an item are saved with.
export const MarkdownOrderedList = OrderedList.extend({
  markdownTokenizer: {
    name: "orderedList",
    level: "block",
    start: () => -1,
    tokenize: (src, _tokens, lexer) => {
      const lines = new SourceLines(src);
      const first = orderedItemHead(lines.at(0) ?? "");
      if (!first) return undefined;
      const isLate = isLateStart(first);
      const { items, raw } = readListItems(
        lines,
        first,
        orderedItemHead,
        isLate ? MAX_LINES_TO_SECOND_ITEM : undefined,
      );
      if (isLate && items.length < 2) return undefined;
      return {
        type: "list",
        ordered: true,
        start: first.number || 1,
        typeMarker: first.type,
        items: items.map(({ raw, text, blocks }) => ({
          type: "list_item",
          raw,
          tokens: [
            itemParagraph(text, lexer.inlineTokens(text)),
            ...(blocks ? lexer.blockTokens(blocks) : []),
          ],
        })),
        raw,
      };
    },
  },
  renderMarkdown: (node, helpers, context) => {
    const list = helpers.renderChildren(node.content ?? [], "\n");
    const { previousNode, parentType, index = 0 } = context;
    const isFirst = (node.attrs?.start ?? 1) === 1 && !node.attrs?.type;
    // Only a list that starts with 1 may follow the text of a paragraph directly.
    const isBelowText =
      (parentType ?? "").endsWith("Item") &&
      (/^(?:blockquote|callout|image)$/.test(previousNode?.type ?? "") ||
        (previousNode?.type === "paragraph" && index > 1));
    return isBelowText && !isFirst ? `\n${list}` : list;
  },
});
