CREATE TABLE "project_tiers" (
	"project_id" integer PRIMARY KEY NOT NULL,
	"tier" text DEFAULT 'build' NOT NULL,
	"rule_version" text NOT NULL,
	"causes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"spreadsheet_columns" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"overridden_by" text,
	"override_reason" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_tiers" ADD CONSTRAINT "project_tiers_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;