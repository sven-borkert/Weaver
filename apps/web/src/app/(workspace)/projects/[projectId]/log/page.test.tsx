import { renderToStaticMarkup } from "react-dom/server";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const project = vi.hoisted(() => ({
  id: "p1",
  name: "Atlas",
  myRole: "Editor",
  logEnabled: true,
  logAiCorrection: false,
}));

const mocked = vi.hoisted(() => ({
  query: { data: project, error: null, isLoading: false },
  invalidateDetail: vi.fn(),
  invalidateHistory: vi.fn(),
  invalidateProject: vi.fn(),
  conflict: false,
  pending: false,
  mutate: vi.fn(),
  guard: vi.fn(),
}));
vi.mock("~/lib/use-unsaved-changes-guard", () => ({
  useUnsavedChangesGuard: mocked.guard,
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ projectId: "p1" }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));
vi.mock("~/trpc/react", () => ({
  api: {
    project: { get: { useQuery: () => mocked.query } },
    useUtils: () => ({
      document: {
        list: { invalidate: vi.fn() },
        get: { invalidate: mocked.invalidateDetail },
        history: { invalidate: mocked.invalidateHistory },
      },
      folder: { tree: { invalidate: vi.fn() } },
      project: { get: { invalidate: mocked.invalidateProject } },
    }),
    log: {
      append: {
        useMutation: (options: {
          onSuccess: (result: unknown, input: unknown) => void;
          onError: (error: unknown, input: unknown) => void;
        }) => ({
          isPending: mocked.pending,
          mutate: (input: unknown) => {
            mocked.mutate(input);
            if (mocked.conflict) {
              options.onError(
                { data: { code: "CONFLICT" }, message: "Settings changed" },
                input,
              );
            } else {
              options.onSuccess(
                {
                  documentId: "day-page",
                  title: "Today's log",
                  correctionWarning: false,
                },
                input,
              );
            }
          },
        }),
      },
    },
  },
}));

import ProjectLogPage from "./page";

describe("ProjectLogPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.conflict = false;
    mocked.pending = false;
    mocked.query = { data: project, error: null, isLoading: false };
  });

  it("offers the form to an Editor", () => {
    const html = renderToStaticMarkup(<ProjectLogPage />);
    expect(html).toContain("Append an update");
    expect(html).toContain("Add to log");
  });

  it("notes that AI correction is on", () => {
    mocked.query = {
      data: { ...project, logAiCorrection: true },
      error: null,
      isLoading: false,
    };
    expect(renderToStaticMarkup(<ProjectLogPage />)).toContain(
      "AI correction is on",
    );
  });

  it("blocks a Viewer", () => {
    mocked.query = {
      data: { ...project, myRole: "Viewer" },
      error: null,
      isLoading: false,
    };
    const html = renderToStaticMarkup(<ProjectLogPage />);
    expect(html).toContain("You need write access to add log entries");
    expect(html).not.toContain("<textarea");
  });

  it("shows the disabled message when the log is off", () => {
    mocked.query = {
      data: { ...project, logEnabled: false },
      error: null,
      isLoading: false,
    };
    expect(renderToStaticMarkup(<ProjectLogPage />)).toContain(
      "The log is not enabled for this project",
    );
  });

  it("offers the same form to an Owner", () => {
    mocked.query = {
      data: { ...project, myRole: "Owner" },
      error: null,
      isLoading: false,
    };
    expect(renderToStaticMarkup(<ProjectLogPage />)).toContain("Add to log");
  });

  describe("submitting an entry", () => {
    let renderer: ReactTestRenderer;
    const textarea = () => renderer.root.findByType("textarea");
    const submit = () =>
      act(async () => {
        (renderer.root.findByType("button").props.onClick as () => void)();
      });

    beforeEach(async () => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      await act(async () => {
        renderer = create(<ProjectLogPage />);
      });
      await act(async () => {
        (textarea().props.onChange as (event: unknown) => void)({
          target: { value: "A second update" },
        });
      });
    });

    afterEach(async () => {
      await act(async () => renderer.unmount());
      vi.unstubAllGlobals();
    });

    it("guards typed text until it is sent", async () => {
      expect(mocked.guard).toHaveBeenLastCalledWith(true);
      await submit();
      expect(mocked.guard).toHaveBeenLastCalledWith(false);
    });

    it("keeps guarding the text when it could not be sent", async () => {
      mocked.conflict = true;
      await submit();
      expect(mocked.guard).toHaveBeenLastCalledWith(true);
    });

    it("keeps the field focusable but read-only while the entry is saved", async () => {
      mocked.pending = true;
      await act(async () => renderer.update(<ProjectLogPage />));
      expect(textarea().props.readOnly).toBe(true);
      expect(textarea().props.disabled).toBeUndefined();
      await submit();
      expect(mocked.mutate).not.toHaveBeenCalled();
    });

    it("keeps an over-long paste and explains why it cannot be added", async () => {
      const value = "x".repeat(20_005);
      await act(async () => {
        (textarea().props.onChange as (event: unknown) => void)({
          target: { value },
        });
      });
      expect(textarea().props.value).toBe(value);
      expect(renderer.root.findByProps({ role: "alert" }).children).toEqual(
        expect.arrayContaining(["5", "characters"]),
      );
      expect(renderer.root.findByType("button").props.disabled).toBe(true);
      await submit();
      expect(mocked.mutate).not.toHaveBeenCalled();
    });

    it("refreshes the saved day page and history before the success link is used", async () => {
      await submit();
      const input = { projectId: "p1", documentId: "day-page" };
      expect(mocked.invalidateDetail).toHaveBeenCalledWith(input);
      expect(mocked.invalidateHistory).toHaveBeenCalledWith(input);
      expect(textarea().props.value).toBe("");
      expect(renderer.root.findByType("a").props.href).toBe(
        "/projects/p1/documents/day-page",
      );
    });

    it("refreshes the AI indicator after a conflict and preserves the draft even if the log is disabled", async () => {
      mocked.conflict = true;
      await submit();
      expect(mocked.invalidateProject).toHaveBeenCalledWith({
        projectId: "p1",
      });
      expect(mocked.invalidateDetail).not.toHaveBeenCalled();
      mocked.query.data = { ...project, logAiCorrection: true };
      await act(async () => renderer.update(<ProjectLogPage />));
      expect(JSON.stringify(renderer.toJSON())).toContain(
        "AI correction is on",
      );
      expect(textarea().props.value).toBe("A second update");
      mocked.query.data = { ...project, logEnabled: false };
      await act(async () => renderer.update(<ProjectLogPage />));
      expect(textarea().props.value).toBe("A second update");
      expect(textarea().props.readOnly).toBe(true);
      expect(renderer.root.findAllByType("button")).toHaveLength(0);
    });
  });
});
