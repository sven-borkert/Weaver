import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handler: vi.fn<(request: Request) => Promise<Response>>(),
  findUser: vi.fn(),
  emit: vi.fn(),
  track: vi.fn<(task: Promise<unknown>) => void>(),
}));
vi.mock("~/server/auth", () => ({ auth: { handler: mocks.handler } }));
vi.mock("~/env", () => ({ env: { WEAVER_AUTH_TRUST_PROXY: true } }));
vi.mock("@weaver/db", () => ({ db: { user: { findUnique: mocks.findUser } } }));
vi.mock("@weaver/core/diagnostics/writer", () => ({
  emitDiagnostic: mocks.emit,
  trackDiagnosticTask: mocks.track,
}));

import {
  noteRefusedSignIn,
  noteSingleSignOn,
} from "~/server/auth/signInEvents";
import { GET, POST } from "./route";

describe("failed password sign-in", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([400, 415, 429])(
    "records a %i refusal without reading the body or asking for the account",
    async (status) => {
      mocks.handler.mockResolvedValue(new Response(null, { status }));
      const request = new Request("http://localhost/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "203.0.113.9",
        },
        body: JSON.stringify({ email: "someone@example.test" }),
      });
      const clone = vi.spyOn(request, "clone");

      expect((await POST(request)).status).toBe(status);

      const events = [
        ...mocks.emit.mock.calls.map(([event]) => event as object),
        ...(await Promise.all(mocks.track.mock.calls.map(([task]) => task))),
      ];
      expect(events).toEqual([
        expect.objectContaining({
          event: "auth.signin.failed",
          statusCode: status,
          details: { method: "password", address: "203.0.113.9" },
        }),
      ]);
      expect(events[0]).not.toHaveProperty("userId", expect.anything());
      expect(clone).not.toHaveBeenCalled();
      expect(request.bodyUsed).toBe(false);
      expect(mocks.findUser).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["never answers", () => new Promise(() => undefined)],
    ["fails", () => Promise.reject(new Error("database down"))],
  ])("answers at once when the account lookup %s", async (_name, lookup) => {
    mocks.findUser.mockImplementation(lookup);
    mocks.handler.mockImplementation(async (request) => {
      noteRefusedSignIn(request, "Someone@example.test");
      return new Response("refused", { status: 401 });
    });

    const response = await POST(
      new Request("http://localhost/api/auth/sign-in/email", {
        method: "POST",
      }),
    );

    expect(response.status).toBe(401);
    expect(await response.text()).toBe("refused");
    expect(mocks.findUser).toHaveBeenCalledWith({
      where: { email: "someone@example.test" },
      select: { id: true },
    });
  });
});

describe("failed single sign-on", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it.each(["", "/weaver"])(
    "names the account that the provider confirmed (base path %j)",
    async (basePath) => {
      vi.stubEnv("NEXT_PUBLIC_BASE_PATH", basePath);
      const login = "http://localhost/login";
      mocks.handler
        .mockImplementationOnce(async (request) => {
          noteSingleSignOn(request, "user-1");
          return Response.redirect(`${login}?error=BANNED_USER`);
        })
        .mockResolvedValueOnce(
          Response.redirect(`${login}?error=access_denied`),
        );
      const callback = () =>
        GET(
          new Request(
            "http://localhost/api/auth/callback/oidc?code=c&state=s",
            {
              headers: { "x-real-ip": "203.0.113.9" },
            },
          ),
        );

      await callback();
      await callback();

      const failed = (code: string, userId: string | undefined) =>
        expect.objectContaining({
          event: "auth.signin.failed",
          userId,
          details: { method: "oidc", address: "203.0.113.9", code },
        }) as unknown;
      expect(mocks.emit.mock.calls).toEqual([
        [failed("BANNED_USER", "user-1")],
        [failed("access_denied", undefined)],
      ]);
    },
  );
});
