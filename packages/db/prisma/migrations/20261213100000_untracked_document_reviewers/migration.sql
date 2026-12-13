BEGIN;

ALTER TABLE "UntrackedDocument"
    ADD COLUMN "reviewedById" UUID,
    ADD COLUMN "reviewedByName" TEXT;
ALTER TABLE "UntrackedDocument" ADD CONSTRAINT "UntrackedDocument_reviewedById_fkey"
    FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "UntrackedDocument_projectId_reviewDueAt_id_idx" ON "UntrackedDocument"("projectId", "reviewDueAt", "id");
CREATE INDEX "UntrackedDocument_projectId_lastReviewedAt_id_idx" ON "UntrackedDocument"("projectId", "lastReviewedAt", "id");
CREATE INDEX "UntrackedDocument_reviewedById_idx" ON "UntrackedDocument"("reviewedById");

CREATE TABLE "UntrackedDocumentReviewer" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "refId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "userId" UUID,
    "groupId" UUID,

    CONSTRAINT "UntrackedDocumentReviewer_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UntrackedDocumentReviewer_documentId_type_refId_key" ON "UntrackedDocumentReviewer"("documentId", "type", "refId");
CREATE INDEX "UntrackedDocumentReviewer_userId_idx" ON "UntrackedDocumentReviewer"("userId");
CREATE INDEX "UntrackedDocumentReviewer_groupId_idx" ON "UntrackedDocumentReviewer"("groupId");
ALTER TABLE "UntrackedDocumentReviewer" ADD CONSTRAINT "UntrackedDocumentReviewer_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "UntrackedDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UntrackedDocumentReviewer" ADD CONSTRAINT "UntrackedDocumentReviewer_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "UntrackedDocumentReviewer" ADD CONSTRAINT "UntrackedDocumentReviewer_groupId_fkey"
    FOREIGN KEY ("groupId") REFERENCES "ReviewerGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill from the stored header: one `key: <JSON>` line each, prefixed with
-- "# " in Python files. Cutting at the closing marker keeps body text out.
CREATE TEMPORARY TABLE "untracked_review_header" ON COMMIT DROP AS
SELECT h."id", h."projectId",
    (regexp_match(h."header", E'\n(?:# )?reviewers: (\\[[^\n]*\\])'))[1]::jsonb AS "reviewers",
    (regexp_match(h."header", E'\n(?:# )?reviewedBy: (\\{[^\n]*\\})'))[1]::jsonb AS "reviewedBy"
FROM (
    SELECT d."id", d."projectId",
        CASE
            WHEN d."content" LIKE E'<!-- weaver\n%' THEN split_part(d."content", E'\n-->\n', 1)
            WHEN d."content" ~ E'^(#![^\n]*\n)?# weaver\n' THEN split_part(d."content", E'\n# /weaver\n', 1)
        END AS "header"
    FROM "UntrackedDocument" d
) h
WHERE h."header" IS NOT NULL;

UPDATE "UntrackedDocument" d
SET "reviewedByName" = h."reviewedBy" ->> 'name',
    "reviewedById" = u."id"
FROM "untracked_review_header" h
LEFT JOIN "User" u ON u."id"::text = h."reviewedBy" ->> 'id'
WHERE h."id" = d."id" AND h."reviewedBy" IS NOT NULL;

-- A reviewer links only to a current member or an existing group of the project.
INSERT INTO "UntrackedDocumentReviewer" ("id", "documentId", "type", "refId", "name", "userId", "groupId")
SELECT gen_random_uuid(), h."id", r."ref" ->> 'type', (r."ref" ->> 'id')::uuid, r."ref" ->> 'name', m."userId", g."id"
FROM "untracked_review_header" h
JOIN "Project" p ON p."id" = h."projectId"
CROSS JOIN LATERAL jsonb_array_elements(h."reviewers") AS r("ref")
LEFT JOIN "Member" m ON r."ref" ->> 'type' = 'user'
    AND m."organizationId" = p."organizationId" AND m."userId"::text = r."ref" ->> 'id'
LEFT JOIN "ReviewerGroup" g ON r."ref" ->> 'type' = 'group'
    AND g."projectId" = h."projectId" AND g."id"::text = r."ref" ->> 'id'
WHERE h."reviewers" IS NOT NULL;

COMMIT;
