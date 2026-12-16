import { createServer } from "node:http";
import { getRequestListener, RequestError } from "@hono/node-server";
import type { McpHttpHandlerLike } from "./http";
import { jsonRpcError } from "./responses";

export type McpNodeServer = {
  port: number;
  /** Stops listening, drains requests, then closes the SDK handler. */
  close(): Promise<void>;
};

/** Serves the fetch-shaped handler over node:http; streaming (SSE) responses are handled by the adapter. */
export async function createMcpNodeServer(
  handler: McpHttpHandlerLike,
  options: {
    port: number;
    host: string;
    onError?: (error: Error) => void;
    /** Trust the direct-client X-Forwarded-For hop only from a controlled proxy. */
    trustProxy?: boolean;
  },
): Promise<McpNodeServer> {
  let closing = false;
  // The SDK's toNodeHandler buffers the entire body before our authentication gate.
  const listener = getRequestListener(
    (request, { incoming }) => {
      if (closing)
        return jsonRpcError(503, -32000, "server shutting down", {
          connection: "close",
        });
      const socketAddress = incoming.socket.remoteAddress?.replace(
        /^::ffff:/,
        "",
      );
      // A trusted single proxy appends the direct client address as the right-most hop.
      const directClient = request.headers
        .get("x-forwarded-for")
        ?.split(",")
        .at(-1)
        ?.trim();
      const clientAddress =
        options.trustProxy && directClient ? directClient : socketAddress;
      return handler.fetch(request, { clientAddress });
    },
    {
      overrideGlobalObjects: false,
      errorHandler(error) {
        if (error instanceof RequestError)
          return jsonRpcError(400, -32600, "invalid request");
        options.onError?.(
          error instanceof Error ? error : new Error(String(error)),
        );
        return jsonRpcError(500, -32603, "internal server error");
      },
    },
  );
  const server = createServer((request, response) => {
    void listener(request, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("mcp-server bind failed");
  let closePromise: Promise<void> | undefined;
  return {
    port: address.port,
    close: () => {
      if (closePromise) return closePromise;
      closing = true;
      closePromise = (async () => {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
        await handler.close();
      })();
      return closePromise;
    },
  };
}
