import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { getSafetyLimits, getSafetyState, SAFETY_BOUNDS } from '@/lib/safety';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;

    const [state, limits, incidents] = await Promise.all([
      getSafetyState(prisma),
      getSafetyLimits(prisma),
      prisma.safetyIncident.findMany({ orderBy: { id: 'desc' }, take: 30 })
    ]);

    return NextResponse.json({
      state: {
        is_halted: state.isHalted ? 1 : 0,
        halt_reason: state.haltReason,
        halted_at: state.haltedAt,
        consecutive_failures: state.consecutiveFailures,
        queue_paused: state.queuePaused ? 1 : 0
      },
      limits,
      bounds: SAFETY_BOUNDS,
      incidents: incidents.map((incident) => ({
        id: incident.id,
        severity: incident.severity,
        code: incident.code,
        message: incident.message,
        details: typeof incident.details === 'string'
          ? incident.details
          : incident.details
            ? JSON.stringify(incident.details)
            : '',
        resolved: incident.resolved ? 1 : 0,
        resolved_by: incident.resolvedById,
        resolution_notes: incident.resolutionNotes,
        created_at: incident.createdAt,
        resolved_at: incident.resolvedAt
      })),
      notice:
        'Protective application limits reduce risk but are NOT guaranteed WhatsApp-approved rates. WhatsApp Web.js is unofficial and subject to account restrictions; QR-only sending remains disabled until its persistent adapter is implemented.'
    });
  } catch (error) {
    return apiError(error);
  }
}
