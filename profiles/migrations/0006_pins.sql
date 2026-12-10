-- Pinned posts for the 42GRAM screen (signed by each account's owner, no gas; up to 2).
-- The same table as in schema.sql; running schema.sql again adds it too.
CREATE TABLE IF NOT EXISTS pins (
  account_ref TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  pinned TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  stored_at INTEGER NOT NULL,
  signature TEXT NOT NULL
);
