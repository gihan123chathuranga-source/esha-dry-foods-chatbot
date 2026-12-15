import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { enforceAuthRateLimit } from '@/lib/auth-rate-limit';
import { createAuthToken } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';

const setupSchema = z.object({
  username: z.string().trim().min(3).max(40),
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(128)
}).strict();

export async function POST(request: NextRequest) {
  try {
    const rateLimitResponse = await enforceAuthRateLimit(request, 'setup');
    if (rateLimitResponse) return rateLimitResponse;

    const parsed = await parseJson(request, setupSchema);
    if ('response' in parsed) return parsed.response;

    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    const user = await prisma.$transaction(async (transaction) => {
      await transaction.systemState.upsert({
        where: { id: 1 },
        create: { id: 1, adminSetupComplete: false },
        update: {}
      });

      const userCount = await transaction.user.count();
      if (userCount > 0) {
        await transaction.systemState.update({
          where: { id: 1 },
          data: { adminSetupComplete: true }
        });
        return null;
      }

      const claimed = await transaction.systemState.updateMany({
        where: { id: 1, adminSetupComplete: false },
        data: { adminSetupComplete: true }
      });
      if (claimed.count !== 1) return null;

      const created = await transaction.user.create({
        data: {
          username: parsed.data.username,
          email: parsed.data.email,
          passwordHash,
          role: 'admin'
        },
        select: { id: true, username: true, email: true, role: true, createdAt: true }
      });
      await transaction.activityLog.create({
        data: {
          level: 'info',
          category: 'auth',
          message: 'Initial administrator created',
          userId: created.id,
          meta: {}
        }
      });
      return created;
    });

    if (!user) {
      return NextResponse.json(
        { error: 'Initial administrator already exists. Please sign in.' },
        { status: 409 }
      );
    }

    const token = await createAuthToken(user);
    return NextResponse.json({ user, token }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
