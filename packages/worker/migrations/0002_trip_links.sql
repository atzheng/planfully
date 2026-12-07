CREATE TABLE trip_links (
  link_id TEXT PRIMARY KEY,                      -- UUID
  trip_id TEXT NOT NULL REFERENCES trips(id),
  role TEXT NOT NULL CHECK (role IN ('read','write')),
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,               -- hex SHA-256 of the access token
  wrapped_key TEXT NOT NULL,                     -- base64url
  allow_attachments INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT
);
CREATE INDEX trip_links_trip ON trip_links(trip_id);
