import { Hono } from "hono";

export const createHonoApp = () => {
  const app = new Hono();

  // /ping endpoint - responds to GET requests with "pong"
  app.get("/ping", (c) => {
    return c.text("pong", 200);
  });

  return app;
};
