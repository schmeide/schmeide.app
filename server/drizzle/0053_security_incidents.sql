CREATE TABLE "security_incident_targets" (
	"id" serial PRIMARY KEY NOT NULL,
	"incident_id" integer NOT NULL,
	"project_id" integer,
	"tenant_id" integer,
	"project_name" text NOT NULL,
	"kept_data" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notified_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "security_incidents" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"discovered_at" timestamp with time zone NOT NULL,
	"data_affected" text NOT NULL,
	"actions_taken" text NOT NULL,
	"owner_guidance" text NOT NULL,
	"selection_criteria" jsonb NOT NULL,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notified_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "security_incident_targets" ADD CONSTRAINT "security_incident_targets_incident_id_security_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."security_incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_incident_targets" ADD CONSTRAINT "security_incident_targets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_incident_targets" ADD CONSTRAINT "security_incident_targets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "security_incident_targets_incident_project_idx" ON "security_incident_targets" USING btree ("incident_id","project_id");--> statement-breakpoint
CREATE INDEX "security_incident_targets_incident_id_idx" ON "security_incident_targets" USING btree ("incident_id");--> statement-breakpoint
CREATE INDEX "security_incident_targets_tenant_id_idx" ON "security_incident_targets" USING btree ("tenant_id");