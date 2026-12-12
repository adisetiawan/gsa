CREATE TABLE `members` (
	`id` text PRIMARY KEY NOT NULL,
	`seq` integer NOT NULL,
	`member_no` text NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`date_of_birth` text NOT NULL,
	`gender` text NOT NULL,
	`is_kid` integer NOT NULL,
	`medical_notes` text DEFAULT '' NOT NULL,
	`emergency_name` text NOT NULL,
	`emergency_phone` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`avatar_file` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `members_seq_unique` ON `members` (`seq`);--> statement-breakpoint
CREATE UNIQUE INDEX `members_member_no_unique` ON `members` (`member_no`);--> statement-breakpoint
CREATE INDEX `members_account_idx` ON `members` (`account_id`);--> statement-breakpoint
CREATE INDEX `members_status_idx` ON `members` (`status`);