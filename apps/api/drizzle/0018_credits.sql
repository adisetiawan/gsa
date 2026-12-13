CREATE TABLE `credit_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`membership_id` text NOT NULL,
	`member_id` text NOT NULL,
	`kind` text NOT NULL,
	`amount` integer NOT NULL,
	`session_id` text,
	`reverses_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`membership_id`) REFERENCES `memberships`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`session_id`) REFERENCES `class_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `credit_entries_reverses_id_unique` ON `credit_entries` (`reverses_id`);--> statement-breakpoint
CREATE INDEX `credit_entries_membership_idx` ON `credit_entries` (`membership_id`);--> statement-breakpoint
CREATE INDEX `credit_entries_session_idx` ON `credit_entries` (`session_id`,`member_id`);--> statement-breakpoint
CREATE TABLE `uncovered_attendance` (
	`session_id` text NOT NULL,
	`member_id` text NOT NULL,
	`flagged_at` text NOT NULL,
	PRIMARY KEY(`session_id`, `member_id`),
	FOREIGN KEY (`session_id`) REFERENCES `class_sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
