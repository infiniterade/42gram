-- Header photos (a wide photo at the top of the account page, 2026-11-22). Run once
-- on a profiles database made before this column existed:
--   npx wrangler d1 execute <database> --remote --file=migrations/0005_header_cid.sql -c <wrangler file>
ALTER TABLE profiles ADD COLUMN header_cid TEXT;
