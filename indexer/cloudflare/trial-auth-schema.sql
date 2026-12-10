-- Disposable simulated chain sessions only; not for the user's real D1.
CREATE TABLE cawdbp_trial_auth_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  mode TEXT NOT NULL CHECK(mode='LOCAL_ONLY'),
  chain_id TEXT NOT NULL CHECK(chain_id='31337'),
  nft_contract TEXT NOT NULL,
  account TEXT NOT NULL,
  token_id TEXT NOT NULL,
  block_number TEXT NOT NULL,
  block_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1))
);

