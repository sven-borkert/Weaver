import { OrderedList } from "@tiptap/extension-list";
import { itemParagraph, readListItems } from "./listItems";
import {
  asLetter,
  isLateStart,
  orderedItemHead,
  type OrderedItemHead,
} from "./listMarkers";
import { SourceLines } from "./sourceLines";

/** How far to look for the second item that tells a list from text such as `B. Franklin`. */
const MAX_LINES_TO_SECOND_ITEM = 30;

// marked's own reader refuses letters and the two columns blocks in an item are saved with.
export const MarkdownOrderedList = OrderedList.extend({
  markdownTokenizer: {
    name: "orderedList",
    level: "block",
    start: () => -1,
    tokenize: (src, _tokens, lexer) => {
      const lines = new SourceLines(src);
      const read = (first: OrderedItemHead, maxLines?: number) =>
        readListItems(lines, first, orderedItemHead, maxLines);
      let first = orderedItemHead(lines.at(0) ?? "");
      if (!first) return undefined;
      const maxLines = first.couldBeText ? MAX_LINES_TO_SECOND_ITEM : undefined;
      /** The first item from `first` on, and its length if a second one follows. */
      const peek = (first: OrderedItemHead) => {
        const [item, second] = read(first, maxLines).items;
        return { item: item!, length: second ? item!.raw.length : Infinity };
      };
      // The item that comes next tells letters from numerals.
      const letter = asLetter(first);
      if (letter && peek(letter).length < peek(first).length) first = letter;
      if (first.couldBeText) {
        const { item, length } = peek(first);
        if (length === Infinity && !item.blocks) return undefined;
      }
      const { items, raw } = read(first);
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
    const { start = 1, type } = (node.attrs ?? {}) as {
      start?: number;
      type?: string;
    };
    const items = helpers.renderChildren(node.content ?? [], "\n");
    const list = isLateStart({ number: start, type })
      ? items.replace(/^(\S+) /, "$1  ")
      : items;
    const { previousNode, parentType, index = 0 } = context;
    const isFirst = start === 1 && !type;
    const above = previousNode?.type ?? "";
    // Only a list that starts with 1 may follow the text of a paragraph directly, and only one
    // with numbers another list.
    const isBelowText =
      (parentType ?? "").endsWith("Item") &&
      (/^(?:blockquote|callout|image)$/.test(above) ||
        (above === "paragraph" && index > 1) ||
        (above.endsWith("List") && !!type));
    return isBelowText && !isFirst ? `\n${list}` : list;
  },
});
