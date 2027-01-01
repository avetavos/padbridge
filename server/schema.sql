-- The lines the central server of Thai subtitles has translated (server/subtitles.mjs).
-- `n` grows with every line, also when a line is translated again: an app asks for the lines after the last n it has.
-- `code` is a short code of the English line, `rules` the name of the model and rules the Thai was made with.
CREATE TABLE IF NOT EXISTS lines (n INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, thai TEXT NOT NULL, rules TEXT NOT NULL);
