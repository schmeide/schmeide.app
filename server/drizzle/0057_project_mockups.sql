ALTER TYPE "public"."agent_run_kind" ADD VALUE 'mockup';--> statement-breakpoint
CREATE TABLE "project_mockups" (
	"project_id" integer PRIMARY KEY NOT NULL,
	"spec_hash" text NOT NULL,
	"screens" jsonb NOT NULL,
	"approved_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_mockups" ADD CONSTRAINT "project_mockups_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;