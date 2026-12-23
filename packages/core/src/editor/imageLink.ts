import type { JSONContent } from "@tiptap/core";
import { isAllowedUri } from "@tiptap/extension-link";

/** The address a linked picture may open, by the rule text links follow, else null. */
export function imageLink(href: unknown): string | null {
  return typeof href === "string" && href !== "" && isAllowedUri(href)
    ? href
    : null;
}

/** A picture cannot carry the link mark, so the link becomes an attribute of it. */
export function withImageLink(
  image: JSONContent,
  link: Record<string, unknown> | undefined,
): JSONContent {
  if (!link?.href) return image;
  // Browsers show the link's title where the picture has none of its own.
  const titles: unknown[] = [image.attrs?.title, link.title];
  const title = titles.find((value) => typeof value === "string" && value);
  return {
    ...image,
    attrs: { ...image.attrs, title: title ?? null, href: link.href },
  };
}
