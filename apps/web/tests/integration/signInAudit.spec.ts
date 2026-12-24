import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  flushDiagnostics,
  startDiagnosticWriter,
  stopDiagnosticWriter,
  waitForDiagnosticWriterReady,
} from "@weaver/core/diagnostics/writer";
import { invalidateDiagnosticsSettingsCache } from "@weaver/core/services/diagnosticsSettings";

import { getPrisma, makeUser, resetDb, TEST_PASSWORD } from "./_harness";
import { POST, GET } from "~/app/api/auth/[...all]/route";
import { auth } from "~/server/auth";
import { createPasswordChanger } from "@weaver/auth";

// The real web instance, so the wiring of both events is what runs here.
vi.unmock("~/server/auth");

const AUTH_URL = `${new URL(process.env.AUTH_URL ?? "http://localhost:3000").origin}/api/auth`;

function signIn(email: string, password: string, address = "203.0.113.9") {
  return POST(
    new Request(`${AUTH_URL}/sign-in/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: new URL(AUTH_URL).origin,
        "x-real-ip": address,
      },
      body: JSON.stringify({ email, password }),
    }),
  );
}

async function events(event: string) {
  await flushDiagnostics(true);
  return getPrisma().diagnosticEvent.findMany({ where: { event } });
}

describe("sign-in audit events", () => {
  beforeEach(async () => {
    await resetDb();
    invalidateDiagnosticsSettingsCache();
    startDiagnosticWriter({
      db: getPrisma(),
      runtime: "web",
      flushIntervalMs: 60_000,
    });
    await waitForDiagnosticWriterReady();
  });

  afterEach(async () => {
    await stopDiagnosticWriter();
    invalidateDiagnosticsSettingsCache();
  });

  it("records who signed in, how and from where", async () => {
    const user = await makeUser("User", "audit-ok");

    expect((await signIn(user.email, TEST_PASSWORD)).status).toBe(200);

    expect(await events("auth.signin.succeeded")).toEqual([
      expect.objectContaining({
        category: "auth",
        severity: "info",
        outcome: "ok",
        userId: user.id,
        // No proxy is trusted in this environment, so the header is ignored.
        details: { method: "password", address: "direct" },
      }),
    ]);
  });

  it("does not count a password change as a sign-in", async () => {
    const user = await makeUser("User", "audit-change");
    const login = await signIn(user.email, TEST_PASSWORD);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    await flushDiagnostics(true);
    await getPrisma().diagnosticEvent.deleteMany();
    const lastLogin = async () =>
      (await getPrisma().user.findUniqueOrThrow({ where: { id: user.id } }))
        .lastLoginAt;
    const signedInAt = await lastLogin();
    expect(signedInAt).toBeInstanceOf(Date);

    await createPasswordChanger(auth).change({
      headers: new Headers({ cookie }),
      currentPassword: TEST_PASSWORD,
      newPassword: `${TEST_PASSWORD}-next`,
    });

    expect(await events("auth.signin.succeeded")).toEqual([]);
    expect(await lastLogin()).toEqual(signedInAt);
  });

  it("names the account of a failed password sign-in, never the typed address", async () => {
    const user = await makeUser("User", "audit-wrong");
    const typed = "hunter2-typed-in-the-wrong-field@example.test";

    const known = await signIn(user.email.toUpperCase(), "wrong-password-123");
    const unknown = await signIn(typed, "wrong-password-123");

    expect(known.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await unknown.text()).toBe(await known.text());
    await vi.waitFor(async () =>
      expect(await events("auth.signin.failed")).toHaveLength(2),
    );
    const rows = await events("auth.signin.failed");
    for (const row of rows)
      expect(row).toMatchObject({
        severity: "warn",
        outcome: "denied",
        statusCode: 401,
        details: { method: "password", address: "direct" },
      });
    expect(rows.map((row) => row.userId).sort()).toEqual(
      [user.id, null].sort(),
    );
    const stored = JSON.stringify(rows);
    expect(stored).not.toContain(typed);
    expect(stored).not.toContain(user.email);
    expect(stored).not.toContain("wrong-password-123");
  });

  it.each([
    "application/x-www-form-urlencoded",
    "APPLICATION/X-WWW-Form-Urlencoded",
  ])(
    "names only the account that was tried for two email fields sent as %s",
    async (contentType) => {
      const first = await makeUser("User", "audit-first");
      const second = await makeUser("User", "audit-second");
      const send = (password: string) =>
        POST(
          new Request(`${AUTH_URL}/sign-in/email`, {
            method: "POST",
            headers: {
              "content-type": contentType,
              origin: new URL(AUTH_URL).origin,
            },
            body: new URLSearchParams([
              ["email", first.email],
              ["email", second.email],
              ["password", password],
            ]).toString(),
          }),
        );

      const refused = await send("wrong-password-123");
      await vi.waitFor(async () =>
        expect(await events("auth.signin.failed")).toHaveLength(1),
      );
      const [row] = await events("auth.signin.failed");

      // The right password shows which of the two Better Auth takes.
      const accepted = await send(TEST_PASSWORD);
      if (refused.status === 401) {
        const body = (await accepted.json()) as { user: { id: string } };
        expect(row!.userId).toBe(body.user.id);
      } else {
        expect(row!.userId).toBeNull();
      }
    },
  );

  it("names the account when a banned user's password was right", async () => {
    const user = await makeUser("User", "audit-banned");
    await getPrisma().user.update({
      where: { id: user.id },
      data: { banned: true },
    });

    expect((await signIn(user.email, TEST_PASSWORD)).status).toBe(403);

    await vi.waitFor(async () =>
      expect(await events("auth.signin.failed")).toEqual([
        expect.objectContaining({ userId: user.id, statusCode: 403 }),
      ]),
    );
  });

  it("records a failed single sign-on with its error code", async () => {
    const response = await GET(
      new Request(`${AUTH_URL}/callback/oidc?error=access_denied`, {
        headers: { accept: "text/html" },
      }),
    );

    expect(response.status).toBe(302);
    const code = new URL(
      response.headers.get("location")!,
      AUTH_URL,
    ).searchParams.get("error");
    expect(await events("auth.signin.failed")).toEqual([
      expect.objectContaining({
        outcome: "denied",
        userId: null,
        details: { method: "oidc", address: "direct", code },
      }),
    ]);
  });

  it("records a single sign-on that was refused before it began", async () => {
    const response = await POST(
      new Request(`${AUTH_URL}/sign-in/social`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: new URL(AUTH_URL).origin,
        },
        body: JSON.stringify({
          provider: "oidc",
          idToken: { token: "never-stored-token" },
        }),
      }),
    );

    expect(response.status).toBe(400);
    const rows = await events("auth.signin.failed");
    expect(rows).toEqual([
      expect.objectContaining({
        outcome: "denied",
        statusCode: 400,
        userId: null,
        details: { method: "oidc", address: "direct", code: "refused" },
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain("never-stored-token");
  });

  it("records a single sign-on that the session check refused at the callback", async () => {
    const user = await makeUser("User", "audit-gate");
    const login = await signIn(user.email, TEST_PASSWORD);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    await getPrisma().user.update({
      where: { id: user.id },
      data: { banned: true },
    });

    const response = await GET(
      new Request(`${AUTH_URL}/callback/oidc?code=abc&state=def`, {
        headers: { cookie },
      }),
    );

    expect(response.status).toBe(403);
    expect(await events("auth.signin.failed")).toEqual([
      expect.objectContaining({
        statusCode: 403,
        userId: null,
        details: { method: "oidc", address: "direct", code: "refused" },
      }),
    ]);
  });
});
