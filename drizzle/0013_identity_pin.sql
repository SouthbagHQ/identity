-- Southbag Identity PINs. The PIN is an extra prompt after regular authentication.
-- Verifiers are keyed by Identity; the raw PIN is not stored here.
CREATE TABLE IF NOT EXISTS identity_pins (
  user_id TEXT PRIMARY KEY,
  verifier TEXT NOT NULL,
  salt TEXT NOT NULL,
  failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS identity_pin_sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS identity_pin_sessions_expiry ON identity_pin_sessions(expires_at);
