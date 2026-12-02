-- Sole statement so CREATE INDEX CONCURRENTLY runs outside an implicit transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "mcp_servers_deviceId_idx" ON "mcp_servers"("deviceId");
