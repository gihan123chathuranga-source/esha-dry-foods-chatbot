import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { enforceAuthRateLimit } from '@/lib/auth-rate-limit';
import { createAuthToken } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';

const loginSchema = z.object({
  username: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(128)
}).strict();

export async function POST(request: NextRequest) {
  try {
    const rateLimitResponse = await enforceAuthRateLimit(request, 'login');
    if (rateLimitResponse) return rateLimitResponse;

    const parsed = await parseJson(request, loginSchema);
    if ('response' in parsed) return parsed.response;

    const { username, password } = parsed.data;
    const record = await prisma.user.findFirst({
      where: { OR: [{ username }, { email: username }] },
      select: {
        id: true,
        username: true,
        email: true,
        role: true,
        passwordHash: true,
        createdAt: true
      }
    });

    if (!record || !(await bcrypt.compare(password, record.passwordHash))) {
      await prisma.activityLog.create({
        data: {
          level: 'warn',
          category: 'auth',
          message: 'Failed sign-in attempt',
          meta: {}
        }
      });
      return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 });
    }

    const user = {
      id: record.id,
      username: record.username,
      email: record.email,
      role: record.role,
      createdAt: record.createdAt
    };
    await prisma.$transaction([
      prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } }),
      prisma.activityLog.create({
        data: {
          level: 'info',
          category: 'auth',
          message: 'User signed in',
          userId: user.id,
          meta: {}
        }
      })
    ]);

    return NextResponse.json({ user, token: await createAuthToken(user) });
  } catch (error) {
    return apiError(error);
  }
}
