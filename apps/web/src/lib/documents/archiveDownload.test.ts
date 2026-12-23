import type { MouseEvent } from "react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";

import { checkArchiveDownload, startArchiveDownload } from "./archiveDownload";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const link = { href: "", download: "", click: vi.fn() };

function answer(status: number) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status }));
  vi.stubGlobal("document", { createElement: () => link });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("startArchiveDownload", () => {
  it("starts the download when the server has room for it", async () => {
    answer(204);

    await startArchiveDownload("/api/archive", "notes.zip");

    expect(fetch).toHaveBeenCalledWith("/api/archive", { method: "HEAD" });
    expect(link).toMatchObject({
      href: "/api/archive",
      download: "notes.zip",
    });
    expect(link.click).toHaveBeenCalledOnce();
  });

  it("says why nothing starts when too many downloads run", async () => {
    answer(429);

    await startArchiveDownload("/api/archive", "notes.zip");

    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("Too many downloads"),
    );
    expect(link.click).not.toHaveBeenCalled();
  });
});

describe("checkArchiveDownload", () => {
  it("leaves other menu entries alone", () => {
    const preventDefault = vi.fn();

    checkArchiveDownload({
      target: { closest: () => null },
      preventDefault,
    } as unknown as MouseEvent);

    expect(preventDefault).not.toHaveBeenCalled();
  });
});
