import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const result = await requireUser(request);
    if (result.response) return result.response;
    return NextResponse.json({ user: result.user });
  } catch (error) {
    return apiError(error);
  }
}
