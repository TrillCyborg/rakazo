ALTER TABLE "mcp_servers" ADD COLUMN "deviceId" TEXT;

ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "user_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
