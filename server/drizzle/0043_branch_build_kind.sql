ALTER TYPE "public"."build_kind" ADD VALUE 'branch';--> statement-breakpoint
ALTER TABLE "builds" ADD COLUMN "from_version" integer;