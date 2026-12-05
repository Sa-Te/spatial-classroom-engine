ALTER TABLE "scenes" ALTER COLUMN "cue_sheet" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "lessons" ADD COLUMN "ready_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "utterances" ADD COLUMN "start_ms" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "utterances" ADD COLUMN "duration_ms" integer NOT NULL;