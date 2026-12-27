# System Architecture

## Overview

Layered domain-organized monolith on Bun + ElysiaJS. Routes, services, and schemas are separated by layer but grouped by domain. Background jobs run as a separate process sharing the same codebase.

## Architecture Style

**Layered Monolith (domain-organized)**

```text
Request → Route layer (src/routes/<domain>/)
        → Service layer (src/service/<domain>.ts)
        → Data layer (Drizzle ORM → PostgreSQL)

Background → BullMQ Worker (src/workers.ts, separate process)
           → Redis (queue backend)
           → Service layer (shared)

Files → RustFS (S3-compatible object storage through the MinIO client, outside DB transactions)
```

No microservices. Domains share the same DB connection and codebase. The worker process is isolated at the entrypoint level only.

## API Design

**Style**: REST
**Base Prefix**: `/twhp/api`
**Docs**: OpenAPI auto-generated at `/twhp/api/document` (`@elysiajs/openapi` plugin)

Routes are file-based via `elysia-autoload` — the folder structure under `src/routes/` directly maps to the API surface. Nested folders become nested path segments.

## State Management

**Mostly stateless**

There is no session table. Access tokens are verified without a lookup, but refresh, 2FA, and password reset keep server-side state: `Accounts` holds one refresh-token hash per account, and Redis holds 2FA challenges and reset tokens. The cookies are:
- `Authentication` — short-lived access token (JWT)
- `Refresh` — longer-lived refresh token (JWT)

Token verification and auto-rotation handled in `src/middleware/jwt.ts`. RBAC roles are embedded in the JWT payload.

## Caching Strategy

**No HTTP cache layer**

Redis backs the BullMQ job queue and holds short-lived authentication state (2FA challenges, throttles, reset tokens). It is not used for response or query caching. If caching is added in future, Redis is the available infrastructure.

## Security Patterns

- **Authentication**: Cookie-based JWT, auto-rotation on refresh token use
- **Authorization**: RBAC via pre-composed guards — use `adminGuard`, `factoryGuard`, `evalGuard`, `officerGuard` in routes; never compose `jwtPlugin + requireRoles` manually
- **Input Validation**: TypeBox schemas at route layer — all input validated before reaching service layer
- **Config Safety**: All env vars validated at startup in `src/config.ts`; never access `Bun.env` directly outside config
- **File Safety**: File I/O always outside DB transactions — upload to object storage first, then persist URL in transaction
