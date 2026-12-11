CREATE TABLE IF NOT EXISTS weekly_reviews (
  week TEXT PRIMARY KEY NOT NULL,
  fields TEXT NOT NULL,
  rating INTEGER CHECK (rating BETWEEN 1 AND 10),
  revision INTEGER NOT NULL CHECK (revision > 0)
);
