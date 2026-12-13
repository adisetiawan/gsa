CREATE TABLE `membership_type_class_types` (
	`membership_type_id` text NOT NULL,
	`class_type_id` text NOT NULL,
	PRIMARY KEY(`membership_type_id`, `class_type_id`),
	FOREIGN KEY (`membership_type_id`) REFERENCES `membership_types`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`class_type_id`) REFERENCES `class_types`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `membership_types` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`price_minor` integer NOT NULL,
	`period` text,
	`weekly_cap` integer,
	`credits` integer,
	`valid_days` integer,
	`absent_consumes_credit` integer DEFAULT false NOT NULL,
	`archived_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
