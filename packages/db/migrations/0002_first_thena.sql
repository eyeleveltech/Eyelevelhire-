ALTER TABLE "screening_sessions" ADD COLUMN "transcript" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "screening_sessions" ADD COLUMN "duration_secs" integer;