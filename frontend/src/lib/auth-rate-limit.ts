import { createHmac } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { authSecret } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

const LIMIT = 10;

export async function enforceAuthRateLimit(request: NextRequest, scope: string) {
  const forwardedFor = request.headers.get('x-forwarded-for');
  const address = forwardedFor?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'unknown';
  const bucketKey = createHmac('sha256', authSecret())
    .update(`${scope}\0${address}`)
    .digest('hex');

  const count = await prisma.$transaction(async (transaction) => {
    await transaction.$executeRaw`
      INSERT INTO auth_rate_limits (bucket_key, hit_count, window_started_at, updated_at)
      VALUES (${bucketKey}, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE
        hit_count = IF(
          window_started_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 15 MINUTE),
          1,
          hit_count + 1
        ),
        window_started_at = IF(
          window_started_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 15 MINUTE),
          UTC_TIMESTAMP(3),
          window_started_at
        ),
        updated_at = UTC_TIMESTAMP(3)
    `;

    const bucket = await transaction.authRateLimit.findUniqueOrThrow({
      where: { bucketKey },
      select: { hitCount: true }
    });
    return bucket.hitCount;
  });

  if (count > LIMIT) {
    return NextResponse.json(
      { error: 'Too many authentication attempts. Try again later.' },
      { status: 429, headers: { 'Retry-After': '900' } }
    );
  }
  return null;
}
