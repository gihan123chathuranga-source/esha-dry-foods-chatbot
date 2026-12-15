ALTER TABLE `message_history`
    ADD COLUMN `media_asset_id` INTEGER NULL,
    ADD INDEX `message_history_media_asset_id_idx`(`media_asset_id`),
    ADD CONSTRAINT `message_history_media_asset_id_fkey`
        FOREIGN KEY (`media_asset_id`) REFERENCES `media_assets`(`id`)
        ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `whatsapp_inbound_events`
    ADD COLUMN `external_media_id` VARCHAR(191) NULL,
    ADD COLUMN `media_mime_type` VARCHAR(127) NOT NULL DEFAULT '',
    ADD COLUMN `media_asset_id` INTEGER NULL,
    ADD INDEX `whatsapp_inbound_events_media_asset_id_idx`(`media_asset_id`),
    ADD CONSTRAINT `whatsapp_inbound_events_media_asset_id_fkey`
        FOREIGN KEY (`media_asset_id`) REFERENCES `media_assets`(`id`)
        ON DELETE SET NULL ON UPDATE CASCADE;
