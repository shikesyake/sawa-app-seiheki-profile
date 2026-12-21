CREATE TABLE item_metadata (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL UNIQUE,
  status TEXT NOT NULL,
  author TEXT,
  circle TEXT,
  series TEXT,
  language TEXT,
  page_count INTEGER,
  tags_json TEXT NOT NULL DEFAULT '[]',
  source_note TEXT,
  reason TEXT,
  checked_at INTEGER NOT NULL
);
