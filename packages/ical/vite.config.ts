import { packageConfig } from "../../vite.package.ts";

export default packageConfig(
  [
    "CalDav",
    "Calendar",
    "CalendarFeed",
    "CardDav",
    "Conformance",
    "ContentLine",
    "DavAuth",
    "DavDiscovery",
    "DavLock",
    "DavServer",
    "DavStorage",
    "DavSync",
    "DavXml",
    "Event",
    "FreeBusy",
    "Itip",
    "JCal",
    "JCard",
    "Recurrence",
    "TimeZone",
    "Todo",
    "VCard",
    "Value",
    "WebDav",
  ],
  {
    // Starts the servers it needs; not part of `ci`.
    "test:integration": { command: "bash tests/integration/run.sh", cache: false },
  },
);
