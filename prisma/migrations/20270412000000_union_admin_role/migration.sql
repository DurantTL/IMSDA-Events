-- The Union Admin role on a union's own copy (#2365). Additive only: a setting that is off by default and a new grant table.
ALTER TABLE "PlatformSettings" ADD COLUMN "unionCopyEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "unionCopySetAt" TIMESTAMP(3),
ADD COLUMN "unionCopySetByUserId" TEXT;

CREATE TABLE "UnionAdministratorGrant" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "grantedByUserId" TEXT,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UnionAdministratorGrant_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UnionAdministratorGrant_userId_key" ON "UnionAdministratorGrant"("userId");

CREATE INDEX "UnionAdministratorGrant_revokedAt_idx" ON "UnionAdministratorGrant"("revokedAt");

ALTER TABLE "UnionAdministratorGrant" ADD CONSTRAINT "UnionAdministratorGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
