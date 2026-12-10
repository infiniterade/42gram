-- Block lists for the 42GRAM screen (signed by each account's owner, no gas).
-- The same table as in schema.sql; running schema.sql again adds it too.
CREATE TABLE IF NOT EXISTS blocks (
  account_ref TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  blocked TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  stored_at INTEGER NOT NULL,
  signature TEXT NOT NULL
);
