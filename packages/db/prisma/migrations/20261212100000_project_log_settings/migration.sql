-- Project log settings and the day-page identity index.
CREATE TABLE "ProjectLogSettings" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "folderPath" VARCHAR(1000) NOT NULL DEFAULT '',
    "yearMonth" BOOLEAN NOT NULL DEFAULT true,
    "timestamps" BOOLEAN NOT NULL DEFAULT true,
    "includeAuthor" BOOLEAN NOT NULL DEFAULT false,
    "correctWithAi" BOOLEAN NOT NULL DEFAULT false,
    "enabledById" UUID,
    "enabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectLogSettings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProjectLogSettings_projectId_key" ON "ProjectLogSettings"("projectId");

ALTER TABLE "ProjectLogSettings" ADD CONSTRAINT "ProjectLogSettings_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ProjectLogDay" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "date" VARCHAR(10) NOT NULL,
    "documentId" UUID NOT NULL,
    "documentPath" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectLogDay_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProjectLogDay_projectId_date_key" ON "ProjectLogDay"("projectId", "date");
CREATE INDEX "ProjectLogDay_documentId_idx" ON "ProjectLogDay"("documentId");

ALTER TABLE "ProjectLogDay" ADD CONSTRAINT "ProjectLogDay_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
