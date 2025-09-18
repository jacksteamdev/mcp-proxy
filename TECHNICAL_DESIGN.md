## Technical Design and Implementation Plan: Migrating to Hono

### 1. High-Level Technical Design

#### 1.1. Introduction

The primary goal of this migration is to make the `mcp-proxy` library runtime-agnostic, enabling its use in environments like Cloudflare Workers. This will be achieved by replacing the Node.js-specific `http` module with [Hono](https://hono.dev/), a lightweight and fast web framework that supports multiple JavaScript runtimes.

#### 1.2. Current Architecture

The existing architecture is tightly coupled to the Node.js `http` module. An `http.createServer` instance is created, and all incoming requests are manually handled within a single callback function. This function is responsible for routing, authentication, CORS, and delegating to the appropriate transport handlers (SSE or Stream).

**Request Flow Diagram (Current):**

```mermaid
graph TD
    A[Incoming HTTP Request] --> B{http.createServer};
    B --> C{Request Handler};
    C --> D{CORS Middleware};
    D --> E{Authentication Middleware};
    E --> F{Routing Logic};
    F -- /sse --> G[handleSSERequest];
    F -- /mcp --> H[handleStreamRequest];
    F -- /ping --> I[Ping Response];
    F -- other --> J[404 Not Found];
```

#### 1.3. Proposed Architecture

The proposed architecture will leverage Hono to handle the low-level HTTP logic. A central Hono application will be created, and the existing request handling logic will be completely rewritten using Hono's native patterns and APIs. This approach embraces Hono's design philosophy, resulting in cleaner, more maintainable code that is fully decoupled from the Node.js runtime.

**Request Flow Diagram (Proposed):**

```mermaid
graph TD
    A[Incoming HTTP Request] --> B[Hono App];
    B --> C[CORS Middleware];
    C --> D[Authentication Middleware];
    D -- /ping --> E[Ping Handler];
    D -- /sse --> F[SSE Route Handler];
    D -- /mcp --> G[Stream Route Handler];
    D -- other --> H[Hono 404];
```

#### 1.4. Key Components

*   **Hono Application:** A single Hono instance will serve as the entry point for all requests.
*   **Middleware:**
    *   **CORS:** Hono's built-in CORS middleware will replace the manual header setting.
    *   **Authentication:** A new Hono-native authentication middleware will be implemented using Hono patterns.
*   **Route Handlers:** The `/ping`, `/sse`, and `/mcp` endpoints will each have their own route handler, completely rewritten to use Hono's native APIs:
    *   **SSE Handler:** Will use Hono's `streamSSE()` for efficient server-sent events.
    *   **Stream Handler:** Will leverage Hono's streaming response capabilities.
*   **Runtime Agnosticism:** The final exported `startHTTPServer` function will return a Hono instance directly, without any wrapper object or close method. This instance can then be served by a runtime-specific adapter, such as `@hono/node-server` for Node.js or directly used in a Cloudflare Worker.

### 2. Implementation Plan

#### Step 1: Introduce Hono and Basic Setup

1.  Add `hono` as a dependency to `package.json`.
2.  In `startHTTPServer.ts`, create a new Hono application instance.
3.  Re-implement the `/ping` endpoint as a Hono route.

#### Step 2: Migrate Middleware

1.  Replace the manual CORS header logic with Hono's `cors` middleware.
2.  Refactor the `AuthenticationMiddleware` to be a Hono middleware function that checks the `X-API-Key` header and returns a `401 Unauthorized` response if invalid.

#### Step 3: Rewrite Transport Handlers

This is the most critical part of the migration. The `handleSSERequest` and `handleStreamRequest` functions will be completely rewritten to use Hono's native APIs and patterns.

1.  **Native Hono Implementation:** Rewrite the transport handlers to work directly with Hono's `Context` object, leveraging its built-in streaming capabilities and helper methods.
2.  **SSE Handler:** Utilize Hono's native SSE support with `streamSSE()` for efficient server-sent events handling.
3.  **Stream Handler:** Use Hono's streaming response capabilities for handling the MCP protocol streams.
4.  **Modern Patterns:** Take advantage of Hono's request parsing, response helpers, and error handling mechanisms.

#### Step 4: Update Server Lifecycle

1.  Modify the `startHTTPServer` function to no longer create an `http.createServer` instance. Instead, it will configure and return the Hono application instance directly.
2.  Update `src/bin/mcp-proxy.ts` to use `@hono/node-server` to serve the Hono app returned by `startHTTPServer`.
3.  Remove the `close` method requirement entirely, as server lifecycle management is the responsibility of the runtime adapter. Transport cleanup will be handled internally when connections are closed.

#### Step 5: Testing

1.  Update the tests in `startHTTPServer.test.ts` to use a library like `supertest` to make requests to the Hono application instead of a running `http` server.
2.  Ensure all existing tests pass and add new tests for the Hono-specific implementation details.
