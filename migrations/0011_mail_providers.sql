-- The panel offers Resend (and Cloudflare is a valid account
-- provider), but 0006 only allowed brevo, smtp2go and smtp, so saving a Resend
-- account failed as `mail_tables_missing`. SQLite cannot change a CHECK in
-- place: rebuild the table with the providers of MAIL_PROVIDERS (mail/accounts).
CREATE TABLE mail_accounts_new (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('brevo', 'smtp2go', 'smtp', 'resend', 'cloudflare')),
  label TEXT NOT NULL DEFAULT '',
  sender TEXT NOT NULL,
  sender_name TEXT NOT NULL DEFAULT '',
  settings TEXT NOT NULL DEFAULT '{}',
  secret_enc TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  tested_at INTEGER,
  test_error TEXT,
  display_name TEXT NOT NULL DEFAULT ''
);

INSERT INTO mail_accounts_new (id, provider, label, sender, sender_name, settings, secret_enc, fingerprint, created_at, updated_at, tested_at, test_error, display_name)
  SELECT id, provider, label, sender, sender_name, settings, secret_enc, fingerprint, created_at, updated_at, tested_at, test_error, display_name FROM mail_accounts;

DROP TABLE mail_accounts;
ALTER TABLE mail_accounts_new RENAME TO mail_accounts;
