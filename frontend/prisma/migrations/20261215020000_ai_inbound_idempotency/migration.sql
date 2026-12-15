ALTER TABLE `ai_messages`
    ADD COLUMN `source_event_id` VARCHAR(191) NULL,
    ADD UNIQUE INDEX `ai_messages_source_event_id_key`(`source_event_id`);
