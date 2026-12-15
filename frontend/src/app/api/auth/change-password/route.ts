import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';

const passwordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128)
}).strict();

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;

    const parsed = await parseJson(request, passwordSchema);
    if ('response' in parsed) return parsed.response;

    const account = await prisma.user.findUnique({
      where: { id: auth.user.id },
      select: { passwordHash: true }
    });
    if (!account || !(await bcrypt.compare(parsed.data.currentPassword, account.passwordHash))) {
      return NextResponse.json({ error: 'Current password is incorrect' }, { status: 400 });
    }

    const passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
    await prisma.$transaction([
      prisma.user.update({ where: { id: auth.user.id }, data: { passwordHash } }),
      prisma.activityLog.create({
        data: {
          level: 'info',
          category: 'auth',
          message: 'User changed password',
          userId: auth.user.id,
          meta: {}
        }
      })
    ]);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return apiError(error);
  }
}
