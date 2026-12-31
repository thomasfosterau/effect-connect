/**
 * One card of each vCard version, with what tends to break a reader: folds,
 * inline data, soft line breaks and a nested card.
 *
 * @module
 */

import type * as Array from "effect/Array";

export const cards: Array.NonEmptyReadonlyArray<string> = [
  'BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Ada\\, L\r\nN:Lovelace;Ada;A,B;;\r\nADR;TYPE="home,work":;;1 St;Town;VIC;3000;AU\r\nitem1.TEL;VALUE=uri;PREF=1:tel:+61\r\nGENDER:F;x\r\nCATEGORIES:a,b\r\nNOTE:one\\ntwo\\;\r\nEND:VCARD\r\n',
  "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ada\r\nN:Lovelace;Ada;;;\r\nSORT-STRING:L\r\nADR;TYPE=home,pref:;;1 St;;;;\r\nLABEL;TYPE=home,pref:1 St\\nTown\r\nPHOTO;ENCODING=b;TYPE=JPEG:/9j/\r\n 4AAQ\r\nBDAY:1815-12-10\r\nGEO:1.5;2.5\r\nTZ:-05:00\r\nUID:1\r\nEND:VCARD\r\n",
  "BEGIN:VCARD\r\nVERSION:2.1\r\nN;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:L=C3=B6v=\r\nelace;Ada\r\nTEL;HOME;PREF:1\r\nAGENT:\r\nBEGIN:VCARD\r\nN:B\r\nEND:VCARD\r\nEND:VCARD\r\n",
];
