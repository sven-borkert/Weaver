import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { runGitRemoteCommand, type GitRemoteCommand } from "./remoteCommand";

it.each(["TIMEOUT", "CANCELLED"] as const)(
  "kills the command process group on %s",
  async (reason) => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "weaver-remote-command-"),
    );
    const controller = new AbortController();
    const timer =
      reason === "CANCELLED"
        ? setTimeout(() => controller.abort(), 50)
        : undefined;
    try {
      const result = await runGitRemoteCommand({
        executable: "git",
        args: ["-c", "alias.wait=!sleep 30", "wait"],
        cwd: directory,
        env: {
          PATH: "/usr/bin:/bin",
          NODE_ENV: "test",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
        signal: controller.signal,
        timeoutMs: reason === "TIMEOUT" ? 50 : 2000,
      });
      expect(result.stopped).toBe(reason);
      expect(result.code).not.toBe(0);
    } finally {
      clearTimeout(timer);
      await rm(directory, { recursive: true, force: true });
    }
  },
  3000,
);

it("stops a command whose result or output grows too large", async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "weaver-remote-command-"),
  );
  const run = (shell: string, limits: Partial<GitRemoteCommand>) =>
    runGitRemoteCommand({
      executable: "git",
      args: ["-c", `alias.wait=!${shell}`, "wait"],
      cwd: directory,
      env: {
        PATH: "/usr/bin:/bin",
        NODE_ENV: "test",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
      timeoutMs: 5000,
      ...limits,
    });
  try {
    let checks = 0;
    expect(
      await run("sleep 30", { withinLimits: async () => ++checks < 2 }),
    ).toMatchObject({ stopped: "REMOTE_TOO_LARGE" });
    let received = 0;
    expect(
      await run("yes", {
        onStdout: (chunk) => (received += chunk.length) < 100_000,
      }),
    ).toMatchObject({ stopped: "REMOTE_TOO_LARGE", stdout: "" });
    expect(received).toBeGreaterThanOrEqual(100_000);
    // A check that fails, for example on a file that was just renamed, stops nothing.
    expect(
      await run("sleep 1", {
        withinLimits: async () => {
          throw new Error("vanished");
        },
      }),
    ).toMatchObject({ code: 0 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 10_000);
