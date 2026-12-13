CREATE TABLE `class_coaches` (
	`class_id` text NOT NULL,
	`account_id` text NOT NULL,
	PRIMARY KEY(`class_id`, `account_id`),
	FOREIGN KEY (`class_id`) REFERENCES `classes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `class_types` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`default_capacity` integer NOT NULL,
	`is_billable` integer NOT NULL,
	`archived_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `classes` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`class_type_id` text NOT NULL,
	`duration_minutes` integer NOT NULL,
	`capacity` integer NOT NULL,
	`archived_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`class_type_id`) REFERENCES `class_types`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `classes_type_idx` ON `classes` (`class_type_id`);--> statement-breakpoint
-- CAT-1 defaults, seeded once. Staff rename, edit or archive them like any other type.
INSERT INTO `class_types` (`id`, `name`, `default_capacity`, `is_billable`, `archived_at`, `created_at`, `updated_at`) VALUES
	('group', 'Group', 12, 1, NULL, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
	('private', 'Private 1-on-1', 1, 1, NULL, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
	('trial', 'Trial', 6, 0, NULL, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
	('free', 'Free', 20, 0, NULL, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z');
