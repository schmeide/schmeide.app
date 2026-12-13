CREATE TABLE "build_schemas" (
	"build_id" integer PRIMARY KEY NOT NULL,
	"tables" jsonb NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "build_schemas" ADD CONSTRAINT "build_schemas_build_id_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."builds"("id") ON DELETE cascade ON UPDATE no action;