import type { MiddlewareHandler } from "hono";

import { Hono } from "hono";
import { cors } from "hono/cors";

interface AuthConfig {
  apiKey?: string;
}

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

export const createHonoApp = (config: AuthConfig = {}) => {
  const app = new Hono();

  // CORS middleware - applied to all routes
  app.use("*", cors({
    allowHeaders: ["*"],
    allowMethods: ["GET", "POST", "OPTIONS"],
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

  return app;
};
