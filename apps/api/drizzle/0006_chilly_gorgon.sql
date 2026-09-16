ALTER TABLE "athletes" ADD COLUMN "state" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "athletes" ADD COLUMN "state_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- COM-67: pain flags, red flags and skill levels move from the plan to the athlete. Whatever the
-- athlete's newest plan holds is what they stand at today, so it is copied over; the plan documents
-- keep their stale copy until the next write, and `withCarry` makes the athlete record win.
UPDATE "athletes" AS a
SET "state" = jsonb_strip_nulls(
	jsonb_build_object(
		'version', 1,
		'pain', newest."state" -> 'pain',
		'redFlags', newest."state" -> 'redFlags',
		'skills', newest."state" -> 'skills'
	)
)
FROM (
	SELECT DISTINCT ON ("athlete_id") "athlete_id", "state"
	FROM "program_assignments"
	ORDER BY "athlete_id", ("status" = 'ACTIVE') DESC, "created_at" DESC
) AS newest
WHERE newest."athlete_id" = a."id"
	AND (newest."state" ? 'pain' OR newest."state" ? 'redFlags' OR newest."state" ? 'skills');
