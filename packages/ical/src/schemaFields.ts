/**
 * The fields the `Event` and `Todo` Schema classes share: those of
 * {@link Types.ActionProperties}, but the alarms. Internal: not re-exported
 * from the package index.
 *
 * @module
 */

import * as Schema from "effect/Schema";

const text = /*#__PURE__*/ Schema.optional(Schema.String);
const texts = /*#__PURE__*/ Schema.optional(/*#__PURE__*/ Schema.Array(Schema.String));
const number = /*#__PURE__*/ Schema.optional(Schema.Finite);

/** The fields of RFC 7986 that a calendar has too. */
export const describedFields = {
  uid: text,
  url: text,
  lastmod: text,
  categories: texts,
  color: text,
  image: texts,
};

export const actionFields = {
  ...describedFields,
  dtstamp: text,
  dtstart: text,
  duration: text,
  summary: text,
  description: text,
  location: text,
  organizer: text,
  attendee: texts,
  class: /*#__PURE__*/ Schema.optional(
    /*#__PURE__*/ Schema.Literals(["PUBLIC", "PRIVATE", "CONFIDENTIAL"]),
  ),
  rrule: text,
  rdate: texts,
  exdate: texts,
  geo: /*#__PURE__*/ Schema.optional(
    /*#__PURE__*/ Schema.Struct({ lat: Schema.Finite, lon: Schema.Finite }),
  ),
  priority: number,
  sequence: number,
  created: text,
  recurid: text,
  related: texts,
  attach: texts,
  comment: texts,
  contact: texts,
  rstatus: texts,
  resources: texts,
  conference: texts,
};
