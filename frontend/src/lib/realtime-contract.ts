export function toLegacySafetyIncidentEvent(incident: {
  id: number;
  severity: string;
  code: string;
  message: string;
  details: unknown;
  resolved: boolean;
  resolvedById: number | null;
  resolutionNotes: string;
  createdAt: Date;
  resolvedAt: Date | null;
}) {
  return {
    incident: {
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
      created_at: incident.createdAt.toISOString(),
      resolved_at: incident.resolvedAt?.toISOString() || null
    },
    halted: true
  };
}
