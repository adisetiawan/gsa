CREATE TABLE `otp_codes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`phone` text NOT NULL,
	`purpose` text NOT NULL,
	`code_hash` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`verified_at` text,
	`grant_hash` text,
	`grant_expires_at` text,
	`consumed_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `otp_codes_grant_hash_unique` ON `otp_codes` (`grant_hash`);--> statement-breakpoint
CREATE INDEX `otp_codes_phone_idx` ON `otp_codes` (`phone`,`created_at`);