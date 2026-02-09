# Chatty

Chatty is a NestJS realtime chat backend with:
- REST cold path APIs
- Socket.IO hot path events
- MongoDB persistence
- Redis-ready horizontal fanout
- Browser UI in `public/`

## Implemented
- Auth: register/login/me (`JWT`)
- Conversations: DM + group
- Messages: send/history/edit/delete
- Idempotent send via `(conversationId, senderId, clientMessageId)`
- Typing indicators + presence ping/offline lastSeen
- Delivery/read receipts
- Notifications: persistence + realtime `notification:new`
- WebSocket rate limiting (typing/presence/message)
- Correlation IDs (`x-request-id`) + HTTP logging + `/metrics`
- Static UI served by backend (`/`)

## Quick Start
1. Install deps:
```bash
pnpm install
```
2. Configure env:
```bash
cp .env.example .env
```
3. Start app:
```bash
pnpm start:dev
```
4. Open UI:
```text
http://localhost:3000/
```

## Environment Variables
| Variable | Required | Default |
|---|---|---|
| `PORT` | No | `3000` |
| `MONGO_URI` | Yes | - |
| `REDIS_URL` | No | - |
| `REDIS_ADAPTER_ENABLED` | No | auto (true if `REDIS_URL` set) |
| `JWT_SECRET` | Yes | - |
| `JWT_EXPIRES_IN` | No | `1d` |
| `TYPING_TTL_MS` | No | `5000` |
| `PRESENCE_PING_INTERVAL_MS` | No | `30000` |
| `PRESENCE_STALE_AFTER_MS` | No | `90000` |
| `WS_TYPING_RATE_LIMIT_MAX` | No | `20` |
| `WS_TYPING_RATE_LIMIT_WINDOW_MS` | No | `10000` |
| `WS_PRESENCE_RATE_LIMIT_MAX` | No | `60` |
| `WS_PRESENCE_RATE_LIMIT_WINDOW_MS` | No | `60000` |
| `WS_MESSAGE_RATE_LIMIT_MAX` | No | `30` |
| `WS_MESSAGE_RATE_LIMIT_WINDOW_MS` | No | `10000` |

## Local Infra
### Manual
- Mongo replica set
- Redis (optional but recommended)

Mongo single-node replica set example:
```powershell
mongod --replSet rs0 --dbpath C:\data\db
mongosh --eval "rs.initiate()"
```

### Docker integration stack
```bash
docker compose -f docker-compose.integration.yml up -d
bash ./scripts/init-mongo-replica.sh
```

Windows:
```powershell
docker compose -f docker-compose.integration.yml up -d
.\scripts\init-mongo-replica.ps1
```

## Scripts
```bash
pnpm lint
pnpm build
pnpm test
pnpm test:e2e
pnpm test:integration
pnpm test:all
```

Windows integration helper:
```powershell
.\scripts\test-integration.ps1
```

## REST API
- `POST /auth/register`
- `POST /auth/login`
- `GET /auth/me`
- `POST /conversations/dm`
- `POST /conversations/group`
- `GET /conversations`
- `GET /conversations/:conversationId/messages?cursor=<createdAt,id>&limit=<n>`
- `PATCH /messages/:messageId`
- `DELETE /messages/:messageId`
- `GET /notifications?cursor=<createdAt,id>&limit=<n>`
- `PATCH /notifications/:notificationId/read`
- `GET /metrics`
- `GET /health`

## WebSocket Events
Client -> Server:
- `conversation:join`
- `conversation:leave`
- `message:send`
- `typing:start`
- `typing:stop`
- `presence:ping`
- `receipt:delivered`
- `receipt:read`

Server -> Client:
- `message:ack`
- `message:new`
- `typing:update`
- `presence:update`
- `receipt:update`
- `notification:new`

Ack envelope:
- Success: `{ ok: true, data: ... }`
- Error: `{ ok: false, error: { code, message } }`

## Testing Strategy
- Unit tests: services and core behavior.
- Contract e2e (`test/app.e2e-spec.ts`): deterministic transport-level coverage with mocked domain providers.
- Real integration (`test/app.integration-spec.ts`): uses actual `AppModule`, Mongo, and optional Redis. Runs when `MONGO_URI` + `JWT_SECRET` are set.

## CI
Workflow: `.github/workflows/ci.yml`
- `quality` job: lint/build/unit/contract-e2e
- `integration` job: dockerized Mongo+Redis + real integration suite
