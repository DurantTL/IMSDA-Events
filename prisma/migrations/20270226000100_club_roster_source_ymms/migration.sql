-- #842: roster rows moved over from YMMS, kept apart from form 89 imports.
ALTER TYPE "ClubRosterSource" ADD VALUE IF NOT EXISTS 'YMMS';
