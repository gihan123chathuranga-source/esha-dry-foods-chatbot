import type { Template } from '@prisma/client';

export function serializeTemplate(template: Template) {
  return {
    id: template.id,
    name: template.name,
    category: template.category,
    content: template.content,
    media_type: template.mediaType,
    media_path: template.mediaPath,
    media_filename: template.mediaFilename,
    media_asset_id: template.mediaAssetId,
    created_at: template.createdAt,
    updated_at: template.updatedAt
  };
}
