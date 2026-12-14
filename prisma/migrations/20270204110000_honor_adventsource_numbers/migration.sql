-- One-time correction of eight honor patch numbers, checked against AdventSource's own listing.
-- A row changes only while it still holds the old (or blank) number, so a number a staff member set is never overwritten.
UPDATE "Honor" SET "catalogNumber" = '005813' WHERE "code" = 'KANZASHI' AND "catalogNumber" = '005183';
UPDATE "Honor" SET "catalogNumber" = '006474' WHERE "code" = 'TIE-DYE' AND "catalogNumber" = '006472';
UPDATE "Honor" SET "catalogNumber" = '004997' WHERE "code" = 'ABSEILING' AND "catalogNumber" = '005997';
UPDATE "Honor" SET "catalogNumber" = '006170' WHERE "code" = 'FOOD-CANNING' AND "catalogNumber" = '006171';
UPDATE "Honor" SET "catalogNumber" = '005737' WHERE "code" = 'HOUSEHOLD-BUDGETING' AND "catalogNumber" = '005735';
UPDATE "Honor" SET "catalogNumber" = '005485' WHERE "code" = 'EUCALYPTS' AND ("catalogNumber" IS NULL OR "catalogNumber" = '');
UPDATE "Honor" SET "catalogNumber" = '005835' WHERE "code" = 'KAYAKING' AND ("catalogNumber" IS NULL OR "catalogNumber" = '');
UPDATE "Honor" SET "catalogNumber" = '005785' WHERE "code" = 'ISLAND-FISHING' AND ("catalogNumber" IS NULL OR "catalogNumber" = '');
