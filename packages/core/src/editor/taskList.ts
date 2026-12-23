import TaskList from "@tiptap/extension-task-list";
import { readListItems } from "./listItems";
import { taskItemHead } from "./listMarkers";
import { SourceLines } from "./sourceLines";

// The stock reader splits the rest of the document at every item and reads only one line of its text.
export const MarkdownTaskList = TaskList.extend({
  markdownTokenizer: {
    name: "taskList",
    level: "block",
    start: () => -1,
    tokenize: (src, _tokens, lexer) => {
      const lines = new SourceLines(src);
      const first = taskItemHead(lines.at(0) ?? "");
      if (!first) return undefined;
      const { items, raw } = readListItems(lines, first, taskItemHead);
      return {
        type: "taskList",
        items: items.map(({ head, raw, text, blocks }) => ({
          type: "taskItem",
          raw,
          mainContent: text,
          indentLevel: head.indent,
          checked: head.checked,
          text,
          tokens: lexer.inlineTokens(text),
          nestedTokens: blocks ? lexer.blockTokens(blocks) : undefined,
        })),
        raw,
      };
    },
  },
});
