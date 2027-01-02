CREATE TABLE "archived_group" (
	"group_id" integer PRIMARY KEY NOT NULL,
	"tournament_id" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archived_tournament" (
	"id" integer PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "archived_group" ADD CONSTRAINT "archived_group_tournament_id_archived_tournament_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."archived_tournament"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "archived_group_tournament_idx" ON "archived_group" USING btree ("tournament_id");