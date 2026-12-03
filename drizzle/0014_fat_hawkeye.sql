ALTER TABLE `tickets` ADD `chatThreadId` integer REFERENCES chat_threads(id) ON DELETE SET NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `tickets_chatThreadId_unique` ON `tickets` (`chatThreadId`);
