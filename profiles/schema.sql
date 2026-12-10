-- IDGRAM shared profiles (SNS layer). Not part of CAWDBProtocol.
-- Each row is the latest profile signed by the account NFT's owner at the time.
-- A database made before uploaded icons needs migrations/0002_avatar_cid.sql once.
CREATE TABLE IF NOT EXISTS profiles (
  account_ref TEXT PRIMARY KEY,      -- cawdbp:eip155:<chain>:<collection>:<tokenId>
  owner TEXT NOT NULL,               -- lowercase address that signed (owner when stored)
  name TEXT NOT NULL,
  bio TEXT NOT NULL,
  avatar_contract TEXT,              -- lowercase ERC-721 address, or NULL
  avatar_token_id TEXT,              -- decimal string, or NULL
  avatar_image TEXT,                 -- vetted https / gateway / data:image URL of the NFT icon, or NULL
  avatar_cid TEXT,                   -- CID of an uploaded icon (a row in media), or NULL
  header_cid TEXT,                   -- CID of an uploaded header photo (a row in media), or NULL (migrations/0005)
  updated_at INTEGER NOT NULL,       -- signed timestamp (seconds)
  stored_at INTEGER NOT NULL,        -- server time when stored (seconds)
  signature TEXT NOT NULL
);
-- NFT image relay (/v1/nft-image/...): the image URL a saved icon stored.
CREATE INDEX IF NOT EXISTS profiles_avatar_nft ON profiles (avatar_contract, avatar_token_id);

-- Post images (SNS layer). The chain stores only the CID, type and size.
CREATE TABLE IF NOT EXISTS media (
  cid TEXT PRIMARY KEY,              -- CIDv1 sha2-256 (raw or dag-pb) used in posts
  content_hash TEXT NOT NULL UNIQUE, -- raw CIDv1 of the bytes (dedup, bucket key)
  mime TEXT NOT NULL,                -- image/png | image/jpeg | image/webp (from the bytes)
  size INTEGER NOT NULL,
  storage TEXT NOT NULL,             -- 'pinata' (IPFS) or 'bucket' (R2)
  storage_id TEXT NOT NULL,          -- Pinata file ID, or the bucket key
  stored_at INTEGER NOT NULL,
  releasing_at INTEGER               -- set while a release is checking it (migrations/0003), NULL otherwise
);
-- Requests counted for the per-client hourly limits (rows older than a day are removed).
CREATE TABLE IF NOT EXISTS media_requests (
  client TEXT NOT NULL,              -- SHA-256 of the client IP, not the IP itself
  kind TEXT NOT NULL,                -- 'upload', 'release', 'nfts', 'nft-image' or 'write' (profile, pins, blocks)
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS media_requests_client_kind_at ON media_requests (client, kind, at);

-- Block lists (a 42GRAM screen feature, not CAWDBProtocol): the latest list
-- each account's owner signed. Applied only while that signer still owns the account.
CREATE TABLE IF NOT EXISTS blocks (
  account_ref TEXT PRIMARY KEY,      -- the account that blocks
  owner TEXT NOT NULL,               -- lowercase address that signed
  blocked TEXT NOT NULL,             -- JSON array of accountRefs, sorted
  updated_at INTEGER NOT NULL,       -- signed timestamp (seconds)
  stored_at INTEGER NOT NULL,        -- server time when stored (seconds)
  signature TEXT NOT NULL
);

-- Pinned posts (a 42GRAM screen feature, not CAWDBProtocol): up to two post IDs
-- each account's owner signed, shown first on its page. Applied only while that
-- signer still owns the account.
CREATE TABLE IF NOT EXISTS pins (
  account_ref TEXT PRIMARY KEY,      -- the account that pins
  owner TEXT NOT NULL,               -- lowercase address that signed
  pinned TEXT NOT NULL,              -- JSON array of post IDs (first = top), up to 2
  updated_at INTEGER NOT NULL,       -- signed timestamp (seconds)
  stored_at INTEGER NOT NULL,        -- server time when stored (seconds)
  signature TEXT NOT NULL
);
