-- Separate beta-auth tables. Do not apply to a live database before review.
CREATE TABLE iidam_beta_challenges (
  nonce TEXT PRIMARY KEY NOT NULL,
  account TEXT NOT NULL,
  token_id TEXT NOT NULL,
  message TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE iidam_beta_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  account TEXT NOT NULL,
  token_id TEXT NOT NULL,
  block_number TEXT NOT NULL,
  block_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1))
);
CREATE INDEX iidam_beta_challenge_expiry ON iidam_beta_challenges(expires_at);
CREATE INDEX iidam_beta_session_expiry ON iidam_beta_sessions(expires_at);

