/// <reference types="vite-plus/client" />
/**
 * Files written by hand to look like what common programs export, with the
 * habits that trip parsers up. They are not real exports, and hold no one's
 * data.
 */

import * as Record from "effect/Record";

const read = (
  files: Record.ReadonlyRecord<string, string>,
): Record.ReadonlyRecord<string, string> =>
  Record.mapKeys(files, (path) => path.replace("./producers/", ""));

export const calendars = read(
  import.meta.glob<string>("./producers/*.ics", { query: "?raw", import: "default", eager: true }),
);

export const contacts = read(
  import.meta.glob<string>("./producers/*.vcf", { query: "?raw", import: "default", eager: true }),
);
