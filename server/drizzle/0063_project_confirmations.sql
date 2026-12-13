CREATE TABLE "project_confirmations" (
	"id" serial PRIMARY KEY NOT NULL,
	"project_id" integer NOT NULL,
	"rule_id" text NOT NULL,
	"rule_version" text NOT NULL,
	"wording" text NOT NULL,
	"confirmed_by" text NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_confirmations" ADD CONSTRAINT "project_confirmations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_confirmations_project_rule_version_idx" ON "project_confirmations" USING btree ("project_id","rule_id","rule_version");--> statement-breakpoint
CREATE INDEX "project_confirmations_project_id_idx" ON "project_confirmations" USING btree ("project_id");