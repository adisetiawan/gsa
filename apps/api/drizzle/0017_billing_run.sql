PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_invoices` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`number` text,
	`year` integer,
	`seq` integer,
	`state` text DEFAULT 'draft' NOT NULL,
	`issue_date` text,
	`due_date` text,
	`created_by` text,
	`period_start` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`voided_at` text,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_invoices`("id", "account_id", "number", "year", "seq", "state", "issue_date", "due_date", "created_by", "period_start", "created_at", "updated_at", "voided_at") SELECT "id", "account_id", "number", "year", "seq", "state", "issue_date", "due_date", "created_by", "period_start", "created_at", "updated_at", "voided_at" FROM `invoices`;--> statement-breakpoint
DROP TABLE `invoices`;--> statement-breakpoint
ALTER TABLE `__new_invoices` RENAME TO `invoices`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `invoices_number_unique` ON `invoices` (`number`);--> statement-breakpoint
CREATE UNIQUE INDEX `invoices_year_seq_idx` ON `invoices` (`year`,`seq`);--> statement-breakpoint
CREATE UNIQUE INDEX `invoices_account_period_idx` ON `invoices` (`account_id`,`period_start`);--> statement-breakpoint
CREATE INDEX `invoices_account_idx` ON `invoices` (`account_id`);--> statement-breakpoint
CREATE INDEX `invoices_due_idx` ON `invoices` (`state`,`due_date`);--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD `period_start` text;--> statement-breakpoint
CREATE INDEX `invoice_lines_period_idx` ON `invoice_lines` (`membership_id`,`period_start`);