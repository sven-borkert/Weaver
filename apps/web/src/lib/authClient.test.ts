import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("forwards the signed consent query and leaves navigation to the form", async () => {
  const signed =
    "client_id=client&ba_param=client_id&ba_param=ba_param&sig=test";
  const location = {
    href: "http://localhost:3000/consent",
    origin: "http://localhost:3000",
    search: `?${signed}&extra=ignored`,
  };
  vi.stubGlobal("window", { location });
  const send = vi.fn<typeof fetch>(async () =>
    Response.json({ redirect: true, url: "http://127.0.0.1:4545/callback" }),
  );
  vi.stubGlobal("fetch", send);
  const { authClient } = await import("./authClient");
  const result = await authClient.oauth2.consent({ accept: true });
  const body = send.mock.calls[0]?.[1]?.body;
  if (typeof body !== "string") throw new Error("Expected a JSON request body");
  expect(JSON.parse(body)).toEqual({
    accept: true,
    oauth_query: signed,
  });
  expect(result.error).toBeNull();
  expect(result.data).toMatchObject({
    redirect: true,
    url: "http://127.0.0.1:4545/callback",
  });
  expect(location.href).toBe("http://localhost:3000/consent");
});
