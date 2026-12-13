CREATE TABLE "tenant_spending" (
	"tenant_id" integer PRIMARY KEY NOT NULL,
	"allowance_usd" double precision DEFAULT 25 NOT NULL,
	"monthly_limit_usd" double precision,
	"confirm_above_usd" double precision,
	"hosting_usd_per_app" double precision DEFAULT 5 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "builds" ADD COLUMN "charged" boolean;--> statement-breakpoint
ALTER TABLE "builds" ADD COLUMN "charged_usd" double precision;--> statement-breakpoint
ALTER TABLE "builds" ADD COLUMN "limit_reason" text;--> statement-breakpoint
ALTER TABLE "tenant_spending" ADD CONSTRAINT "tenant_spending_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;