docker compose -f docker-compose.integration.yml up -d

try {
  .\scripts\init-mongo-replica.ps1

  $env:MONGO_URI = "mongodb://127.0.0.1:27017/chatty_integration?replicaSet=rs0"
  $env:REDIS_URL = "redis://127.0.0.1:6379"
  $env:REDIS_ADAPTER_ENABLED = "true"
  $env:JWT_SECRET = "integration-secret"
  $env:JWT_EXPIRES_IN = "1h"
  $env:PORT = "3000"

  pnpm test:integration --runInBand
}
finally {
  docker compose -f docker-compose.integration.yml down
}
