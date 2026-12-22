import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { config } from "./config";

// Prisma 7 requires a driver adapter to connect
const adapter = new PrismaPg({ connectionString: config.DATABASE_URL, connectionTimeoutMillis: 5000 });

// Create ONE instance and export it
export const prisma = new PrismaClient({
  adapter,
  // Never echo SQL parameters, connection strings or failed document writes.
  log: [],
});
