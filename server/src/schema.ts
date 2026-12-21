import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const items = sqliteTable("items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // bookshelf | bookmark | pixiv (pixiv rows are tag aggregates, count = tag frequency)
  source: text("source", { enum: ["bookshelf", "bookmark", "pixiv"] }).notNull(),
  title: text("title").notNull(),
  url: text("url"),
  domain: text("domain"),
  folderPath: text("folder_path"),
  author: text("author"),
  profile: text("profile"), // Chrome profile for bookmarks: 4419 | 9144
  count: integer("count"), // pixiv tag frequency
  inBookshelf: integer("in_bookshelf").notNull().default(0),
  dimension: text("dimension", { enum: ["2d", "3d", "other"] }).notNull(),
  dimensionBasis: text("dimension_basis").notNull(),
  axesJson: text("axes_json").notNull().default("[]"),
  axisHitsJson: text("axis_hits_json").notNull().default("{}"),
  overridden: integer("overridden").notNull().default(0),
});

// Cover thumbnails for bookmark items, fetched from page metadata
// (og:image etc.) only and stored as owned blobs. status: ok | failed.
export const thumbnails = sqliteTable("thumbnails", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  itemId: integer("item_id").notNull().unique(),
  status: text("status", { enum: ["ok", "failed"] }).notNull(),
  blobKey: text("blob_key"),
  reason: text("reason"),
  checkedAt: integer("checked_at").notNull(),
});

// Page metadata for bookmark items (author/circle/series/tags/language/
// page count), fetched from metadata endpoints / page meta tags only —
// never page-body images. status: ok | failed.
export const itemMetadata = sqliteTable("item_metadata", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  itemId: integer("item_id").notNull().unique(),
  status: text("status", { enum: ["ok", "failed"] }).notNull(),
  author: text("author"),
  circle: text("circle"),
  series: text("series"),
  language: text("language"),
  pageCount: integer("page_count"),
  tagsJson: text("tags_json").notNull().default("[]"),
  sourceNote: text("source_note"),
  reason: text("reason"),
  checkedAt: integer("checked_at").notNull(),
});

// Persisted UI settings (key/value), e.g. thumb_blur = "1" | "0".
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
