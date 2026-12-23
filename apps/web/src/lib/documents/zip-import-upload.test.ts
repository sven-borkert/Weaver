import { afterEach, expect, it, vi } from "vitest";
import {
  uploadArchiveDocument,
  uploadArchiveFolders,
} from "./zip-import-upload";

const limited = () =>
  Response.json(
    { error: "limited" },
    {
      status: 429,
      headers: { "retry-after": "60", "x-weaver-archive": "rate-limited" },
    },
  );
const busy = () =>
  Response.json(
    { error: "archive import is busy" },
    {
      status: 503,
      headers: { "retry-after": "5", "x-weaver-archive": "busy" },
    },
  );
const destination = { projectId: "project", folderPath: [], icons: [] };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("waits once, then resubmits the identical entry after a pre-write refusal", async () => {
  vi.useFakeTimers();
  const post = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(limited())
    .mockResolvedValueOnce(
      Response.json({ id: "document", title: "Plan", path: "plan.md" }),
    );
  vi.stubGlobal("fetch", post);
  const onWait = vi.fn();
  const result = uploadArchiveDocument({
    ...destination,
    onWait,
    folderNames: {},
    kind: "markdown",
    fileName: "plan.md",
    text: "# Plan",
    images: [],
    target: { mode: "create" },
  });
  await vi.advanceTimersByTimeAsync(59_999);
  expect(onWait).toHaveBeenCalledWith(60, false);
  expect(post).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toMatchObject({ id: "document" });
  expect(onWait).toHaveBeenLastCalledWith(0, false);
  expect(post.mock.calls[1]![1]?.body).toBe(post.mock.calls[0]![1]?.body);
});

it("passes on the warnings about the imported document", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        id: "document",
        title: "Plan",
        path: "plan.md",
        warnings: ["Footnotes are shown as text."],
      }),
    ),
  );
  await expect(
    uploadArchiveDocument({
      ...destination,
      folderNames: {},
      kind: "markdown",
      fileName: "plan.md",
      text: "# Plan",
      images: [],
      target: { mode: "create" },
    }),
  ).resolves.toEqual({
    id: "document",
    title: "Plan",
    path: "plan.md",
    warnings: ["Footnotes are shown as text."],
  });
});

it("cancels the delay and never retries when the dialog closes", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const post = vi.fn<typeof fetch>().mockResolvedValueOnce(limited());
  vi.stubGlobal("fetch", post);
  const result = uploadArchiveFolders({
    ...destination,
    folderMetadata: {},
    signal: controller.signal,
  });
  await vi.advanceTimersByTimeAsync(1);
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(vi.getTimerCount()).toBe(0);
  expect(post).toHaveBeenCalledTimes(1);
});

it("does not replay a generic 429 or an ambiguous network error", async () => {
  const post = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(
        { error: "busy" },
        { status: 429, headers: { "retry-after": "1" } },
      ),
    )
    .mockRejectedValueOnce(new Error("network error"));
  vi.stubGlobal("fetch", post);
  const input = { ...destination, folderMetadata: {} };
  await expect(uploadArchiveFolders(input)).rejects.toThrow("busy");
  await expect(uploadArchiveFolders(input)).rejects.toThrow("network error");
  expect(post).toHaveBeenCalledTimes(2);
});

it("keeps waiting while other imports run", async () => {
  vi.useFakeTimers();
  const post = vi.fn<typeof fetch>();
  for (let i = 0; i < 3; i++) post.mockResolvedValueOnce(busy());
  post.mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", post);
  const onWait = vi.fn();
  const result = uploadArchiveFolders({
    ...destination,
    folderMetadata: {},
    onWait,
  });
  await vi.advanceTimersByTimeAsync(15_000);
  await expect(result).resolves.toBeUndefined();
  expect(post).toHaveBeenCalledTimes(4);
  expect(onWait).toHaveBeenCalledWith(5, true);
  expect(onWait).toHaveBeenLastCalledWith(0, true);
});

it("gives up after about two minutes of waiting", async () => {
  vi.useFakeTimers();
  const post = vi.fn<typeof fetch>(async () => busy());
  vi.stubGlobal("fetch", post);
  const result = expect(
    uploadArchiveFolders({ ...destination, folderMetadata: {} }),
  ).rejects.toThrow("archive import is busy");
  await vi.advanceTimersByTimeAsync(120_000);
  await result;
  expect(post).toHaveBeenCalledTimes(25);
  expect(vi.getTimerCount()).toBe(0);
});

it("does not replay a 503 that the route did not mark", async () => {
  const post = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json(
        { error: "unavailable" },
        { status: 503, headers: { "retry-after": "1" } },
      ),
    );
  vi.stubGlobal("fetch", post);
  await expect(
    uploadArchiveFolders({ ...destination, folderMetadata: {} }),
  ).rejects.toThrow("unavailable");
  expect(post).toHaveBeenCalledTimes(1);
});
