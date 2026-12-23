import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreError } from "@weaver/core/errors";
import { projectApiRoute } from "@weaver/core/projectApi/contracts";

vi.mock("@weaver/db", () => ({ db: {} }));
vi.mock("~/env", () => ({ env: { WEAVER_AUTH_TRUST_PROXY: true } }));
vi.mock("@weaver/core/security/projectMachine", () => ({
  resolveProjectMachineContext: vi.fn(),
}));
vi.mock("@weaver/core/projectApi/rateLimit", () => ({
  admitProjectMachineRequest: vi.fn(),
}));
vi.mock("@weaver/core/projectApi/audit", () => ({
  recordProjectApiAudit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@weaver/core/projectApi/queries", () => ({
  queryProjectMachineContent: vi.fn(async () => ({
    items: [],
    nextCursor: null,
  })),
}));
vi.mock("@weaver/core/services/projectApi", () => ({
  publishProjectMachineContent: vi.fn(),
}));
vi.mock("@weaver/core/diagnostics/writer", () => ({
  emitDiagnostic: vi.fn(),
  captureError: vi.fn(),
}));

import { emitDiagnostic } from "@weaver/core/diagnostics/writer";
import { resolveProjectMachineContext } from "@weaver/core/security/projectMachine";
import { handleProjectApiRequest } from "./dispatch";

const projectId = "11111111-1111-4111-8111-111111111111";

describe("machine API admission", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("limits failed attempts by source without ever refusing a valid key", async () => {
    vi.mocked(resolveProjectMachineContext).mockImplementation(
      async (_db, authorization) => {
        if (authorization !== "Bearer good")
          throw new CoreError("UNAUTHORIZED");
        return {
          kind: "projectMachine",
          projectId,
          keyId: "key",
          name: "Key",
          policyVersion: 1,
        };
      },
    );
    const route = projectApiRoute("documents");
    const send = (token: string, address = "192.0.2.40") =>
      handleProjectApiRequest(
        new Request(`http://localhost/api/v1/projects/${projectId}/documents`, {
          headers: {
            authorization: `Bearer ${token}`,
            "x-real-ip": address,
          },
        }),
        { projectId },
        route,
      );
    const rejections = () =>
      vi
        .mocked(emitDiagnostic)
        .mock.calls.filter(
          ([event]) => event.event === "project_api.request.rejected",
        ).length;

    for (let i = 0; i < 240; i++)
      expect((await send(`fake-${i}`)).status).toBe(401);
    const limited = await send("fake-240");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(rejections()).toBe(240);

    expect((await send("good")).status).toBe(200);
    expect((await send("fake", "192.0.2.41")).status).toBe(401);
  });
});
