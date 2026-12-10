-- Uploaded icons (profile format version 2). Run once on a profiles database
-- made before this column existed; scripts/deploy-trial.mjs does it when needed.
ALTER TABLE profiles ADD COLUMN avatar_cid TEXT;
