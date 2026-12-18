CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  sport_key TEXT NOT NULL,
  sport_title TEXT,
  commence_time TEXT,
  home_team TEXT,
  away_team TEXT,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS odds_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL,
  bookmaker TEXT NOT NULL,
  market TEXT NOT NULL,
  outcome TEXT NOT NULL,
  price REAL NOT NULL,
  captured_at TEXT NOT NULL,
  FOREIGN KEY(event_id) REFERENCES events(id)
);
CREATE INDEX IF NOT EXISTS idx_odds_event_time ON odds_snapshots(event_id, captured_at);

CREATE TABLE IF NOT EXISTS paper_bets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT,
  sport TEXT,
  event_label TEXT NOT NULL,
  market TEXT NOT NULL,
  selection TEXT NOT NULL,
  odds REAL NOT NULL,
  model_probability REAL,
  stake_units REAL NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending',
  result_units REAL,
  created_at TEXT NOT NULL,
  settled_at TEXT
);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT NOT NULL UNIQUE,
  event_id TEXT,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT OR IGNORE INTO settings(key, value) VALUES ('last_poll_at', '1970-01-01T00:00:00.000Z');
