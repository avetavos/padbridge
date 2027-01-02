-- The lines the central server of Thai subtitles has translated (server/subtitles.mjs).
-- `n` grows with every line, also when a line is translated again: an app asks for the lines after the last n it has.
-- `code` is a short code of the English line, `rules` the name of the model and rules the Thai was made with.
-- `english` is the line as the app read it and `at` when it was first translated (ms): the second look reads the
-- lines of a scene in the order they were said. `better` is 1 once the second look has seen a line.
-- A database made before these three were added gets them with the ALTER TABLE rows in docs/design.md.
CREATE TABLE IF NOT EXISTS lines (n INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, thai TEXT NOT NULL, rules TEXT NOT NULL,
  english TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL DEFAULT 0, better INTEGER NOT NULL DEFAULT 0);
-- The second look asks once a minute for the lines that wait: it must not read the whole table for that.
CREATE INDEX IF NOT EXISTS waiting ON lines (better, at);
-- What players write on the page แจ้งปัญหา of the app: `at` in ms, `kind` problem or idea, `system` the kind of computer.
CREATE TABLE IF NOT EXISTS feedback (n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
  version TEXT NOT NULL, system TEXT NOT NULL);
