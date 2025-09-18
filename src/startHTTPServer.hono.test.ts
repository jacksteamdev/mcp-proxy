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
