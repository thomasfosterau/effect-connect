/**
 * The person of an `ATTENDEE` or an `ORGANIZER`, with their name, role and
 * answer as fields. {@link fromProperty} reads one from a property of the
 * model, and {@link toProperty} makes that property again.
 *
 * @module
 * @since 0.18.0
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as String from "effect/String";
import type * as ContentLine from "./ContentLine.ts";
import type * as Model from "./Model.ts";

/**
 * Someone who attends, or organizes, and what the parameters of their property
 * say. A field is missing when its parameter is: RFC 5545 §3.2 says what that
 * means, such as `REQ-PARTICIPANT` for the `role`.
 *
 * @since 0.18.0
 */
export interface Attendee {
  /** Their address, a URI: `mailto:ann@example.com` */
  readonly address: string;
  /** The name to show (`CN`) */
  readonly cn?: string;
  /** What kind of participant it is (`CUTYPE`) */
  readonly cutype?: Model.Known<"INDIVIDUAL" | "GROUP" | "RESOURCE" | "ROOM" | "UNKNOWN">;
  /** The groups they are invited with, as addresses (`MEMBER`) */
  readonly member?: ReadonlyArray<string>;
  /** Whether they have to come (`ROLE`) */
  readonly role?: Model.Known<"CHAIR" | "REQ-PARTICIPANT" | "OPT-PARTICIPANT" | "NON-PARTICIPANT">;
  /** Their answer (`PARTSTAT`) */
  readonly partstat?: Model.Known<
    | "NEEDS-ACTION"
    | "ACCEPTED"
    | "DECLINED"
    | "TENTATIVE"
    | "DELEGATED"
    | "COMPLETED"
    | "IN-PROCESS"
  >;
  /** Whether an answer is asked for (`RSVP`) */
  readonly rsvp?: boolean;
  /** Who they sent instead of themselves, as addresses (`DELEGATED-TO`) */
  readonly delegatedTo?: ReadonlyArray<string>;
  /** Who they come instead of, as addresses (`DELEGATED-FROM`) */
  readonly delegatedFrom?: ReadonlyArray<string>;
  /** Who acts for them, as an address (`SENT-BY`) */
  readonly sentBy?: string;
  /** Where to read about them, a URI (`DIR`) */
  readonly dir?: string;
  /** The language of the name (`LANGUAGE`) */
  readonly language?: string;
  /** The parameters that no field holds, such as those of RFC 6638 */
  readonly parameters?: ReadonlyArray<ContentLine.Parameter>;
}

type Values = ReadonlyArray<string>;

const only = (values: Values): Option.Option<string> =>
  Option.filter(Array.head(values), () => values.length === 1);

/** A keyword, whose case does not matter (RFC 5545 §2). */
const keyword = (values: Values): Option.Option<string> =>
  Option.map(only(values), String.toUpperCase);

const flag = (values: Values): Option.Option<boolean> =>
  Option.map(
    Option.filter(keyword(values), (text) => text === "TRUE" || text === "FALSE"),
    (text) => text === "TRUE",
  );

/** How each parameter that has a field is read. What does not fit stays a parameter. */
const readers = {
  CN: only,
  CUTYPE: keyword,
  MEMBER: Option.some<Values>,
  ROLE: keyword,
  PARTSTAT: keyword,
  RSVP: flag,
  "DELEGATED-TO": Option.some<Values>,
  "DELEGATED-FROM": Option.some<Values>,
  "SENT-BY": only,
  DIR: only,
  LANGUAGE: only,
};

/**
 * Reads an `attendee` or an `organizer` of the model. Every parameter is
 * either in a field or in `parameters`. The keywords (`role`, `partstat`,
 * `cutype`) are in upper case, however they were written.
 *
 * @example
 * ```ts
 * import { Attendee, type Model } from "@thomasfosterau/effect-ical"
 *
 * const whoComes = (event: Model.VEvent) =>
 *   (event.attendee ?? [])
 *     .map(Attendee.fromProperty)
 *     .filter(({ partstat }) => partstat === "ACCEPTED")
 *     .map(({ address, cn }) => cn ?? address)
 * ```
 *
 * @since 0.18.0
 */
export const fromProperty = ({ value, parameters = [] }: Model.Property): Attendee => {
  const first = (name: string) =>
    Array.findFirst(parameters, (parameter) => parameter.name === name);
  const read = <A>(name: string, reader: (values: Values) => Option.Option<A>): Option.Option<A> =>
    Option.flatMap(first(name), ({ values }) => reader(values));
  const others = Array.filter(
    parameters,
    (parameter) =>
      !Option.exists(first(parameter.name), (its) => its === parameter) ||
      Option.isNone(
        Option.flatMap(
          Record.get<string, (values: Values) => Option.Option<unknown>>(readers, parameter.name),
          (reader) => reader(parameter.values),
        ),
      ),
  );
  return {
    address: value,
    ...Record.getSomes({
      cn: read("CN", readers.CN),
      cutype: read("CUTYPE", readers.CUTYPE),
      role: read("ROLE", readers.ROLE),
      partstat: read("PARTSTAT", readers.PARTSTAT),
      sentBy: read("SENT-BY", readers["SENT-BY"]),
      dir: read("DIR", readers.DIR),
      language: read("LANGUAGE", readers.LANGUAGE),
    }),
    ...Record.getSomes({
      member: read("MEMBER", readers.MEMBER),
      delegatedTo: read("DELEGATED-TO", readers["DELEGATED-TO"]),
      delegatedFrom: read("DELEGATED-FROM", readers["DELEGATED-FROM"]),
    }),
    ...Record.getSomes({ rsvp: read("RSVP", readers.RSVP) }),
    ...(Array.isReadonlyArrayNonEmpty(others) && { parameters: others }),
  };
};

const one = (name: string, text?: string): ReadonlyArray<ContentLine.Parameter> =>
  text === undefined ? [] : [{ name, values: [text] }];

const many = (name: string, values: Values = []): ReadonlyArray<ContentLine.Parameter> =>
  Array.isReadonlyArrayEmpty(values) ? [] : [{ name, values }];

/**
 * Makes the property to put in `attendee` or `organizer`.
 *
 * @example
 * ```ts
 * import { Attendee, Builder } from "@thomasfosterau/effect-ical"
 *
 * const event = Builder.createEvent()
 *   .dtstart("20240115T100000Z")
 *   .addAttendee(
 *     Attendee.toProperty({
 *       address: "mailto:ann@example.com",
 *       cn: "Ann",
 *       role: "OPT-PARTICIPANT",
 *       rsvp: true,
 *     }),
 *   )
 * ```
 *
 * @since 0.18.0
 */
export const toProperty = (attendee: Attendee): Model.Property => {
  const parameters = [
    ...one("CN", attendee.cn),
    ...one("CUTYPE", attendee.cutype),
    ...many("MEMBER", attendee.member),
    ...one("ROLE", attendee.role),
    ...one("PARTSTAT", attendee.partstat),
    ...one("RSVP", attendee.rsvp === undefined ? undefined : attendee.rsvp ? "TRUE" : "FALSE"),
    ...many("DELEGATED-TO", attendee.delegatedTo),
    ...many("DELEGATED-FROM", attendee.delegatedFrom),
    ...one("SENT-BY", attendee.sentBy),
    ...one("DIR", attendee.dir),
    ...one("LANGUAGE", attendee.language),
    ...(attendee.parameters ?? []),
  ];
  return {
    value: attendee.address,
    ...(Array.isArrayNonEmpty(parameters) && { parameters }),
  };
};
