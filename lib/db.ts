import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PrismaClient } from '../lib/generated/prisma/client';

const globalForPrisma = global as unknown as {
  prisma: PrismaClient;
  pool: Pool;
};

// Keep the pool on the global in dev so HMR re-evaluations reuse it instead of
// leaking connections. max > 1 is what makes Promise.all actually parallel:
// with max: 1 every query queues behind the previous one.
const isProduction = process.env.NODE_ENV === 'production';
// Supabase's free session pooler caps the whole project at 15 clients. Keep one
// serverless instance small and use the transaction pooler for production.
const poolMax = Number(process.env.DB_POOL_MAX ?? (isProduction ? 1 : 10));

// Supabase requires TLS; the compose Postgres used for local dev does not serve
// it, so forcing it would fail every local script and dev server.
function usesTls(url: string | undefined): boolean {
  if (!url) return true;
  try {
    const host = new URL(url).hostname;
    return !['localhost', '127.0.0.1', '[::1]'].includes(host);
  } catch {
    return true;
  }
}

const pool =
  globalForPrisma.pool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: usesTls(process.env.DATABASE_URL) ? { rejectUnauthorized: false } : undefined,
    max: poolMax,
    idleTimeoutMillis: isProduction ? 10_000 : 30_000,
    connectionTimeoutMillis: 5_000,
  });

const adapter = new PrismaPg(pool);

const prisma =
  globalForPrisma.prisma ||
  new PrismaClient({
    adapter,
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
  globalForPrisma.pool = pool;
}

export default prisma;
