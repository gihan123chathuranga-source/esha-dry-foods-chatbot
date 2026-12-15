import { NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';

export async function GET() {
  try {
    const users = await prisma.user.count();
    return NextResponse.json({ needsSetup: users === 0 });
  } catch (error) {
    return apiError(error);
  }
}
