import { expect, it, vi } from "vitest";
import type { LaunchOptions } from "playwright-core";
import { launchChromium } from "./render";

const launch = vi.hoisted(() => vi.fn<(options: LaunchOptions) => void>());
vi.mock("playwright-core", () => ({ chromium: { launch } }));
vi.mock("~/env", () => ({
  env: { WEAVER_CHROMIUM_PATH: "/usr/bin/chromium" },
}));

it("requires the Chromium sandbox and keeps the server environment private", async () => {
  vi.stubEnv("AUTH_SECRET", "fake-secret");
  try {
    await launchChromium();
    const [options] = launch.mock.calls[0]!;
    expect(options).toMatchObject({
      executablePath: "/usr/bin/chromium",
      chromiumSandbox: true,
    });
    expect(options.env).toBeDefined();
    expect(options.env).not.toHaveProperty("AUTH_SECRET");
    expect(options.args ?? []).not.toContain("--no-sandbox");
  } finally {
    vi.unstubAllEnvs();
  }
});
