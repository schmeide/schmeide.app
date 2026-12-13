CREATE TYPE "public"."app_report_reason" AS ENUM('copies_my_work', 'impersonation', 'harmful', 'other');--> statement-breakpoint
CREATE TYPE "public"."unbuildable_request_source" AS ENUM('start', 'heads_up', 'other');--> statement-breakpoint
CREATE TABLE "app_report_hits" (
	"id" serial PRIMARY KEY NOT NULL,
	"bucket" text NOT NULL,
	"key" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_reports" (
	"id" serial PRIMARY KEY NOT NULL,
	"app_url" varchar(500) NOT NULL,
	"reason" "app_report_reason" NOT NULL,
	"details" text NOT NULL,
	"reply_email" text NOT NULL,
	"project_id" integer,
	"tenant_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "help_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text,
	"email" text NOT NULL,
	"tenant_id" integer,
	"project_id" integer,
	"build_id" integer,
	"build_status" "build_status",
	"subject" varchar(200) NOT NULL,
	"message" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_notice" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"message" text NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_notice_singleton" CHECK ("support_notice"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "unbuildable_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"description" text NOT NULL,
	"source" "unbuildable_request_source" NOT NULL,
	"tenant_id" integer,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_reports" ADD CONSTRAINT "app_reports_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_reports" ADD CONSTRAINT "app_reports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "help_messages" ADD CONSTRAINT "help_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "help_messages" ADD CONSTRAINT "help_messages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "help_messages" ADD CONSTRAINT "help_messages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "help_messages" ADD CONSTRAINT "help_messages_build_id_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."builds"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_notice" ADD CONSTRAINT "support_notice_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unbuildable_requests" ADD CONSTRAINT "unbuildable_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unbuildable_requests" ADD CONSTRAINT "unbuildable_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_report_hits_bucket_key_at_idx" ON "app_report_hits" USING btree ("bucket","key","at");--> statement-breakpoint
CREATE INDEX "app_reports_project_created_at_idx" ON "app_reports" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "help_messages_tenant_created_at_idx" ON "help_messages" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "unbuildable_requests_source_created_at_idx" ON "unbuildable_requests" USING btree ("source","created_at");