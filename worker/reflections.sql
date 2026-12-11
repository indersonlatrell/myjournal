CREATE TABLE IF NOT EXISTS reflections (
  week TEXT PRIMARY KEY NOT NULL,
  entry TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0)
);
