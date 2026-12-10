-- Disposable synthetic data only. Keep separate from CAWDBP's real tables.
CREATE TABLE cawdbp_trial_meta_v2 (
  id INTEGER PRIMARY KEY CHECK(id=1),
  mode TEXT NOT NULL CHECK(mode='SIMULATED'),
  status TEXT NOT NULL CHECK(status='TRIAL_READY'),
  fingerprint TEXT NOT NULL,
  chain_id TEXT NOT NULL CHECK(chain_id='31337'),
  block_number INTEGER NOT NULL,
  block_hash TEXT NOT NULL
);
CREATE TABLE cawdbp_trial_posts_v2 (
  account_ref TEXT NOT NULL,
  post_id TEXT NOT NULL,
  deleted INTEGER NOT NULL CHECK(deleted IN (0,1)),
  data TEXT NOT NULL,
  PRIMARY KEY(account_ref, post_id)
);

