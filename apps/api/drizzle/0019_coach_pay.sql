CREATE TABLE `class_type_rates` (
	`class_type_id` text PRIMARY KEY NOT NULL,
	`rate_minor` integer NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`class_type_id`) REFERENCES `class_types`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`updated_by`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `coach_rates` (
	`coach_id` text NOT NULL,
	`class_type_id` text NOT NULL,
	`rate_minor` integer NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`coach_id`, `class_type_id`),
	FOREIGN KEY (`coach_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`class_type_id`) REFERENCES `class_types`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`updated_by`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `coach_session_pay` (
	`session_id` text NOT NULL,
	`coach_id` text NOT NULL,
	`class_type_id` text NOT NULL,
	`minutes` integer NOT NULL,
	`rate_minor` integer NOT NULL,
	`rate_source` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`starts_at` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`session_id`, `coach_id`),
	FOREIGN KEY (`session_id`) REFERENCES `class_sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`coach_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`class_type_id`) REFERENCES `class_types`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `coach_session_pay_coach_idx` ON `coach_session_pay` (`coach_id`,`starts_at`);--> statement-breakpoint
CREATE INDEX `coach_session_pay_starts_idx` ON `coach_session_pay` (`starts_at`);