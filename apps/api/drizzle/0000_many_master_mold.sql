CREATE TABLE "assessments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"athlete_id" uuid NOT NULL,
	"assessed_on" date NOT NULL,
	"body" jsonb NOT NULL,
	"derived" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "athletes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"display_name" text NOT NULL,
	"sex" text,
	"birth_date" date,
	"height_cm" smallint,
	"timezone" text NOT NULL,
	"training_status" text,
	"profile" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "body_logs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"athlete_id" uuid NOT NULL,
	"measured_on" date NOT NULL,
	"weight_kg" numeric(5, 2),
	"waist_cm" numeric(5, 1),
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "body_logs_one_measurement_check" CHECK ("body_logs"."weight_kg" is not null or "body_logs"."waist_cm" is not null)
);
--> statement-breakpoint
CREATE TABLE "cardio_logs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"athlete_id" uuid NOT NULL,
	"workout_id" uuid,
	"slot_index" smallint,
	"exercise_id" text NOT NULL,
	"performed_on" date NOT NULL,
	"minutes" smallint NOT NULL,
	"avg_hr" smallint,
	"max_hr" smallint,
	"hr_first_half" smallint,
	"hr_second_half" smallint,
	"distance_m" integer,
	"avg_watts" smallint,
	"rpe" numeric(3, 1),
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cardio_logs_minutes_check" CHECK ("cardio_logs"."minutes" > 0)
);
--> statement-breakpoint
CREATE TABLE "exercise_sets" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workout_id" uuid NOT NULL,
	"section_index" smallint NOT NULL,
	"slot_index" smallint NOT NULL,
	"set_index" smallint NOT NULL,
	"section_type" text NOT NULL,
	"exercise_id" text NOT NULL,
	"planned_exercise_id" text,
	"variant" text,
	"planned_reps" smallint,
	"planned_kg" numeric(6, 2),
	"planned_seconds" smallint,
	"planned_meters" smallint,
	"planned_rpe_max" numeric(3, 1),
	"actual_reps" smallint,
	"actual_kg" numeric(6, 2),
	"actual_seconds" smallint,
	"actual_meters" smallint,
	"rpe" numeric(3, 1),
	"completed" boolean DEFAULT false NOT NULL,
	"note" text,
	"logged_at" timestamp with time zone,
	CONSTRAINT "exercise_sets_rpe_check" CHECK ("exercise_sets"."rpe" is null or ("exercise_sets"."rpe" between 1 and 10 and "exercise_sets"."rpe" * 2 = floor("exercise_sets"."rpe" * 2))),
	CONSTRAINT "exercise_sets_kg_check" CHECK (coalesce("exercise_sets"."actual_kg", 0) >= 0 and coalesce("exercise_sets"."planned_kg", 0) >= 0),
	CONSTRAINT "exercise_sets_reps_check" CHECK (coalesce("exercise_sets"."actual_reps", 0) >= 0 and coalesce("exercise_sets"."planned_reps", 1) >= 1)
);
--> statement-breakpoint
CREATE TABLE "exercises" (
	"id" text PRIMARY KEY NOT NULL,
	"pattern" text NOT NULL,
	"acl_classification" text NOT NULL,
	"available" boolean NOT NULL,
	"drill" boolean NOT NULL,
	"isolation" boolean NOT NULL,
	"body" jsonb NOT NULL,
	"seed_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pain_reports" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"athlete_id" uuid NOT NULL,
	"workout_id" uuid,
	"exercise_set_id" uuid,
	"exercise_id" text,
	"joint" text NOT NULL,
	"class" text NOT NULL,
	"severity" smallint NOT NULL,
	"note" text,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pain_reports_severity_check" CHECK ("pain_reports"."severity" between 0 and 10)
);
--> statement-breakpoint
CREATE TABLE "program_assignments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"athlete_id" uuid NOT NULL,
	"template_id" text NOT NULL,
	"template_version" text NOT NULL,
	"start_date" date NOT NULL,
	"current_week_index" smallint DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"parameter_values" jsonb NOT NULL,
	"day_mapping" jsonb NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state_version" smallint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "program_assignments_status_check" CHECK ("program_assignments"."status" in ('ACTIVE', 'PAUSED', 'COMPLETED')),
	CONSTRAINT "program_assignments_week_check" CHECK ("program_assignments"."current_week_index" >= 1)
);
--> statement-breakpoint
CREATE TABLE "program_templates" (
	"id" text NOT NULL,
	"version" text NOT NULL,
	"format_version" text NOT NULL,
	"body" jsonb NOT NULL,
	"seed_hash" text NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "program_templates_id_version_pk" PRIMARY KEY("id","version")
);
--> statement-breakpoint
CREATE TABLE "skill_ladders" (
	"skill_id" text PRIMARY KEY NOT NULL,
	"body" jsonb NOT NULL,
	"seed_hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workouts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"athlete_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"session_id" text NOT NULL,
	"block_id" text NOT NULL,
	"week_index" smallint NOT NULL,
	"phase" text NOT NULL,
	"planned_on" date NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"status" text DEFAULT 'PLANNED' NOT NULL,
	"check_in" jsonb,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workouts_status_check" CHECK ("workouts"."status" in ('PLANNED', 'IN_PROGRESS', 'COMPLETED', 'ABANDONED')),
	CONSTRAINT "workouts_finished_after_started_check" CHECK ("workouts"."finished_at" is null or "workouts"."started_at" is null or "workouts"."finished_at" >= "workouts"."started_at")
);
--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_athlete_id_athletes_id_fk" FOREIGN KEY ("athlete_id") REFERENCES "public"."athletes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "athletes" ADD CONSTRAINT "athletes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "body_logs" ADD CONSTRAINT "body_logs_athlete_id_athletes_id_fk" FOREIGN KEY ("athlete_id") REFERENCES "public"."athletes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cardio_logs" ADD CONSTRAINT "cardio_logs_athlete_id_athletes_id_fk" FOREIGN KEY ("athlete_id") REFERENCES "public"."athletes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cardio_logs" ADD CONSTRAINT "cardio_logs_workout_id_workouts_id_fk" FOREIGN KEY ("workout_id") REFERENCES "public"."workouts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cardio_logs" ADD CONSTRAINT "cardio_logs_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_sets" ADD CONSTRAINT "exercise_sets_workout_id_workouts_id_fk" FOREIGN KEY ("workout_id") REFERENCES "public"."workouts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_sets" ADD CONSTRAINT "exercise_sets_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_sets" ADD CONSTRAINT "exercise_sets_planned_exercise_id_exercises_id_fk" FOREIGN KEY ("planned_exercise_id") REFERENCES "public"."exercises"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pain_reports" ADD CONSTRAINT "pain_reports_athlete_id_athletes_id_fk" FOREIGN KEY ("athlete_id") REFERENCES "public"."athletes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pain_reports" ADD CONSTRAINT "pain_reports_workout_id_workouts_id_fk" FOREIGN KEY ("workout_id") REFERENCES "public"."workouts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pain_reports" ADD CONSTRAINT "pain_reports_exercise_set_id_exercise_sets_id_fk" FOREIGN KEY ("exercise_set_id") REFERENCES "public"."exercise_sets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pain_reports" ADD CONSTRAINT "pain_reports_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "program_assignments" ADD CONSTRAINT "program_assignments_athlete_id_athletes_id_fk" FOREIGN KEY ("athlete_id") REFERENCES "public"."athletes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "program_assignments" ADD CONSTRAINT "program_assignments_template_fk" FOREIGN KEY ("template_id","template_version") REFERENCES "public"."program_templates"("id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workouts" ADD CONSTRAINT "workouts_athlete_id_athletes_id_fk" FOREIGN KEY ("athlete_id") REFERENCES "public"."athletes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workouts" ADD CONSTRAINT "workouts_assignment_id_program_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."program_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assessments_athlete_date_idx" ON "assessments" USING btree ("athlete_id","assessed_on" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "athletes_user_id_idx" ON "athletes" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "body_logs_athlete_date_idx" ON "body_logs" USING btree ("athlete_id","measured_on");--> statement-breakpoint
CREATE INDEX "cardio_logs_athlete_date_idx" ON "cardio_logs" USING btree ("athlete_id","performed_on" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "exercise_sets_position_idx" ON "exercise_sets" USING btree ("workout_id","section_index","slot_index","set_index");--> statement-breakpoint
CREATE INDEX "exercise_sets_exercise_workout_idx" ON "exercise_sets" USING btree ("exercise_id","workout_id");--> statement-breakpoint
CREATE INDEX "pain_reports_athlete_time_idx" ON "pain_reports" USING btree ("athlete_id","reported_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "program_assignments_one_active_idx" ON "program_assignments" USING btree ("athlete_id") WHERE "program_assignments"."status" = 'ACTIVE';--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_idx" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "workouts_athlete_planned_idx" ON "workouts" USING btree ("athlete_id","planned_on" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "workouts_athlete_finished_idx" ON "workouts" USING btree ("athlete_id","finished_at" DESC NULLS LAST);