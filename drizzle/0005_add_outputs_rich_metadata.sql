ALTER TABLE outputs ADD COLUMN actual_credits real;
--> statement-breakpoint
ALTER TABLE outputs ADD COLUMN fail_code text;
--> statement-breakpoint
ALTER TABLE outputs ADD COLUMN fail_sub_code text;
--> statement-breakpoint
ALTER TABLE outputs ADD COLUMN fail_message text;
--> statement-breakpoint
ALTER TABLE outputs ADD COLUMN created_at_ms integer;
--> statement-breakpoint
ALTER TABLE outputs ADD COLUMN finished_at_ms integer;
--> statement-breakpoint
ALTER TABLE outputs ADD COLUMN requested_duration_seconds integer;
--> statement-breakpoint
ALTER TABLE outputs ADD COLUMN seed text;
--> statement-breakpoint
ALTER TABLE outputs ADD COLUMN width integer;
--> statement-breakpoint
ALTER TABLE outputs ADD COLUMN height integer;
--> statement-breakpoint
ALTER TABLE outputs ADD COLUMN mime_type text;
--> statement-breakpoint
ALTER TABLE outputs ADD COLUMN moderation_status text;
