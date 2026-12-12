import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(
  (): {
    query: { data: unknown; error: unknown; isLoading: boolean };
  } => ({
    query: { data: undefined, error: null, isLoading: false },
  }),
);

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
      document: { list: { invalidate: vi.fn() } },
      folder: { tree: { invalidate: vi.fn() } },
      project: { get: { invalidate: vi.fn() } },
    }),
    log: {
      append: {
        useMutation: () => ({ isPending: false, mutate: vi.fn() }),
      },
    },
  },
}));

import ProjectLogPage from "./page";

const project = {
  id: "p1",
  name: "Atlas",
  myRole: "Editor",
  logEnabled: true,
  logAiCorrection: false,
};

describe("ProjectLogPage", () => {
  beforeEach(() => {
    mocked.query = { data: project, error: null, isLoading: false };
  });

  it("offers the form to an Editor", () => {
    const html = renderToStaticMarkup(<ProjectLogPage />);
    expect(html).toContain("Append an update");
    expect(html).toContain("Add to log");
    expect(html).toContain("<textarea");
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
});
