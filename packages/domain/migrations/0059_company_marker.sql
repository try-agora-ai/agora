ALTER TABLE "collection" ADD COLUMN "is_company" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "collection_workspace_id_company_active_key" ON "collection" USING btree ("workspace_id") WHERE "collection"."is_company" and "collection"."status" = 'active';--> statement-breakpoint
-- #946: mark only the Company #909 made, never another Collection called "Company". The 0055 backfill wrote now(),
-- the same instant the migrator recorded as its applied_at; sign-up wrote it with its workspace, whose id starts with
-- the creation time in milliseconds (ADR-0013). At most one per workspace, the earliest; a second run marks nothing.
-- A Company restricted before this runs stays an ordinary Collection; the check below comes after, so it never fails.
UPDATE "collection" SET "is_company" = true
WHERE "id" IN (
  SELECT DISTINCT ON (c."workspace_id") c."id"
  FROM "collection" c
  CROSS JOIN LATERAL (
    SELECT timestamptz 'epoch'
      + ('x' || substr(replace(c."workspace_id"::text, '-', ''), 1, 12))::bit(48)::bigint * interval '1 millisecond'
      AS "started_at"
  ) w
  WHERE c."status" = 'active' AND c."audience" = 'open'
    AND (
      c."created_at" = (SELECT "applied_at" FROM "agora_migrations" WHERE "name" = '0055_company_collection.sql')
      OR (c."name" = 'Company' AND c."created_at" >= w."started_at" AND c."created_at" < w."started_at" + interval '1 minute')
    )
    AND NOT EXISTS (
      SELECT 1 FROM "collection" m WHERE m."workspace_id" = c."workspace_id" AND m."is_company" AND m."status" = 'active'
    )
  ORDER BY c."workspace_id", c."created_at", c."id"
);
--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_company_open_check" CHECK (not "collection"."is_company" or "collection"."audience" = 'open');
