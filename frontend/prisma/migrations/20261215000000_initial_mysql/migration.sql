-- CreateTable
CREATE TABLE `users` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `username` VARCHAR(40) NOT NULL,
    `email` VARCHAR(254) NOT NULL,
    `password_hash` VARCHAR(255) NOT NULL,
    `role` VARCHAR(32) NOT NULL DEFAULT 'admin',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `last_login_at` DATETIME(3) NULL,

    UNIQUE INDEX `users_username_key`(`username`),
    UNIQUE INDEX `users_email_key`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `settings` (
    `key` VARCHAR(191) NOT NULL,
    `value` LONGTEXT NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `contacts` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `phone` VARCHAR(32) NOT NULL,
    `email` VARCHAR(254) NOT NULL DEFAULT '',
    `tags` JSON NOT NULL,
    `custom_fields` JSON NOT NULL,
    `opt_in_status` VARCHAR(24) NOT NULL DEFAULT 'pending',
    `opt_in_source` VARCHAR(191) NOT NULL DEFAULT '',
    `opt_in_at` DATETIME(3) NULL,
    `opt_out_at` DATETIME(3) NULL,
    `blacklisted` BOOLEAN NOT NULL DEFAULT false,
    `blacklist_reason` VARCHAR(500) NOT NULL DEFAULT '',
    `notes` VARCHAR(2048) NOT NULL DEFAULT '',
    `welcomed_at` DATETIME(3) NULL,
    `last_after_hours_reply_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `contacts_phone_key`(`phone`),
    INDEX `contacts_opt_in_status_blacklisted_idx`(`opt_in_status`, `blacklisted`),
    INDEX `contacts_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `contact_groups` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `description` VARCHAR(2048) NOT NULL DEFAULT '',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `contact_groups_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `group_members` (
    `group_id` INTEGER NOT NULL,
    `contact_id` INTEGER NOT NULL,
    `added_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `group_members_contact_id_idx`(`contact_id`),
    PRIMARY KEY (`group_id`, `contact_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `consent_events` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `contact_id` INTEGER NOT NULL,
    `user_id` INTEGER NULL,
    `status` VARCHAR(24) NOT NULL,
    `source` VARCHAR(191) NOT NULL DEFAULT '',
    `details` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `consent_events_contact_id_created_at_idx`(`contact_id`, `created_at`),
    INDEX `consent_events_status_created_at_idx`(`status`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `templates` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `category` VARCHAR(64) NOT NULL DEFAULT 'general',
    `content` LONGTEXT NOT NULL,
    `media_type` VARCHAR(24) NOT NULL DEFAULT 'none',
    `media_path` VARCHAR(1024) NOT NULL DEFAULT '',
    `media_filename` VARCHAR(255) NOT NULL DEFAULT '',
    `media_asset_id` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `templates_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `campaigns` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `template_id` INTEGER NULL,
    `media_asset_id` INTEGER NULL,
    `message_body` LONGTEXT NOT NULL,
    `media_type` VARCHAR(24) NOT NULL DEFAULT 'none',
    `media_path` VARCHAR(1024) NOT NULL DEFAULT '',
    `media_filename` VARCHAR(255) NOT NULL DEFAULT '',
    `target_type` VARCHAR(24) NOT NULL DEFAULT 'contacts',
    `target_ids` JSON NOT NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'draft',
    `scheduled_at` DATETIME(3) NULL,
    `total_recipients` INTEGER NOT NULL DEFAULT 0,
    `sent_count` INTEGER NOT NULL DEFAULT 0,
    `failed_count` INTEGER NOT NULL DEFAULT 0,
    `skipped_count` INTEGER NOT NULL DEFAULT 0,
    `created_by` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `started_at` DATETIME(3) NULL,
    `completed_at` DATETIME(3) NULL,

    INDEX `campaigns_status_scheduled_at_idx`(`status`, `scheduled_at`),
    INDEX `campaigns_created_by_created_at_idx`(`created_by`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `message_queue` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `campaign_id` INTEGER NULL,
    `contact_id` INTEGER NULL,
    `media_asset_id` INTEGER NULL,
    `recipient_phone` VARCHAR(32) NOT NULL,
    `recipient_name` VARCHAR(191) NOT NULL DEFAULT '',
    `message_type` VARCHAR(64) NOT NULL DEFAULT 'manual',
    `body` LONGTEXT NOT NULL,
    `media_type` VARCHAR(24) NOT NULL DEFAULT 'none',
    `media_path` VARCHAR(1024) NOT NULL DEFAULT '',
    `media_filename` VARCHAR(255) NOT NULL DEFAULT '',
    `dedupe_key` VARCHAR(191) NULL,
    `idempotency_key` VARCHAR(191) NULL,
    `source_event_id` VARCHAR(191) NULL,
    `status` VARCHAR(24) NOT NULL DEFAULT 'pending',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `max_attempts` INTEGER NOT NULL DEFAULT 2,
    `scheduled_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `sent_at` DATETIME(3) NULL,
    `error_message` VARCHAR(2048) NOT NULL DEFAULT '',
    `whatsapp_message_id` VARCHAR(191) NOT NULL DEFAULT '',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `message_queue_idempotency_key_key`(`idempotency_key`),
    INDEX `message_queue_status_scheduled_at_idx`(`status`, `scheduled_at`),
    INDEX `message_queue_campaign_id_status_idx`(`campaign_id`, `status`),
    INDEX `message_queue_dedupe_key_idx`(`dedupe_key`),
    INDEX `message_queue_source_event_id_message_type_idx`(`source_event_id`, `message_type`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `message_history` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `direction` VARCHAR(16) NOT NULL,
    `contact_id` INTEGER NULL,
    `campaign_id` INTEGER NULL,
    `queue_id` INTEGER NULL,
    `phone` VARCHAR(32) NOT NULL,
    `contact_name` VARCHAR(191) NOT NULL DEFAULT '',
    `message_type` VARCHAR(64) NOT NULL DEFAULT 'manual',
    `body` LONGTEXT NOT NULL,
    `media_type` VARCHAR(24) NOT NULL DEFAULT 'none',
    `media_filename` VARCHAR(255) NOT NULL DEFAULT '',
    `status` VARCHAR(32) NOT NULL,
    `error_message` VARCHAR(2048) NOT NULL DEFAULT '',
    `whatsapp_message_id` VARCHAR(191) NOT NULL DEFAULT '',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `message_history_created_at_idx`(`created_at`),
    INDEX `message_history_phone_created_at_idx`(`phone`, `created_at`),
    INDEX `message_history_direction_status_created_at_idx`(`direction`, `status`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ai_conversations` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `provider` VARCHAR(32) NOT NULL DEFAULT 'dashboard',
    `external_id` VARCHAR(191) NOT NULL,
    `user_id` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `ai_conversations_user_id_updated_at_idx`(`user_id`, `updated_at`),
    UNIQUE INDEX `ai_conversations_provider_external_id_key`(`provider`, `external_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ai_messages` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `conversation_id` INTEGER NOT NULL,
    `role` VARCHAR(24) NOT NULL,
    `content` LONGTEXT NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ai_messages_conversation_id_created_at_idx`(`conversation_id`, `created_at`),
    INDEX `ai_messages_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `whatsapp_webhook_events` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `external_event_id` VARCHAR(191) NOT NULL,
    `event_type` VARCHAR(64) NOT NULL,
    `payload_hash` CHAR(64) NOT NULL,
    `received_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `whatsapp_webhook_events_external_event_id_key`(`external_event_id`),
    INDEX `whatsapp_webhook_events_received_at_idx`(`received_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `whatsapp_inbound_events` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `external_message_id` VARCHAR(191) NOT NULL,
    `webhook_event_id` INTEGER NULL,
    `phone` VARCHAR(32) NOT NULL,
    `body` LONGTEXT NOT NULL,
    `media_type` VARCHAR(24) NOT NULL DEFAULT 'none',
    `media_filename` VARCHAR(255) NOT NULL DEFAULT '',
    `profile_name` VARCHAR(191) NOT NULL DEFAULT '',
    `message_history_id` INTEGER NULL,
    `status` VARCHAR(24) NOT NULL DEFAULT 'pending',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `error_message` VARCHAR(2048) NOT NULL DEFAULT '',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `whatsapp_inbound_events_external_message_id_key`(`external_message_id`),
    UNIQUE INDEX `whatsapp_inbound_events_message_history_id_key`(`message_history_id`),
    INDEX `whatsapp_inbound_events_status_created_at_idx`(`status`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `automation_rules` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `trigger_type` VARCHAR(32) NOT NULL DEFAULT 'keyword',
    `keywords` JSON NOT NULL,
    `match_mode` VARCHAR(24) NOT NULL DEFAULT 'contains',
    `response_template` LONGTEXT NOT NULL,
    `template_id` INTEGER NULL,
    `cooldown_minutes` INTEGER NOT NULL DEFAULT 30,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `hit_count` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `automation_rules_is_active_trigger_type_idx`(`is_active`, `trigger_type`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `automation_cooldowns` (
    `rule_id` INTEGER NOT NULL,
    `contact_id` INTEGER NULL,
    `contact_phone` VARCHAR(32) NOT NULL,
    `last_triggered_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `automation_cooldowns_contact_id_idx`(`contact_id`),
    PRIMARY KEY (`rule_id`, `contact_phone`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `safety_state` (
    `id` INTEGER NOT NULL DEFAULT 1,
    `is_halted` BOOLEAN NOT NULL DEFAULT false,
    `halt_reason` VARCHAR(500) NOT NULL DEFAULT '',
    `halted_at` DATETIME(3) NULL,
    `consecutive_failures` INTEGER NOT NULL DEFAULT 0,
    `queue_paused` BOOLEAN NOT NULL DEFAULT false,
    `last_sent_at` DATETIME(3) NULL,
    `last_incident_id` INTEGER NULL,
    `reviewed_by` INTEGER NULL,
    `reviewed_at` DATETIME(3) NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `safety_incidents` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `severity` VARCHAR(24) NOT NULL,
    `code` VARCHAR(64) NOT NULL,
    `message` VARCHAR(1000) NOT NULL,
    `details` JSON NULL,
    `resolved` BOOLEAN NOT NULL DEFAULT false,
    `resolved_by` INTEGER NULL,
    `resolution_notes` VARCHAR(2048) NOT NULL DEFAULT '',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `resolved_at` DATETIME(3) NULL,

    INDEX `safety_incidents_resolved_severity_created_at_idx`(`resolved`, `severity`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `whatsapp_status_events` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `external_status_id` VARCHAR(191) NOT NULL,
    `webhook_event_id` INTEGER NULL,
    `whatsapp_message_id` VARCHAR(191) NOT NULL,
    `status` VARCHAR(32) NOT NULL,
    `error_message` VARCHAR(2048) NOT NULL DEFAULT '',
    `processed_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `whatsapp_status_events_external_status_id_key`(`external_status_id`),
    INDEX `whatsapp_status_events_processed_at_created_at_idx`(`processed_at`, `created_at`),
    INDEX `whatsapp_status_events_whatsapp_message_id_status_idx`(`whatsapp_message_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `activity_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `level` VARCHAR(16) NOT NULL DEFAULT 'info',
    `category` VARCHAR(64) NOT NULL,
    `message` VARCHAR(1000) NOT NULL,
    `meta` JSON NOT NULL,
    `user_id` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `activity_logs_created_at_idx`(`created_at`),
    INDEX `activity_logs_category_created_at_idx`(`category`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `session_metadata` (
    `provider` VARCHAR(64) NOT NULL,
    `encrypted_payload` LONGTEXT NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`provider`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `media_assets` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `storage_key` VARCHAR(512) NOT NULL,
    `upload_key` VARCHAR(512) NULL,
    `original_name` VARCHAR(255) NOT NULL,
    `mime_type` VARCHAR(127) NOT NULL,
    `size_bytes` INTEGER NOT NULL,
    `sha256` CHAR(64) NULL,
    `status` VARCHAR(24) NOT NULL DEFAULT 'pending',
    `expires_at` DATETIME(3) NULL,
    `created_by` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `media_assets_storage_key_key`(`storage_key`),
    UNIQUE INDEX `media_assets_upload_key_key`(`upload_key`),
    INDEX `media_assets_created_by_created_at_idx`(`created_by`, `created_at`),
    INDEX `media_assets_status_expires_at_idx`(`status`, `expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `backup_artifacts` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `storage_key` VARCHAR(512) NOT NULL,
    `format` VARCHAR(32) NOT NULL,
    `encryption` VARCHAR(64) NOT NULL DEFAULT 'none',
    `size_bytes` INTEGER NOT NULL,
    `sha256` CHAR(64) NOT NULL,
    `created_by` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expires_at` DATETIME(3) NULL,

    UNIQUE INDEX `backup_artifacts_storage_key_key`(`storage_key`),
    INDEX `backup_artifacts_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `background_jobs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `type` VARCHAR(64) NOT NULL,
    `status` VARCHAR(24) NOT NULL DEFAULT 'pending',
    `payload` JSON NOT NULL,
    `dedupe_key` VARCHAR(191) NULL,
    `run_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `locked_until` DATETIME(3) NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `max_attempts` INTEGER NOT NULL DEFAULT 5,
    `last_error` VARCHAR(2048) NOT NULL DEFAULT '',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `background_jobs_dedupe_key_key`(`dedupe_key`),
    INDEX `background_jobs_status_run_at_idx`(`status`, `run_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `job_executions` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `job_id` INTEGER NOT NULL,
    `status` VARCHAR(24) NOT NULL,
    `started_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finished_at` DATETIME(3) NULL,
    `error` VARCHAR(2048) NOT NULL DEFAULT '',
    `result` JSON NULL,

    INDEX `job_executions_job_id_started_at_idx`(`job_id`, `started_at`),
    INDEX `job_executions_status_started_at_idx`(`status`, `started_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_rate_limits` (
    `bucket_key` CHAR(64) NOT NULL,
    `hit_count` INTEGER NOT NULL DEFAULT 0,
    `window_started_at` DATETIME(3) NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `auth_rate_limits_updated_at_idx`(`updated_at`),
    PRIMARY KEY (`bucket_key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `system_state` (
    `id` INTEGER NOT NULL DEFAULT 1,
    `admin_setup_complete` BOOLEAN NOT NULL DEFAULT false,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `migration_tracking` (
    `version` VARCHAR(191) NOT NULL,
    `applied_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`version`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `group_members` ADD CONSTRAINT `group_members_group_id_fkey` FOREIGN KEY (`group_id`) REFERENCES `contact_groups`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `group_members` ADD CONSTRAINT `group_members_contact_id_fkey` FOREIGN KEY (`contact_id`) REFERENCES `contacts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `consent_events` ADD CONSTRAINT `consent_events_contact_id_fkey` FOREIGN KEY (`contact_id`) REFERENCES `contacts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `consent_events` ADD CONSTRAINT `consent_events_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `templates` ADD CONSTRAINT `templates_media_asset_id_fkey` FOREIGN KEY (`media_asset_id`) REFERENCES `media_assets`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `campaigns` ADD CONSTRAINT `campaigns_template_id_fkey` FOREIGN KEY (`template_id`) REFERENCES `templates`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `campaigns` ADD CONSTRAINT `campaigns_media_asset_id_fkey` FOREIGN KEY (`media_asset_id`) REFERENCES `media_assets`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `campaigns` ADD CONSTRAINT `campaigns_created_by_fkey` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_queue` ADD CONSTRAINT `message_queue_campaign_id_fkey` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_queue` ADD CONSTRAINT `message_queue_contact_id_fkey` FOREIGN KEY (`contact_id`) REFERENCES `contacts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_queue` ADD CONSTRAINT `message_queue_media_asset_id_fkey` FOREIGN KEY (`media_asset_id`) REFERENCES `media_assets`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_history` ADD CONSTRAINT `message_history_contact_id_fkey` FOREIGN KEY (`contact_id`) REFERENCES `contacts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_history` ADD CONSTRAINT `message_history_campaign_id_fkey` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_history` ADD CONSTRAINT `message_history_queue_id_fkey` FOREIGN KEY (`queue_id`) REFERENCES `message_queue`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ai_conversations` ADD CONSTRAINT `ai_conversations_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ai_messages` ADD CONSTRAINT `ai_messages_conversation_id_fkey` FOREIGN KEY (`conversation_id`) REFERENCES `ai_conversations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `whatsapp_inbound_events` ADD CONSTRAINT `whatsapp_inbound_events_webhook_event_id_fkey` FOREIGN KEY (`webhook_event_id`) REFERENCES `whatsapp_webhook_events`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `whatsapp_inbound_events` ADD CONSTRAINT `whatsapp_inbound_events_message_history_id_fkey` FOREIGN KEY (`message_history_id`) REFERENCES `message_history`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_rules` ADD CONSTRAINT `automation_rules_template_id_fkey` FOREIGN KEY (`template_id`) REFERENCES `templates`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_cooldowns` ADD CONSTRAINT `automation_cooldowns_rule_id_fkey` FOREIGN KEY (`rule_id`) REFERENCES `automation_rules`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_cooldowns` ADD CONSTRAINT `automation_cooldowns_contact_id_fkey` FOREIGN KEY (`contact_id`) REFERENCES `contacts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `safety_state` ADD CONSTRAINT `safety_state_reviewed_by_fkey` FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `safety_incidents` ADD CONSTRAINT `safety_incidents_resolved_by_fkey` FOREIGN KEY (`resolved_by`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `whatsapp_status_events` ADD CONSTRAINT `whatsapp_status_events_webhook_event_id_fkey` FOREIGN KEY (`webhook_event_id`) REFERENCES `whatsapp_webhook_events`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `activity_logs` ADD CONSTRAINT `activity_logs_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `media_assets` ADD CONSTRAINT `media_assets_created_by_fkey` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `backup_artifacts` ADD CONSTRAINT `backup_artifacts_created_by_fkey` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `job_executions` ADD CONSTRAINT `job_executions_job_id_fkey` FOREIGN KEY (`job_id`) REFERENCES `background_jobs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO system_state (id, admin_setup_complete) VALUES (1, 0);
INSERT INTO safety_state (id, is_halted, consecutive_failures, queue_paused) VALUES (1, 0, 0, 0);
