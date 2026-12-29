-- A single current version per garden. Split large floor plans below D1's row limit.
CREATE TABLE IF NOT EXISTS terraces (
  garden TEXT NOT NULL,
  part INTEGER NOT NULL,
  revision TEXT NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY (garden, part)
);
