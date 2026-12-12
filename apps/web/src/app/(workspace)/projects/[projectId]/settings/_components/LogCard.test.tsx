import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settingsInvalidate: vi.fn(),
  settingsSetData: vi.fn(),
  documentInvalidate: vi.fn(),
  folderInvalidate: vi.fn(),
  projectInvalidate: vi.fn(),
  mutate: vi.fn(),
  toastError: vi.fn(),
  options: {} as Record<
    "enable" | "update" | "disable",
    | {
        onSuccess: (settings: Settings) => void;
        onError: (error: unknown) => void;
      }
    | undefined
  >,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: mocks.toastError },
}));

vi.mock("~/components/ui/select", () => {
  const container = ({ children }: { children: ReactNode }) => <>{children}</>;
  return {
    Select: container,
    SelectTrigger: container,
    SelectValue: () => null,
    SelectContent: container,
    SelectItem: container,
  };
});

vi.mock("~/trpc/react", () => {
  const mutation = (name: "enable" | "update" | "disable") => ({
    useMutation: (options: typeof mocks.options.update) => {
      mocks.options[name] = options;
      return { isPending: false, mutate: mocks.mutate };
    },
  });
  const query = (data: unknown) => ({
    useQuery: () => ({ data, error: null, isLoading: false, refetch: vi.fn() }),
  });
  return {
    api: {
      useUtils: () => ({
        log: {
          settings: {
            invalidate: mocks.settingsInvalidate,
            setData: mocks.settingsSetData,
          },
        },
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
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  mocks.options.enable = undefined;
  mocks.options.update = undefined;
  mocks.options.disable = undefined;
});

let renderer: ReactTestRenderer;
afterEach(async () => {
  if (renderer) await act(async () => renderer.unmount());
  vi.unstubAllGlobals();
});

const card = (settings: Settings) => (
  <LogSettings projectId="p1" isOwner settings={settings} />
);
const mount = (settings: Settings) =>
  act(async () => {
    renderer = create(card(settings));
  });
const button = (label: string) =>
  renderer.root
    .findAllByType("button")
    .find((node) => node.children.includes(label))!;
const click = (label: string) =>
  act(async () => {
    (button(label).props.onClick as () => void)();
  });
const checkbox = (label: string) =>
  renderer.root
    .findAllByType("label")
    .find((node) => node.children.includes(label))!
    .findByType("input");
const toggle = (label: string, checked: boolean) =>
  act(async () => {
    (checkbox(label).props.onChange as (event: unknown) => void)({
      target: { checked },
    });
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

it("enables Save only for a draft that differs, also when the folder is missing", async () => {
  await mount({ ...on, folderExists: false });
  expect(button("Save").props.disabled).toBe(true);
  const label = "Add a timestamp to each update";
  await toggle(label, false);
  expect(button("Save").props.disabled).toBe(false);
  await toggle(label, true);
  expect(button("Save").props.disabled).toBe(true);
});

it("shows the server's reason for a conflict", async () => {
  await mount(on);
  const message = "The project is busy. Wait a moment and try again.";
  await act(async () => {
    mocks.options.update?.onError({ data: { code: "CONFLICT" }, message });
  });
  expect(mocks.toastError).toHaveBeenCalledWith(message);
});

it("refreshes project.get after enabling, updating or disabling the log", () => {
  render(base, true);
  mocks.options.enable?.onSuccess(on);
  mocks.options.update?.onSuccess(on);
  mocks.options.disable?.onSuccess(base);
  expect(mocks.projectInvalidate).toHaveBeenCalledTimes(3);
  expect(mocks.projectInvalidate).toHaveBeenCalledWith({ projectId: "p1" });
});

it("keeps the original draft separate from refreshed settings until the Owner reloads", async () => {
  await mount(on);
  const timestampLabel = "Add a timestamp to each update";
  await toggle(timestampLabel, false);
  const newer = { ...on, revision: 4, folderPath: "", correctWithAi: true };
  await act(async () => renderer.update(card(newer)));
  expect(checkbox(timestampLabel).props.checked).toBe(false);
  expect(button("Save").props.disabled).toBe(true);
  expect(button("Disable").props.disabled).toBe(true);
  await click("Load latest settings");
  expect(checkbox(timestampLabel).props.checked).toBe(true);
  expect(checkbox("Correct updates with AI").props.checked).toBe(true);
  await toggle(timestampLabel, false);
  await click("Save");
  expect(mocks.mutate).toHaveBeenCalledWith(
    expect.objectContaining({
      expectedRevision: 4,
      folderPath: "",
      timestamps: false,
      correctWithAi: true,
    }),
  );
});

it("uses the saved options after disabling and re-enabling with unsaved edits", async () => {
  await mount(on);
  await toggle("Correct updates with AI", true);
  await click("Disable");
  const disabled = { ...on, enabled: false, revision: 4 };
  await act(async () => {
    mocks.options.disable?.onSuccess(disabled);
    renderer.update(card(disabled));
  });
  await click("Enable log");
  const enabled = { ...on, revision: 5 };
  await act(async () => {
    mocks.options.enable?.onSuccess(enabled);
    renderer.update(card(enabled));
  });
  expect(checkbox("Correct updates with AI").props.checked).toBe(false);
  expect(button("Save").props.disabled).toBe(true);
});

it("follows refreshed settings when clean, including after an accepted save", async () => {
  await mount(on);
  const updated = { ...on, revision: 4, includeAuthor: true };
  await act(async () => renderer.update(card(updated)));
  const author = "Prefix updates with the submitter's name";
  expect(checkbox(author).props.checked).toBe(true);
  await toggle(author, false);
  await click("Save");
  const saved = { ...updated, revision: 5, includeAuthor: false };
  await act(async () => {
    mocks.options.update?.onSuccess(saved);
    renderer.update(card(saved));
  });
  expect(checkbox(author).props.checked).toBe(false);
  expect(button("Save").props.disabled).toBe(true);
  await act(async () => renderer.update(card({ ...updated, revision: 6 })));
  expect(checkbox(author).props.checked).toBe(true);
});

it("shows folder validation errors at the picker and clears them after a layout change", async () => {
  await mount(on);
  const message = "Choose a shallower folder.";
  await act(async () => {
    mocks.options.update?.onError({
      data: { code: "BAD_REQUEST", field: "folderPath" },
      message,
    });
  });
  expect(renderer.root.findByProps({ role: "alert" }).children).toContain(
    message,
  );
  await toggle("Organize pages by year and month", false);
  expect(renderer.root.findAllByProps({ role: "alert" })).toHaveLength(0);
});
