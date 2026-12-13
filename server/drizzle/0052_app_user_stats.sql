CREATE TABLE "app_stats" (
	"project_id" integer NOT NULL,
	"day" text NOT NULL,
	"data" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_stats_project_id_day_pk" PRIMARY KEY("project_id","day")
);
--> statement-breakpoint
CREATE TABLE "project_stats_state" (
	"project_id" integer PRIMARY KEY NOT NULL,
	"stats_secret" text NOT NULL,
	"status" text DEFAULT 'unknown' NOT NULL,
	"last_refreshed_at" timestamp with time zone,
	"last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_stats" ADD CONSTRAINT "app_stats_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_stats_state" ADD CONSTRAINT "project_stats_state_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;