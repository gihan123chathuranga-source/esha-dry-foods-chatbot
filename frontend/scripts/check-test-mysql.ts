import { PrismaClient } from '@prisma/client';

const value = process.env.TEST_DATABASE_URL || '';
if (!value) {
  throw new Error('TEST_DATABASE_URL is required; no connection was attempted');
}
if (process.env.NODE_ENV === 'production') {
  throw new Error('The isolated MySQL check is disabled in production');
}

let databaseUrl: URL;
try {
  databaseUrl = new URL(value);
} catch {
  throw new Error('TEST_DATABASE_URL is not a valid MySQL URL');
}
const databaseName = decodeURIComponent(databaseUrl.pathname.replace(/^\/+/, ''));
if (
  databaseUrl.protocol !== 'mysql:' ||
  !['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname) ||
  !/(?:^|[_-])test(?:$|[_-])/i.test(databaseName)
) {
  throw new Error('TEST_DATABASE_URL must target a loopback MySQL database with a test suffix');
}
if (!databaseUrl.searchParams.has('connect_timeout')) {
  databaseUrl.searchParams.set('connect_timeout', '5');
}

const prisma = new PrismaClient({
  datasourceUrl: databaseUrl.toString(),
  log: ['error']
});

try {
  const result = await prisma.$queryRaw<Array<{ ok: number; databaseName: string | null }>>`
    SELECT 1 AS ok, DATABASE() AS databaseName
  `;
  if (result[0]?.ok !== 1 || result[0]?.databaseName !== databaseName) {
    throw new Error('The MySQL test database did not return the expected read-only result');
  }
  console.info('Isolated MySQL test connection succeeded; no database writes were performed.');
} catch (error) {
  console.error('Isolated MySQL test connection failed', {
    errorName: error instanceof Error ? error.name : 'UnknownError'
  });
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
