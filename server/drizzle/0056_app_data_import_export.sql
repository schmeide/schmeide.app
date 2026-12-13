CREATE TABLE "app_data_access_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"project_id" integer,
	"tenant_id" integer,
	"user_id" text NOT NULL,
	"action" text NOT NULL,
	"table_name" text,
	"detail" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_data_imports" (
	"id" serial PRIMARY KEY NOT NULL,
	"project_id" integer NOT NULL,
	"table_name" text NOT NULL,
	"file_name" text NOT NULL,
	"inserted_count" integer NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"primary_key_column" text NOT NULL,
	"inserted_keys" jsonb NOT NULL,
	"undone_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_data_access_log" ADD CONSTRAINT "app_data_access_log_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_data_access_log" ADD CONSTRAINT "app_data_access_log_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_data_imports" ADD CONSTRAINT "app_data_imports_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_data_access_log_project_created_at_idx" ON "app_data_access_log" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "app_data_access_log_tenant_created_at_idx" ON "app_data_access_log" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "app_data_imports_project_table_idx" ON "app_data_imports" USING btree ("project_id","table_name");