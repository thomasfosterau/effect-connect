-- The tables that the PDO backends of SabreDAV use.
CREATE TABLE IF NOT EXISTS principals (id INTEGER PRIMARY KEY, uri TEXT UNIQUE, email TEXT, displayname TEXT);
CREATE TABLE IF NOT EXISTS groupmembers (id INTEGER PRIMARY KEY, principal_id INTEGER, member_id INTEGER);
CREATE TABLE IF NOT EXISTS calendars (id INTEGER PRIMARY KEY, synctoken INTEGER DEFAULT 1, components TEXT);
CREATE TABLE IF NOT EXISTS calendarinstances (id INTEGER PRIMARY KEY, calendarid INTEGER, principaluri TEXT, access INTEGER DEFAULT 1, displayname TEXT, uri TEXT, description TEXT, calendarorder INTEGER, calendarcolor TEXT, timezone TEXT, transparent INTEGER DEFAULT 0, share_href TEXT, share_displayname TEXT, share_invitestatus INTEGER DEFAULT 2, UNIQUE (principaluri, uri));
CREATE TABLE IF NOT EXISTS calendarobjects (id INTEGER PRIMARY KEY, calendardata BLOB, uri TEXT, calendarid INTEGER, lastmodified INTEGER, etag TEXT, size INTEGER, componenttype TEXT, firstoccurence INTEGER, lastoccurence INTEGER, uid TEXT, UNIQUE (calendarid, uri));
CREATE TABLE IF NOT EXISTS calendarchanges (id INTEGER PRIMARY KEY, uri TEXT, synctoken INTEGER, calendarid INTEGER, operation INTEGER);
CREATE TABLE IF NOT EXISTS calendarsubscriptions (id INTEGER PRIMARY KEY, uri TEXT, principaluri TEXT, source TEXT, displayname TEXT, refreshrate TEXT, calendarorder INTEGER, calendarcolor TEXT, striptodos INTEGER, stripalarms INTEGER, stripattachments INTEGER, lastmodified INTEGER);
CREATE TABLE IF NOT EXISTS schedulingobjects (id INTEGER PRIMARY KEY, principaluri TEXT, calendardata BLOB, uri TEXT, lastmodified INTEGER, etag TEXT, size INTEGER);
CREATE TABLE IF NOT EXISTS addressbooks (id INTEGER PRIMARY KEY, principaluri TEXT, displayname TEXT, uri TEXT, description TEXT, synctoken INTEGER DEFAULT 1, UNIQUE (principaluri, uri));
CREATE TABLE IF NOT EXISTS cards (id INTEGER PRIMARY KEY, addressbookid INTEGER, carddata BLOB, uri TEXT, lastmodified INTEGER, etag TEXT, size INTEGER);
CREATE TABLE IF NOT EXISTS addressbookchanges (id INTEGER PRIMARY KEY, uri TEXT, synctoken INTEGER, addressbookid INTEGER, operation INTEGER);
INSERT OR IGNORE INTO principals (uri, email, displayname) VALUES
  ('principals/me', 'me@example.com', 'Me'),
  ('principals/you', 'you@example.com', 'You'),
  ('principals/me/calendar-proxy-read', NULL, NULL),
  ('principals/me/calendar-proxy-write', NULL, NULL),
  ('principals/you/calendar-proxy-read', NULL, NULL),
  ('principals/you/calendar-proxy-write', NULL, NULL);
