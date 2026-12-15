ALTER TABLE `safety_state`
    ADD COLUMN `delivery_lock_token` VARCHAR(64) NOT NULL DEFAULT '',
    ADD COLUMN `delivery_lock_until` DATETIME(3) NULL;
