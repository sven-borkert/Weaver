import type { MarkdownToken } from "@tiptap/core";
import { OrderedList } from "@tiptap/extension-list";
import {
  itemParagraph,
  MAX_LINES_TO_SECOND_ITEM,
  readItemBlocks,
  readListItems,
} from "./listItems";
import {
  asLetter,
  isLateStart,
  orderedItemHead,
  type OrderedItemHead,
} from "./listMarkers";
import { SourceLines } from "./sourceLines";

/** The last item of the last list among the blocks read so far, which a list below other text continues. */
const lastItems = new WeakMap<MarkdownToken[], OrderedItemHead>();

// marked's own reader refuses letters and the two columns blocks in an item are saved with.
export const MarkdownOrderedList = OrderedList.extend({
  markdownTokenizer: {
    name: "orderedList",
    level: "block",
    start: () => -1,
    tokenize: (src, tokens, lexer) => {
      const lines = new SourceLines(src);
      const read = (first: OrderedItemHead, maxLines?: number) =>
        readListItems(lines, first, orderedItemHead, maxLines);
      const line = lines.at(0) ?? "";
      const last = lastItems.get(tokens);
      const next = last?.type ? orderedItemHead(line, last) : undefined;
      let first = next?.content
        ? { ...next, couldBeText: false }
        : orderedItemHead(line);
      if (!first) return undefined;
      const maxLines = first.couldBeText ? MAX_LINES_TO_SECOND_ITEM : undefined;
      /** The first item from `first` on, and its length if a second one follows. */
      const peek = (first: OrderedItemHead) => {
        const [item, second] = read(first, maxLines).items;
        return { item: item!, length: second ? item!.raw.length : Infinity };
      };
      // The item that comes next tells letters from numerals.
      const letter = next?.content ? undefined : asLetter(first);
      if (letter && peek(letter).length < peek(first).length) first = letter;
      if (first.couldBeText) {
        const { item, length } = peek(first);
        if (length === Infinity && !item.blocks) return undefined;
      }
      const { items, raw } = read(first);
      lastItems.set(tokens, items.at(-1)!.head);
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
            ...readItemBlocks(blocks, lexer),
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
