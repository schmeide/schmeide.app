ALTER TYPE "public"."build_kind" ADD VALUE 'template';--> statement-breakpoint
ALTER TABLE "builds" ADD COLUMN "template_sha" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "template_sha" text;