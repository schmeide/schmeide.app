CREATE TYPE "public"."orphan_kind" AS ENUM('kube_namespace', 'kube_app', 'app_database', 'forgejo_repo', 'acr_repo', 'file_prefix');--> statement-breakpoint
CREATE TABLE "cloud_orphans" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" "orphan_kind" NOT NULL,
	"identifier" text NOT NULL,
	"estimated_monthly_usd" double precision NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"seen_count" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "orphan_cleanup_config" (
	"kind" "orphan_kind" PRIMARY KEY NOT NULL,
	"delete_enabled" boolean DEFAULT false NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orphan_cleanup_config" ADD CONSTRAINT "orphan_cleanup_config_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cloud_orphans_kind_identifier_idx" ON "cloud_orphans" USING btree ("kind","identifier");