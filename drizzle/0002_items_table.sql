DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  domain TEXT,
  folder_path TEXT,
  author TEXT,
  profile TEXT,
  count INTEGER,
  in_bookshelf INTEGER NOT NULL DEFAULT 0,
  dimension TEXT NOT NULL,
  dimension_basis TEXT NOT NULL,
  axes_json TEXT NOT NULL DEFAULT '[]',
  axis_hits_json TEXT NOT NULL DEFAULT '{}',
  overridden INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX items_source_idx ON items (source);
--> statement-breakpoint
CREATE INDEX items_dimension_idx ON items (dimension);
--> statement-breakpoint
CREATE INDEX items_domain_idx ON items (domain);
--> statement-breakpoint
CREATE INDEX items_author_idx ON items (author);
