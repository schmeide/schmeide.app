CREATE TABLE "business_closures" (
	"tenant_id" integer PRIMARY KEY NOT NULL,
	"state" text DEFAULT 'closing' NOT NULL,
	"requested_by" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"offline_at" timestamp with time zone NOT NULL,
	"delete_at" timestamp with time zone NOT NULL,
	"reason" text,
	"feedback" text,
	"last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_exit_feedback" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer,
	"reason" text,
	"feedback" text,
	"closed_immediately" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "business_closures" ADD CONSTRAINT "business_closures_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;