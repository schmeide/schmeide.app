CREATE TABLE "project_domains" (
	"id" serial PRIMARY KEY NOT NULL,
	"project_id" integer NOT NULL,
	"domain" text NOT NULL,
	"state" text DEFAULT 'waiting_records' NOT NULL,
	"verification_token" text NOT NULL,
	"cname_target" text NOT NULL,
	"provider" text DEFAULT 'generic' NOT NULL,
	"found_records" jsonb DEFAULT '{"txtValues":[],"cnameValues":[],"aValues":[]}'::jsonb NOT NULL,
	"share_token" text NOT NULL,
	"last_error" text,
	"last_checked_at" timestamp with time zone,
	"connected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_domains_project_id_unique" UNIQUE("project_id"),
	CONSTRAINT "project_domains_share_token_unique" UNIQUE("share_token")
);
--> statement-breakpoint
ALTER TABLE "project_domains" ADD CONSTRAINT "project_domains_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_domains_active_domain_idx" ON "project_domains" USING btree ("domain") WHERE "project_domains"."state" in ('securing', 'connected');--> statement-breakpoint
CREATE INDEX "project_domains_domain_idx" ON "project_domains" USING btree ("domain");