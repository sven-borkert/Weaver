import type { MouseEvent } from "react";
import { toast } from "sonner";

/**
 * Click handler of a menu that holds ZIP links: a browser does not show why a
 * download was refused, so the server is asked first.
 */
export function checkArchiveDownload(event: MouseEvent): void {
  const link = (event.target as Element).closest<HTMLAnchorElement>(
    "a[data-archive-download]",
  );
  if (!link) return;
  event.preventDefault();
  void startArchiveDownload(link.href, link.download);
}

export async function startArchiveDownload(
  href: string,
  fileName: string,
): Promise<void> {
  const check = await fetch(href, { method: "HEAD" }).catch(() => null);
  if (check?.status === 429) {
    toast.error(
      "Too many downloads are running. Try again when one has finished.",
    );
    return;
  }
  const link = document.createElement("a");
  link.href = href;
  link.download = fileName;
  link.click();
}
