# Implementation Guide: Migrating to Hono

## Introduction

This document outlines the step-by-step process for migrating the `mcp-proxy` from a Node.js-specific `http` server to the runtime-agnostic Hono web framework. The primary objective is to achieve compatibility with various JavaScript runtimes, including Cloudflare Workers, by decoupling the application logic from the underlying server implementation.

All changes will be implemented in `src/startHTTPServer.hono.ts` and tested in `src/startHTTPServer.hono.test.ts`. This approach allows for a safe, side-by-side migration. At each step, the original `src/startHTTPServer.ts` must be reviewed to ensure complete feature parity and prevent regressions.

---

### Step 1: Foundational Setup and Hono Integration

*   **What:** Introduce `hono` as a project dependency. Initialize a new Hono application within `src/startHTTPServer.hono.ts` and replace the existing `/ping` endpoint with a Hono route.
*   **Why:** This initial step establishes the new framework within the project. By starting with a simple, non-critical endpoint, we can verify the basic Hono setup and routing work as expected before proceeding with more complex components.
*   **Functional Requirements:**
    *   Install `hono` as a dependency in package.json
    *   Create `src/startHTTPServer.hono.ts` with a basic Hono app instance
    *   Implement `/ping` endpoint that:
        *   Responds only to GET requests
        *   Returns status 200 with body "pong"
        *   Does not require authentication (handled before auth middleware)
    *   Export a function that returns the configured Hono app
    *   Ensure TypeScript types are properly configured
*   **Review:** Compare this implementation with the `/ping` logic in `src/startHTTPServer.ts` (lines 279-281).

### Step 2: Middleware Migration

*   **What:** In `src/startHTTPServer.hono.ts`, replace the manual CORS header implementation with Hono's built-in `cors` middleware. Implement a new Hono-native authentication middleware using idiomatic Hono patterns.
*   **Why:** Migrating to framework-provided middleware reduces custom code, improves maintainability, and leverages battle-tested solutions for common web functionalities like CORS. Writing authentication middleware using Hono's native patterns ensures better integration and cleaner code.
*   **Functional Requirements:**
    *   **CORS Middleware:**
        *   Allow origin from request's origin header (dynamic)
        *   Set credentials to true
        *   Allow methods: GET, POST, OPTIONS
        *   Allow all headers (*)
        *   Expose header: mcp-session-id
        *   Handle OPTIONS requests with 204 response
    *   **Authentication Middleware:**
        *   Check X-API-Key header (case-insensitive)
        *   If apiKey is configured and header doesn't match, return 401
        *   If no apiKey is configured, allow all requests (backward compatibility)
        *   Return JSON-RPC formatted error response on auth failure
        *   Apply to all routes except /ping
*   **Review:** Ensure the new CORS and authentication middleware in `src/startHTTPServer.hono.ts` match the behavior of the original implementation in `src/startHTTPServer.ts` (lines 264-277 for CORS, authentication.ts for auth logic).

### Step 3: Rewrite Transport Handlers with Native Hono APIs

*   **What:** In `src/startHTTPServer.hono.ts`, completely rewrite the `handleSSERequest` and `handleStreamRequest` functionality using Hono's native streaming APIs and patterns. For SSE, utilize Hono's built-in `streamSSE()` helper. For MCP streams, leverage Hono's streaming response capabilities.
*   **Why:** This is the most critical part of the migration. By fully embracing Hono's native APIs, we eliminate the complexity of compatibility layers, improve performance, and create more maintainable code that follows modern web framework patterns.
*   **Functional Requirements:**
    *   **SSE Handler:**
        *   Use Hono's `streamSSE()` for server-sent events
        *   Create SSEServerTransport with sessionId
        *   Track active transports by sessionId
        *   Handle connection lifecycle (onConnect, onClose)
        *   Clean up resources on disconnect
        *   Support POST to /messages endpoint for bidirectional communication
    *   **Stream Handler:**
        *   Handle POST requests with JSON body
        *   Create StreamableHTTPServerTransport
        *   Support stateless mode (no session tracking)
        *   Support JSON response format when enabled
        *   Implement proper error handling with JSON-RPC format
        *   Track active transports and servers
        *   Clean up resources after response
    *   **Common Requirements:**
        *   Generate unique sessionId using randomUUID()
        *   Handle server creation errors gracefully
        *   Support onConnect/onClose callbacks
        *   Proper error responses (Response object handling)
*   **Review:** The new handlers must provide equivalent functionality to the original handlers in `src/startHTTPServer.ts` (handleSSERequest lines 134-194, handleStreamRequest lines 94-131).

### Step 4: Implement Route Handlers

*   **What:** In `src/startHTTPServer.hono.ts`, create new Hono route handlers for the `/sse` and `/mcp` endpoints. These handlers will use the rewritten transport logic from Step 3, taking full advantage of Hono's request context and response helpers.
*   **Why:** This step integrates the core functionality into Hono's routing system using idiomatic patterns. The handlers will be cleaner and more aligned with Hono's design philosophy.
*   **Functional Requirements:**
    *   **SSE Routes:**
        *   GET endpoint (configurable path, default null)
        *   POST /messages endpoint for bidirectional SSE
        *   Validate sessionId parameter for POST requests
        *   Return appropriate error codes (400 for missing sessionId/transport)
    *   **Stream Routes:**
        *   POST endpoint (configurable path, default null)
        *   Parse JSON request body
        *   Handle initialize requests specially
        *   Support EventStore integration when provided
    *   **Route Configuration:**
        *   Support nullable endpoints (disable routes when null)
        *   Apply authentication middleware to all except /ping
        *   Proper HTTP method restrictions
    *   **Error Handling:**
        *   404 for undefined routes
        *   Custom onUnhandledRequest callback support
*   **Review:** The routing logic in `src/startHTTPServer.hono.ts` must cover all request methods and paths handled by the original server (see route handling in lines 279-318).

### Step 5: Decouple the Server from the Runtime

*   **What:** Modify the `startHTTPServer` function in `src/startHTTPServer.hono.ts` to return the configured Hono app instance, rather than creating and managing a Node.js `http.Server`. The executable entry point (`src/bin/mcp-proxy.ts`) will then be updated to use a runtime-specific adapter (e.g., `@hono/node-server`) to serve the Hono app.
*   **Why:** This is the final and most important step to achieve runtime agnosticism. The library's core logic becomes completely independent of how the server is run. This allows consumers of the library to serve the application in any environment Hono supports, from Node.js to edge workers, fulfilling the primary goal of the migration.
*   **Functional Requirements:**
    *   **startHTTPServer Function:**
        *   Accept same parameters as original (except host/port)
        *   Return configured Hono app instance
        *   Initialize all middleware and routes
        *   Maintain transport tracking structures
        *   Remove http.createServer and listen logic
    *   **Return Object:**
        *   Include close() method for cleanup
        *   Clean up all active transports
        *   No longer manage server lifecycle
    *   **bin/mcp-proxy.ts Updates:**
        *   Install @hono/node-server dependency
        *   Import serve from @hono/node-server
        *   Create Node.js server from Hono app
        *   Handle host/port configuration
        *   Maintain existing CLI interface
*   **Review:** The exported function must maintain API compatibility while returning a Hono app instead of SSEServer type (see original function signature lines 234-256).

### Step 6: Modernize the Testing Strategy

*   **What:** Refactor the integration tests in `src/startHTTPServer.hono.test.ts`. Remove the manual Node.js server lifecycle management and instead test the Hono app instance directly using Hono's built-in testing patterns.
*   **Why:** The testing approach must evolve with the architecture. Testing the Hono app directly is more efficient, less flaky, and better aligned with modern JavaScript testing practices. It ensures our tests are verifying the application logic, not the underlying server implementation.
*   **Functional Requirements:**
    *   **Testing Approach (per Hono docs):**
        *   Use `app.request()` method to simulate HTTP requests
        *   Test without starting actual server
        *   Use Vitest as test framework (already in use)
        *   Pass mock environment/context as needed
    *   **Test Coverage:**
        *   Port all existing tests from startHTTPServer.test.ts
        *   Test /ping endpoint (authenticated and unauthenticated)
        *   Test SSE transport lifecycle
        *   Test Stream transport with stateless/stateful modes
        *   Test authentication with valid/invalid API keys
        *   Test CORS headers and OPTIONS requests
        *   Test error handling scenarios
        *   Test concurrent connections
    *   **Test Implementation:**
        *   Create Hono app instance per test
        *   Use `app.request()` with appropriate method, headers, body
        *   Test responses: status, headers, JSON/text body
        *   Mock transport creation as needed
        *   Example pattern:
            ```typescript
            const res = await app.request('/ping', { method: 'GET' })
            expect(res.status).toBe(200)
            expect(await res.text()).toBe('pong')
            ```
*   **Review:** All test cases from `src/startHTTPServer.test.ts` must pass with equivalent coverage, ensuring protocol compliance and error handling.
