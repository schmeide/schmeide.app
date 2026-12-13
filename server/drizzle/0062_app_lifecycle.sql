CREATE TABLE "business_lifecycle_exemptions" (
	"tenant_id" integer PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"exempted_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_lifecycle" (
	"project_id" integer PRIMARY KEY NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"offline_reason" text,
	"offline_since" timestamp with time zone,
	"offline_warned_at" timestamp with time zone,
	"delete_warned_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "business_lifecycle_exemptions" ADD CONSTRAINT "business_lifecycle_exemptions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_lifecycle" ADD CONSTRAINT "project_lifecycle_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;