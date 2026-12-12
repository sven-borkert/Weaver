import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settingsInvalidate: vi.fn(),
  documentInvalidate: vi.fn(),
  folderInvalidate: vi.fn(),
  projectInvalidate: vi.fn(),
  options: {} as Record<
    "enable" | "update" | "disable",
    { onSuccess?: () => void } | undefined
  >,
}));

vi.mock("~/trpc/react", () => {
  const mutation = (name: "enable" | "update" | "disable") => ({
    useMutation: (options: { onSuccess?: () => void } = {}) => {
      mocks.options[name] = options;
      return { isPending: false, mutate: vi.fn(), reset: vi.fn() };
    },
  });
  const query = (data: unknown) => ({
    useQuery: () => ({ data, error: null, isLoading: false, refetch: vi.fn() }),
  });
  return {
    api: {
      useUtils: () => ({
        log: { settings: { invalidate: mocks.settingsInvalidate } },
        document: { list: { invalidate: mocks.documentInvalidate } },
        folder: { tree: { invalidate: mocks.folderInvalidate } },
        project: { get: { invalidate: mocks.projectInvalidate } },
      }),
      log: {
        settings: query(undefined),
        enable: mutation("enable"),
        update: mutation("update"),
        disable: mutation("disable"),
      },
      folder: {
        tree: query({
          folders: ["logs"],
          folderNames: { logs: "Logs" },
          untrackedFolders: [],
        }),
      },
    },
  };
});

import { LogSettings } from "./LogCard";
import type { RouterOutputs } from "~/trpc/react";

type Settings = RouterOutputs["log"]["settings"];

const base: Settings = {
  projectId: "p1",
  enabled: false,
  revision: 0,
  folderPath: "",
  yearMonth: true,
  timestamps: true,
  includeAuthor: false,
  correctWithAi: false,
  enabledAt: null,
  routeReady: false,
  folderExists: true,
};
const on: Settings = {
  ...base,
  enabled: true,
  revision: 3,
  folderPath: "logs",
  routeReady: true,
  enabledAt: new Date("2026-12-12"),
};

const render = (settings: Settings, isOwner: boolean) =>
  renderToStaticMarkup(
    <LogSettings projectId="p1" isOwner={isOwner} settings={settings} />,
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.options.enable = undefined;
  mocks.options.update = undefined;
  mocks.options.disable = undefined;
});

it("offers Enable to an Owner of a project without a log and mentions the missing route", () => {
  const html = render(base, true);
  expect(html).toContain("Enable log");
  expect(html).toContain("Project root");
  expect(html).toContain("No AI route");
});

it("shows a Maintainer the state but no Enable button", () => {
  const html = render(base, false);
  expect(html).not.toContain("Enable log");
  expect(html).toContain("A project Owner can enable it.");
});

it("shows the checkboxes and Owner controls when enabled", () => {
  const html = render(on, true);
  expect(html).toContain("Organize pages by year and month");
  expect(html).toContain("Add a timestamp to each update");
  expect(html).toContain("Prefix updates with the submitter");
  expect(html).toContain("Correct updates with AI");
  expect(html).toContain("AI route ready");
  expect(html).toContain("Disable");
  expect(html).toContain("Save");
});

it("hides Owner controls from a Maintainer", () => {
  const html = render(on, false);
  expect(html).not.toContain("Disable");
  expect(html).not.toContain("Save");
});

it("warns when the configured folder no longer exists", () => {
  const html = render({ ...on, folderExists: false }, true);
  expect(html).toContain("no longer exists");
});

it("lets an Owner save a replacement folder when the configured folder is missing", () => {
  const html = render({ ...on, folderExists: false }, true);
  const save = /<button[^>]*>Save<\/button>/.exec(html)?.[0];
  expect(save).toBeDefined();
  expect(save).not.toContain('disabled=""');
});

it("refreshes project.get after enabling, updating or disabling the log", () => {
  render(base, true);
  mocks.options.enable?.onSuccess?.();
  mocks.options.update?.onSuccess?.();
  mocks.options.disable?.onSuccess?.();
  expect(mocks.projectInvalidate).toHaveBeenCalledTimes(3);
  expect(mocks.projectInvalidate).toHaveBeenCalledWith({ projectId: "p1" });
});
