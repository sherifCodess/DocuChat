-- Preserve SQLite's bytewise title sort order, including spaces and punctuation.
ALTER TABLE "Document" ALTER COLUMN title TYPE TEXT COLLATE "C";
