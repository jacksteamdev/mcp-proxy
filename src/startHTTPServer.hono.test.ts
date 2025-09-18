import { expect, it } from "vitest";

import { createHonoApp } from "./startHTTPServer.hono.js";

it("responds to /ping with pong", async () => {
  const app = createHonoApp();

  const res = await app.request("/ping", { method: "GET" });
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("pong");
});

it("returns 404 for unknown routes", async () => {
  const app = createHonoApp();

  const res = await app.request("/unknown", { method: "GET" });
  expect(res.status).toBe(404);
});

it("allows requests when no auth is configured", async () => {
  const app = createHonoApp(); // No apiKey configured

  const res = await app.request("/test", { method: "GET" });
  expect(res.status).toBe(404); // 404 because route doesn't exist, but auth passed
});

it("rejects requests without API key when auth is enabled", async () => {
  const app = createHonoApp({ apiKey: "test-api-key-123" });

  const res = await app.request("/test", { method: "GET" });
  expect(res.status).toBe(401);

  const body = await res.json();
  expect(body).toEqual({
    error: {
      code: 401,
      message: "Unauthorized: Invalid or missing API key",
    },
    id: null,
    jsonrpc: "2.0",
  });
});

it("accepts requests with valid API key", async () => {
  const app = createHonoApp({ apiKey: "test-api-key-123" });

  const res = await app.request("/test", {
    headers: {
      "x-api-key": "test-api-key-123",
    },
    method: "GET",
  });
  expect(res.status).toBe(404); // 404 because route doesn't exist, but auth passed
});

it("does not require auth for /ping endpoint", async () => {
  const app = createHonoApp({ apiKey: "test-api-key-123" });

  const res = await app.request("/ping", { method: "GET" });
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("pong");
});

it("does not require auth for OPTIONS requests", async () => {
  const app = createHonoApp({ apiKey: "test-api-key-123" });

  const res = await app.request("/test", { method: "OPTIONS" });
  expect(res.status).toBe(204); // CORS preflight should return 204 No Content
});

it("sets proper CORS headers", async () => {
  const app = createHonoApp();

  const res = await app.request("/ping", {
    headers: {
      "origin": "http://localhost:3000",
    },
    method: "GET",
  });

  expect(res.status).toBe(200);
  expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
  expect(res.headers.get("access-control-allow-credentials")).toBe("true");
  expect(res.headers.get("access-control-expose-headers")).toBe("mcp-session-id");
});

it("handles CORS preflight requests", async () => {
  const app = createHonoApp();

  const res = await app.request("/ping", {
    headers: {
      "access-control-request-method": "GET",
      "origin": "http://localhost:3000",
    },
    method: "OPTIONS",
  });

  expect(res.status).toBe(204); // OPTIONS preflight returns 204 No Content
  expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
  expect(res.headers.get("access-control-allow-methods")).toBe("GET,POST,OPTIONS");
  expect(res.headers.get("access-control-allow-headers")).toBe("*");
  expect(res.headers.get("access-control-allow-credentials")).toBe("true");
});
