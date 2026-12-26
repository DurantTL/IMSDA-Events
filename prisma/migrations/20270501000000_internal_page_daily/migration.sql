-- Signed-in page use: daily counts per route pattern and broad role group. No person or record identifiers.
CREATE TABLE "InternalPageDaily" (
    "day" DATE NOT NULL,
    "area" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "roleGroup" TEXT NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "slowLoads" INTEGER NOT NULL DEFAULT 0,
    "errors" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "InternalPageDaily_pkey" PRIMARY KEY ("day", "area", "route", "roleGroup")
);
