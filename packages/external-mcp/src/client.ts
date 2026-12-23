import { anySignal } from "@weaver/config/abortSignals";
import { createPinnedFetch } from "@weaver/config/outboundFetch";
import {
  Client,
  SUPPORTED_PROTOCOL_VERSIONS,
  SdkError,
  SdkErrorCode,
  UnsupportedProtocolVersionError,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { ExternalMcpError } from "./errors";
import { boundExternalResult } from "./result";
import { createBoundedFetch, endpointUrl } from "./http";
import {
  isObject,
  jsonBytes,
  listToolDefinitions,
  validateArguments,
  validateOutput,
} from "./schemas";
import type { ExternalMcpTransport, JsonObject, RemoteCatalog } from "./types";

const SESSION_TERMINATION_TIMEOUT_MS = 2_000;
const MAX_CATALOG_BYTES = 1024 * 1024;

export function createExternalMcpTransport({
  fetchImpl,
}: {
  fetchImpl: typeof fetch;
}): ExternalMcpTransport {
  return {
    async open(options) {
      const timeoutMs = options.timeoutMs ?? 30000;
      if (
        !Number.isInteger(timeoutMs) ||
        timeoutMs < 5000 ||
        timeoutMs > 120000
      )
        throw new ExternalMcpError("INVALID_ARGUMENTS");
      const controller = new AbortController();
      const signal = anySignal([options.signal, controller.signal]);
      const guardedFetch = createPinnedFetch(fetchImpl, {
        rejectUnauthorized: !options.insecureTls,
      });
      const http = createBoundedFetch({
        ...options,
        signal,
        fetchImpl: guardedFetch,
      });
      let terminationFetch: typeof fetch | undefined;
      const client = new Client(
        { name: "weaver-external-mcp", version: "1" },
        {
          capabilities: {},
          inputRequired: { autoFulfill: false },
          versionNegotiation: { mode: "legacy" },
          listMaxPages: 20,
        },
      );
      const transport = new StreamableHTTPClientTransport(
        endpointUrl(options.endpoint),
        {
          fetch: (input, init) =>
            init?.method === "DELETE" && terminationFetch
              ? terminationFetch(input, { ...init, signal: undefined })
              : http.fetch(input, init),
          onInsufficientScope: "throw",
          reconnectionOptions: {
            maxRetries: 0,
            maxReconnectionDelay: 0,
            initialReconnectionDelay: 0,
            reconnectionDelayGrowFactor: 1,
          },
        },
      );
      let unsupportedProtocol = false;
      let initializeId: string | number | undefined;
      const send = transport.send.bind(transport);
      transport.send = async (message, options) => {
        if (
          "method" in message &&
          message.method === "initialize" &&
          "id" in message
        )
          initializeId = message.id;
        return send(message, options);
      };
      let receive: typeof transport.onmessage;
      Object.defineProperty(transport, "onmessage", {
        configurable: true,
        get: () => receive,
        set: (handler: typeof transport.onmessage) => {
          receive = handler
            ? (message) => {
                if (
                  "result" in message &&
                  message.id === initializeId &&
                  typeof message.result.protocolVersion === "string" &&
                  !SUPPORTED_PROTOCOL_VERSIONS.filter(
                    (v) => v < "2026-07-28",
                  ).includes(message.result.protocolVersion)
                )
                  unsupportedProtocol = true;
                handler(message);
              }
            : undefined;
        },
      });
      let closing: Promise<void> | undefined;
      let busy = false;
      let catalog: RemoteCatalog | undefined;
      function close(): Promise<void> {
        closing ??= (async () => {
          controller.abort();
          if (transport.sessionId) {
            // A failed handshake can already have aborted the SDK transport.
            terminationFetch = createBoundedFetch({
              ...options,
              signal: AbortSignal.timeout(SESSION_TERMINATION_TIMEOUT_MS),
              fetchImpl: guardedFetch,
            }).fetch;
            await transport.terminateSession().catch(() => undefined);
          }
          await client.close().catch(() => undefined);
        })();
        return closing;
      }
      async function run<T>(
        operation: (requestSignal: AbortSignal) => Promise<T>,
      ) {
        if (closing) throw new ExternalMcpError("CLOSED");
        if (busy) throw new ExternalMcpError("BUSY");
        busy = true;
        const requestSignal = anySignal([
          signal,
          AbortSignal.timeout(timeoutMs),
        ]);
        http.setSignal(requestSignal);
        try {
          requestSignal.throwIfAborted();
          return await operation(requestSignal);
        } catch (error) {
          if (error instanceof ExternalMcpError) throw error;
          if (
            error instanceof SdkError &&
            error.code === SdkErrorCode.InvalidResult
          )
            throw new ExternalMcpError("INVALID_RESULT");
          if (
            error instanceof SdkError &&
            error.code === SdkErrorCode.RequestTimeout
          )
            throw new ExternalMcpError("CANCELLED");
          if (
            unsupportedProtocol ||
            error instanceof UnsupportedProtocolVersionError ||
            (error instanceof SdkError &&
              error.code === SdkErrorCode.EraNegotiationFailed)
          )
            throw new ExternalMcpError("UNSUPPORTED_PROTOCOL");
          throw requestSignal.aborted
            ? new ExternalMcpError("CANCELLED")
            : new ExternalMcpError("TRANSPORT_ERROR", { cause: error });
        } finally {
          busy = false;
        }
      }
      try {
        await run((signal) =>
          client.connect(transport, { signal, timeout: timeoutMs }),
        );
      } catch (error) {
        await close();
        throw error;
      }
      async function discover(): Promise<RemoteCatalog> {
        return run(async (signal) => {
          catalog = undefined;
          http.reset(MAX_CATALOG_BYTES);
          const tools: unknown[] = [];
          const resources: JsonObject[] = [];
          let pages = 0;
          for (const kind of ["tools", "resources"] as const) {
            if (
              kind === "resources" &&
              !client.getServerCapabilities()?.resources
            )
              continue;
            let cursor: string | undefined;
            const seen = new Set<string>();
            do {
              if (++pages > 20) throw new ExternalMcpError("INVALID_CATALOG");
              const params = cursor === undefined ? {} : { cursor };
              const requestOptions = { signal, timeout: timeoutMs };
              if (kind === "tools") {
                const page = await client.request(
                  { method: "tools/list", params },
                  requestOptions,
                );
                tools.push(...page.tools);
                if (tools.length > 500)
                  throw new ExternalMcpError("INVALID_CATALOG");
                cursor = page.nextCursor;
              } else {
                const page = await client.request(
                  { method: "resources/list", params },
                  requestOptions,
                );
                for (const resource of page.resources) {
                  if (
                    !isObject(resource) ||
                    jsonBytes(resource) > 65536 ||
                    resources.length >= 500
                  )
                    throw new ExternalMcpError("INVALID_CATALOG");
                  resources.push(resource);
                }
                cursor = page.nextCursor;
              }
              if (cursor !== undefined) {
                if (seen.has(cursor))
                  throw new ExternalMcpError("INVALID_CATALOG");
                seen.add(cursor);
              }
            } while (cursor !== undefined);
          }
          const serverInfo = client.getServerVersion();
          const protocolVersion = client.getNegotiatedProtocolVersion();
          if (!isObject(serverInfo) || !protocolVersion)
            throw new ExternalMcpError("INVALID_CATALOG");
          catalog = {
            canonicalEndpoint: http.canonicalEndpoint,
            serverInfo,
            protocolVersion,
            tools: listToolDefinitions(tools),
            resources,
          };
          return structuredClone(catalog);
        });
      }
      return {
        discover,
        async call(input) {
          if (!catalog) await discover();
          return run(async (signal) => {
            const tool = catalog?.tools.find(
              (tool) => tool.name === input.name,
            );
            if (!tool) throw new ExternalMcpError("INVALID_ARGUMENTS");
            validateArguments(tool, input.arguments);
            http.reset(256 * 1024);
            const result = await client.callTool(input, {
              signal,
              timeout: timeoutMs,
            });
            if (!result.isError) validateOutput(tool, result.structuredContent);
            if (
              result.structuredContent !== undefined &&
              !isObject(result.structuredContent)
            )
              throw new ExternalMcpError("INVALID_RESULT");
            return {
              isError: result.isError ?? false,
              ...boundExternalResult(result.content, result.structuredContent),
              responseBytes: http.bytes,
            };
          });
        },
        close,
      };
    },
  };
}
