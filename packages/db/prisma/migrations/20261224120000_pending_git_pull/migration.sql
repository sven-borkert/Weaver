-- A pull that may have reached Git while its outcome is not recorded yet.
ALTER TABLE "Project"
    ADD COLUMN "gitPullBaseSha" VARCHAR(40),
    ADD COLUMN "gitPullMergeSha" VARCHAR(40),
    ADD COLUMN "gitPullNeedsReview" BOOLEAN NOT NULL DEFAULT false;
