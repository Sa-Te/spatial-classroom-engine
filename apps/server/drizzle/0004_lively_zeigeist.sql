-- utterances.utterance_key: the join a cue's atWord reference resolves to.
-- Added in three steps so it applies to a populated table. Pre-0004 rows are
-- backfilled from the stored scene sheet: the director pins the sheet's one
-- utterance to `${sceneId}:u1`, and the builder inserts the utterance only after
-- the sheet is stored. A row whose scene has no sheet stays null and the final
-- SET NOT NULL rejects it loudly as corrupt data.
ALTER TABLE "utterances" ADD COLUMN "utterance_key" text;--> statement-breakpoint
UPDATE "utterances" u SET "utterance_key" = COALESCE(s."cue_sheet"->'utterances'->0->>'id', s."cue_sheet"->>'sceneId' || ':u1') FROM "scenes" s WHERE s."id" = u."scene_id";--> statement-breakpoint
ALTER TABLE "utterances" ALTER COLUMN "utterance_key" SET NOT NULL;
