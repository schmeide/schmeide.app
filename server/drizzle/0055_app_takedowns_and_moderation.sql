ALTER TYPE "public"."project_status" ADD VALUE 'taken_offline';--> statement-breakpoint
CREATE TABLE "app_takedowns" (
	"id" serial PRIMARY KEY NOT NULL,
	"project_id" integer NOT NULL,
	"tenant_id" integer NOT NULL,
	"report_id" integer,
	"reason" text NOT NULL,
	"explanation" text NOT NULL,
	"taken_offline_by" text NOT NULL,
	"taken_offline_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'offline' NOT NULL,
	"appeal_text" text,
	"appealed_by" text,
	"appealed_at" timestamp with time zone,
	"appeal_outcome" text,
	"resolved_by" text,
	"resolved_at" timestamp with time zone,
	"upheld" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_reports" ADD COLUMN "status" text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE "app_reports" ADD COLUMN "decision_summary" text;--> statement-breakpoint
ALTER TABLE "app_reports" ADD COLUMN "decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app_reports" ADD COLUMN "appealed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app_reports" ADD COLUMN "reporter_notified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app_takedowns" ADD CONSTRAINT "app_takedowns_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_takedowns" ADD CONSTRAINT "app_takedowns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_takedowns" ADD CONSTRAINT "app_takedowns_report_id_app_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."app_reports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_takedowns_project_id_idx" ON "app_takedowns" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "app_takedowns_tenant_id_idx" ON "app_takedowns" USING btree ("tenant_id");