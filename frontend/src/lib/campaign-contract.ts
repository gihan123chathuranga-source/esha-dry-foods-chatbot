import type { Campaign } from '@prisma/client';

export function serializeCampaign(campaign: Campaign) {
  return {
    id: campaign.id,
    name: campaign.name,
    template_id: campaign.templateId,
    media_asset_id: campaign.mediaAssetId,
    message_body: campaign.messageBody,
    media_type: campaign.mediaType,
    media_path: campaign.mediaPath,
    media_filename: campaign.mediaFilename,
    target_type: campaign.targetType,
    target_ids: campaign.targetIds,
    targetIds: campaign.targetIds,
    status: campaign.status,
    scheduled_at: campaign.scheduledAt,
    total_recipients: campaign.totalRecipients,
    sent_count: campaign.sentCount,
    failed_count: campaign.failedCount,
    skipped_count: campaign.skippedCount,
    created_by: campaign.createdById,
    created_at: campaign.createdAt,
    started_at: campaign.startedAt,
    completed_at: campaign.completedAt
  };
}
