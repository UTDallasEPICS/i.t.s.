ALTER TABLE `chat_thread_members` ADD `last_read_message_id` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE `chat_thread_members` SET `last_read_message_id` = COALESCE(
  (SELECT MAX(`id`) FROM `chat_thread_messages` WHERE `thread_id` = `chat_thread_members`.`thread_id`), 0
);
