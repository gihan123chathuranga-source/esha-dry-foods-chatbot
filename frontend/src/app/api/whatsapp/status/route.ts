import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { getWhatsAppWebStatus } from '@/lib/whatsapp-web';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;

    return NextResponse.json(getWhatsAppWebStatus());
  } catch (error) {
    return apiError(error);
  }
}
