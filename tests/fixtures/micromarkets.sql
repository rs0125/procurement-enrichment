ALTER TABLE "Warehouse" ADD COLUMN micromarket text[] NOT NULL DEFAULT '{}';
DROP TABLE IF EXISTS micro_market;
CREATE TABLE micro_market (id text PRIMARY KEY,name text NOT NULL,geometry jsonb NOT NULL);
INSERT INTO micro_market VALUES ('north','North / Alternate',
  '{"type":"Polygon","coordinates":[[[77,12],[79,12],[79,14],[77,14],[77,12]]]}');
