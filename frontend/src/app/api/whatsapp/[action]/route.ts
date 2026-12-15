import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireAdmin, requireUser } from '@/lib/auth';
import { getWhatsAppWebStatus } from '@/lib/whatsapp-web';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ action: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const denied = requireAdmin(auth.user);
    if (denied) return denied;
    const { action } = await context.params;
    if (!['connect', 'disconnect', 'logout'].includes(action)) {
      return NextResponse.json({ error: 'Unsupported WhatsApp action' }, { status: 404 });
    }

    const status = getWhatsAppWebStatus();
    await publishRealtimeEvent('whatsapp:status', status);
    return NextResponse.json({ error: status.lastError, status }, { status: 503 });
  } catch (error) {
    return apiError(error);
  }
}
