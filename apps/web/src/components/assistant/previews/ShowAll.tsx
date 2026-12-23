"use client";

import { useState } from "react";
import { Button } from "~/components/ui/button";

/** Starts with `limit` items; `showAll` is the button for the rest, if any. */
export function useShowAll<T>(
  items: readonly T[],
  limit: number,
  noun: string,
) {
  const [expanded, setExpanded] = useState(false);
  const complete = expanded || items.length <= limit;
  return {
    shown: complete ? items : items.slice(0, limit),
    showAll: complete ? null : (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="border-line w-full rounded-none border-t text-[12px]"
        onClick={() => setExpanded(true)}
      >
        {`Show all ${items.length.toLocaleString("en-US")} ${noun}`}
      </Button>
    ),
  };
}
