-- While a release checks a photo (the Indexer is asked over the network), the
-- photo is marked so a profile cannot take it as its icon at the same time
-- (audit, round 2, new 6). A mark older than RELEASE_HOLD_SECONDS is ignored.
ALTER TABLE media ADD COLUMN releasing_at INTEGER;
