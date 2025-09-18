import type { MiddlewareHandler } from "hono";
import type { IncomingMessage } from "node:http";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import {
  EventStore,
  StreamableHTTPServerTransport,
} from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { randomUUID } from "node:crypto";

import { InMemoryEventStore } from "./InMemoryEventStore.js";

interface AuthConfig {
  apiKey?: string;
}

interface ServerConfig extends AuthConfig {
  createServer: (request: Request) => Promise<Server>;
  enableJsonResponse?: boolean;
  eventStore?: EventStore;
  onClose?: (server: Server) => Promise<void>;
  onConnect?: (server: Server) => Promise<void>;
  sseEndpoint?: null | string;
  stateless?: boolean;
  streamEndpoint?: null | string;
}

type ServerLike = {
  close: Server["close"];
  connect: Server["connect"];
};

const createAuthMiddleware = (config: AuthConfig = {}): MiddlewareHandler => {
  return async (c, next) => {
    // No auth required if no API key configured (backward compatibility)
    if (!config.apiKey) {
      return next();
    }

    // Check X-API-Key header (case-insensitive)
    const apiKey = c.req.header("x-api-key");

    if (!apiKey || apiKey !== config.apiKey) {
      return c.json({
        error: {
          code: 401,
          message: "Unauthorized: Invalid or missing API key",
        },
        id: null,
        jsonrpc: "2.0",
      }, 401);
    }

    return next();
  };
};

// Helper function to create JSON RPC error responses
const createJsonRpcErrorResponse = (code: number, message: string) => {
  return {
    error: { code, message },
    id: null,
    jsonrpc: "2.0",
  };
};

// Helper function to create a Node.js-like IncomingMessage from Web Request
const createIncomingMessageAdapter = (request: Request): IncomingMessage => {
  // Create a more complete IncomingMessage-like object
  const url = new URL(request.url);
  return {
    aborted: false,
    complete: true,
    destroyed: false,
    headers: Object.fromEntries(request.headers.entries()),
    httpVersion: "1.1",
    httpVersionMajor: 1,
    httpVersionMinor: 1,
    method: request.method,
    rawHeaders: Array.from(request.headers.entries()).flat(),
    rawTrailers: [],
    setTimeout: () => {},
    socket: {
      destroyed: false,
      readable: true,
      writable: true,
      destroy: () => {},
      end: () => {},
      write: () => {},
    } as any,
    statusCode: null,
    statusMessage: null,
    trailers: {},
    url: url.pathname + url.search,
    // Add event emitter methods
    on: () => {},
    once: () => {},
    off: () => {},
    emit: () => {},
    addListener: () => {},
    removeListener: () => {},
    removeAllListeners: () => {},
  };
};

// Helper function to clean up server resources
const cleanupServer = async <T extends ServerLike>(
  server: T,
  onClose?: (server: T) => Promise<void>,
) => {
  if (onClose) {
    await onClose(server);
  }

  try {
    await server.close();
  } catch (error) {
    console.error("[mcp-proxy] error closing server", error);
  }
};

export const createHonoApp = (config: ServerConfig) => {
  const app = new Hono();

  // Store active transports
  const activeSSETransports: Record<string, SSEServerTransport> = {};
  const activeStreamTransports: Record<
    string,
    { server: Server; transport: StreamableHTTPServerTransport }
  > = {};

  // CORS middleware - applied to all routes
  app.use("*", cors({
    allowHeaders: ["*"],
    allowMethods: ["GET", "POST", "OPTIONS", "DELETE"],
    credentials: true,
    exposeHeaders: ["mcp-session-id"],
    origin: (origin) => origin || "*", // Allow origin from request's origin header (dynamic)
  }));

  // /ping endpoint - responds to GET requests with "pong"
  // Define /ping BEFORE auth middleware so it bypasses authentication
  app.get("/ping", (c) => {
    return c.text("pong", 200);
  });

  // Auth middleware - applied to all routes except /ping
  app.use("*", createAuthMiddleware(config));

  // SSE endpoint handler
  if (config.sseEndpoint) {
    app.get(config.sseEndpoint, async (c) => {
      const transport = new SSEServerTransport("/messages", c.env);

      let server: Server;

      try {
        server = await config.createServer(c.req.raw);
      } catch (error) {
        console.error("[mcp-proxy] error creating server", error);
        if (error instanceof Response) {
          return error;
        }
        return c.text("Error creating server", 500);
      }

      activeSSETransports[transport.sessionId] = transport;

      let isCleaningUp = false;

      // Handle connection close
      c.req.raw.signal.addEventListener("abort", async () => {
        if (isCleaningUp) {
          return;
        }

        isCleaningUp = true;
        await cleanupServer(server, config.onClose);
        delete activeSSETransports[transport.sessionId];
      });

      try {
        await server.connect(transport);

        await transport.send({
          jsonrpc: "2.0",
          method: "sse/connection",
          params: { message: "SSE Connection established" },
        });

        if (config.onConnect) {
          await config.onConnect(server);
        }

        // Return a streaming response for SSE
        return new Response(
          new ReadableStream({
            cancel() {
              // Handle cleanup when connection is closed
            },
            start() {
              // The transport handles the SSE streaming internally
              // For now, we'll keep the connection alive
              // In a real implementation, we'd need to integrate with the transport's streaming
            },
          }),
          {
            headers: {
              "Cache-Control": "no-cache",
              "Connection": "keep-alive",
              "Content-Type": "text/event-stream",
            },
          }
        );
      } catch (error) {
        console.error("[mcp-proxy] error connecting to server", error);
        return c.text("Error connecting to server", 500);
      }
    });

    // SSE messages endpoint for bidirectional communication
    app.post("/messages", async (c) => {
      const sessionId = c.req.query("sessionId");

      if (!sessionId) {
        return c.json(createJsonRpcErrorResponse(-32000, "No sessionId"), 400);
      }

      const activeTransport = activeSSETransports[sessionId];

      if (!activeTransport) {
        return c.json(createJsonRpcErrorResponse(-32001, "No active transport"), 400);
      }

      try {
        const body = await c.req.json();
        const adaptedRequest = createIncomingMessageAdapter(c.req.raw);
        await activeTransport.handlePostMessage(adaptedRequest, body);
        return c.json({ success: true });
      } catch (error) {
        console.error("[mcp-proxy] error handling SSE message", error);
        return c.json(createJsonRpcErrorResponse(-32603, "Internal Server Error"), 500);
      }
    });
  }

  // Stream endpoint handler
  if (config.streamEndpoint) {
    app.post(config.streamEndpoint, async (c) => {
      try {
        const sessionId = c.req.header("mcp-session-id");
        const body = await c.req.json();

        let transport: StreamableHTTPServerTransport;
        let server: Server;

        if (sessionId) {
          const activeTransport = activeStreamTransports[sessionId];
          if (!activeTransport) {
            return c.json(createJsonRpcErrorResponse(-32001, "Session not found"), 404);
          }

          transport = activeTransport.transport;
          server = activeTransport.server;
        } else if (!sessionId && isInitializeRequest(body)) {
          // Create a new transport for the session
          transport = new StreamableHTTPServerTransport({
            enableJsonResponse: config.enableJsonResponse,
            eventStore: config.eventStore || new InMemoryEventStore(),
            onsessioninitialized: (_sessionId) => {
              // Add only when session id is generated (skip in stateless mode)
              if (!config.stateless && _sessionId) {
                activeStreamTransports[_sessionId] = {
                  server,
                  transport,
                };
              }
            },
            sessionIdGenerator: config.stateless ? undefined : randomUUID,
          });

          // Handle the server close event
          let isCleaningUp = false;

          transport.onclose = async () => {
            const sid = transport.sessionId;

            if (isCleaningUp) {
              return;
            }

            isCleaningUp = true;

            if (!config.stateless && sid && activeStreamTransports[sid]) {
              await cleanupServer(server, config.onClose);
              delete activeStreamTransports[sid];
            } else if (config.stateless) {
              // In stateless mode, always call onClose when transport closes
              await cleanupServer(server, config.onClose);
            }
          };

          try {
            server = await config.createServer(c.req.raw);
          } catch (error) {
            console.error("[mcp-proxy] error creating server", error);
            if (error instanceof Response) {
              return error;
            }
            return c.text("Error creating server", 500);
          }

          server.connect(transport);

          if (config.onConnect) {
            await config.onConnect(server);
          }
        } else if (config.stateless && !sessionId && !isInitializeRequest(body)) {
          // In stateless mode, handle non-initialize requests by creating a new transport
          transport = new StreamableHTTPServerTransport({
            enableJsonResponse: config.enableJsonResponse,
            eventStore: config.eventStore || new InMemoryEventStore(),
            onsessioninitialized: () => {
              // No session tracking in stateless mode
            },
            sessionIdGenerator: undefined,
          });

          try {
            server = await config.createServer(c.req.raw);
          } catch (error) {
            console.error("[mcp-proxy] error creating server", error);
            if (error instanceof Response) {
              return error;
            }
            return c.text("Error creating server", 500);
          }

          server.connect(transport);

          if (config.onConnect) {
            await config.onConnect(server);
          }
        } else {
          // Error if the server is not created but the request is not an initialize request
          return c.json(
            createJsonRpcErrorResponse(
              -32000,
              "Bad Request: No valid session ID provided",
            ),
            400
          );
        }

        // Handle the request using streaming response
        return new Response(
          new ReadableStream({
            start(controller) {
              // Create a response writer that writes to the controller
              const writer = {
                end: () => controller.close(),
                setHeader: () => {}, // Headers handled by Hono
                write: (data: string) => {
                  const encoder = new TextEncoder();
                  controller.enqueue(encoder.encode(data));
                },
              };

              // Handle the request with the transport
              transport.handleRequest(c.req.raw, writer, body).catch((error) => {
                console.error("[mcp-proxy] error handling request", error);
                const encoder = new TextEncoder();
                controller.enqueue(encoder.encode(JSON.stringify(createJsonRpcErrorResponse(-32603, "Internal Server Error"))));
                controller.close();
              });
            },
          }),
          {
            headers: {
              "Content-Type": "application/json",
            },
          }
        );
      } catch (error) {
        console.error("[mcp-proxy] error handling stream request", error);
        return c.json(createJsonRpcErrorResponse(-32603, "Internal Server Error"), 500);
      }
    });

    // GET endpoint for stream transport (for reconnection)
    app.get(config.streamEndpoint, async (c) => {
      const sessionId = c.req.header("mcp-session-id");

      if (!sessionId) {
        return c.text("No sessionId", 400);
      }

      const activeTransport = activeStreamTransports[sessionId];

      if (!activeTransport) {
        return c.text("No active transport", 400);
      }

      const lastEventId = c.req.header("last-event-id");

      if (lastEventId) {
        console.log(
          `[mcp-proxy] client reconnecting with Last-Event-ID ${lastEventId} for session ID ${sessionId}`,
        );
      } else {
        console.log(
          `[mcp-proxy] establishing new stream for session ID ${sessionId}`,
        );
      }

      return new Response(
        new ReadableStream({
          start(controller) {
            const writer = {
              end: () => controller.close(),
              setHeader: () => {}, // Headers handled by Hono
              write: (data: string) => {
                const encoder = new TextEncoder();
                controller.enqueue(encoder.encode(data));
              },
            };

            activeTransport.transport.handleRequest(c.req.raw, writer).catch((error) => {
              console.error("[mcp-proxy] error handling GET request", error);
              controller.close();
            });
          },
        }),
        {
          headers: {
            "Content-Type": "application/json",
          },
        }
      );
    });

    // DELETE endpoint for stream transport cleanup
    app.delete(config.streamEndpoint, async (c) => {
      console.log("[mcp-proxy] received delete request");

      const sessionId = c.req.header("mcp-session-id");

      if (!sessionId) {
        return c.text("Invalid or missing sessionId", 400);
      }

      console.log("[mcp-proxy] received delete request for session", sessionId);

      const activeTransport = activeStreamTransports[sessionId];

      if (!activeTransport) {
        return c.text("No active transport", 400);
      }

      try {
        await activeTransport.transport.handleRequest(c.req.raw, {
          end: () => {},
          setHeader: () => {},
          write: () => {},
        });
        await cleanupServer(activeTransport.server, config.onClose);
        delete activeStreamTransports[sessionId];
        return c.text("OK");
      } catch (error) {
        console.error("[mcp-proxy] error handling delete request", error);
        return c.text("Error handling delete request", 500);
      }
    });
  }

  return app;
};
