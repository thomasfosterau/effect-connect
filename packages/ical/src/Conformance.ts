/**
 * Opt-in conformance checks for calendars (RFC 5545, and RFC 4791 for a
 * CalDAV resource) and contact cards (RFC 6350).
 *
 * The parsers accept what real files contain, so a value they return may
 * break the specifications. `validate` and `validateCard` list where, and
 * change nothing; `orFail` turns a list that holds an error into a failure.
 *
 * @module
 * @since 0.16.0
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as ContentLine from "./ContentLine.ts";
import { extraLines, parametersOf, type Typed, typedProperties } from "./internal/fields.ts";
import type * as Model from "./Model.ts";
import * as Value from "./Value.ts";
import type * as VCard from "./VCard.ts";

/**
 * One place where a value breaks a specification.
 *
 * An `error` breaks a "MUST"; a `warning` breaks a "SHOULD", or is a breach
 * that readers commonly accept. `path` leads to the component from the value
 * that was checked (`["events", 0, "alarms", 1]`, or `[]` for the value
 * itself), `property` is the upper-cased property or component name the issue
 * is about, and `section` is where the rule is written.
 *
 * @since 0.16.0
 */
export const Issue = Schema.Struct({
  severity: Schema.Literals(["error", "warning"]),
  path: Schema.Array(Schema.Union([Schema.String, Schema.Int])),
  property: Schema.String,
  section: Schema.String,
  message: Schema.String,
});

/**
 * The type of an {@link Issue}.
 *
 * @since 0.16.0
 */
export type Issue = typeof Issue.Type;

/**
 * The failure of {@link orFail}: `issues` holds every issue found, warnings
 * included.
 *
 * @since 0.16.0
 */
export class ConformanceError extends Schema.TaggedError<
  ConformanceError,
  { readonly brand: unique symbol }
>()("ConformanceError", {
  message: Schema.String,
  issues: Schema.Array(Issue),
}) {}

type Path = Issue["path"];

type Issues = ReadonlyArray<Issue>;

/** One component to check, and where it is. */
interface Subject extends Typed {
  readonly component: Model.Preserved;
  readonly path: Path;
}

const issueAt =
  (path: Path, section: string) =>
  (severity: Issue["severity"], property: string, message: string): Issue => ({
    severity,
    path,
    property,
    section,
    message,
  });

const when = (condition: boolean, issue: () => Issue): Issues => (condition ? [issue()] : []);

// ---------------------------------------------------------------------------
// Which properties a component may hold, and how often
// ---------------------------------------------------------------------------

/** What an RFC's property table for one component says. */
interface PropertyTable {
  readonly section: string;
  /** Must occur, once. */
  readonly required: ReadonlyArray<string>;
  /** May occur, but not twice. */
  readonly once: ReadonlyArray<string>;
  /** Should not occur twice. */
  readonly ideallyOnce?: ReadonlyArray<string>;
  /** Must not occur together. */
  readonly exclusive?: readonly [string, string];
}

const observance: PropertyTable = {
  section: "RFC 5545 §3.6.5",
  required: ["DTSTART", "TZOFFSETFROM", "TZOFFSETTO"],
  once: [],
  ideallyOnce: ["RRULE"],
};

const propertyTables: Record.ReadonlyRecord<string, PropertyTable> = {
  VCALENDAR: {
    section: "RFC 5545 §3.6",
    required: ["PRODID", "VERSION"],
    once: ["CALSCALE", "METHOD"],
  },
  VEVENT: {
    section: "RFC 5545 §3.6.1",
    required: ["UID", "DTSTAMP"],
    once: [
      "DTSTART",
      "DTEND",
      "DURATION",
      "CLASS",
      "CREATED",
      "DESCRIPTION",
      "GEO",
      "LAST-MODIFIED",
      "LOCATION",
      "ORGANIZER",
      "PRIORITY",
      "SEQUENCE",
      "STATUS",
      "SUMMARY",
      "TRANSP",
      "URL",
      "RECURRENCE-ID",
    ],
    ideallyOnce: ["RRULE"],
    exclusive: ["DTEND", "DURATION"],
  },
  VTODO: {
    section: "RFC 5545 §3.6.2",
    required: ["UID", "DTSTAMP"],
    once: [
      "DTSTART",
      "DUE",
      "DURATION",
      "CLASS",
      "COMPLETED",
      "CREATED",
      "DESCRIPTION",
      "GEO",
      "LAST-MODIFIED",
      "LOCATION",
      "ORGANIZER",
      "PERCENT-COMPLETE",
      "PRIORITY",
      "RECURRENCE-ID",
      "SEQUENCE",
      "STATUS",
      "SUMMARY",
      "URL",
    ],
    ideallyOnce: ["RRULE"],
    exclusive: ["DUE", "DURATION"],
  },
  VJOURNAL: {
    section: "RFC 5545 §3.6.3",
    required: ["UID", "DTSTAMP"],
    once: [
      "CLASS",
      "CREATED",
      "DTSTART",
      "LAST-MODIFIED",
      "ORGANIZER",
      "RECURRENCE-ID",
      "SEQUENCE",
      "STATUS",
      "SUMMARY",
      "URL",
    ],
    ideallyOnce: ["RRULE"],
  },
  VFREEBUSY: {
    section: "RFC 5545 §3.6.4",
    required: ["UID", "DTSTAMP"],
    once: ["CONTACT", "DTSTART", "DTEND", "ORGANIZER", "URL"],
  },
  VTIMEZONE: {
    section: "RFC 5545 §3.6.5",
    required: ["TZID"],
    once: ["LAST-MODIFIED", "TZURL"],
  },
  STANDARD: observance,
  DAYLIGHT: observance,
  VALARM: {
    section: "RFC 5545 §3.6.6",
    required: ["ACTION", "TRIGGER"],
    once: ["DURATION", "REPEAT"],
  },
};

/** How many times a component holds a property. */
const occurrences = (subject: Subject, name: string): number =>
  typedProperties(subject, name).length + extraLines(subject.component, name).length;

const hasMethod = (calendar: Model.VCalendar): boolean =>
  occurrences({ type: "VCALENDAR", path: [], component: calendar }, "METHOD") > 0;

const checkTable = (subject: Subject, table: PropertyTable): Issues => {
  const issue = issueAt(subject.path, table.section);
  const count = (name: string) => occurrences(subject, name);
  return [
    ...Array.flatMap(table.required, (name) =>
      when(count(name) === 0, () => issue("error", name, `${subject.type} requires ${name}`)),
    ),
    ...Array.flatMap([...table.required, ...table.once], (name) =>
      when(count(name) > 1, () =>
        issue("error", name, `${name} must not occur more than once in ${subject.type}`),
      ),
    ),
    ...Array.flatMap(table.ideallyOnce ?? [], (name) =>
      when(count(name) > 1, () =>
        issue("warning", name, `${name} should not occur more than once in ${subject.type}`),
      ),
    ),
    ...Option.match(Option.fromUndefinedOr(table.exclusive), {
      onNone: () => [],
      onSome: ([name, other]) =>
        when(count(name) > 0 && count(other) > 0, () =>
          issue("error", name, `${name} and ${other} must not occur together`),
        ),
    }),
  ];
};

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const decodeDate = /*#__PURE__*/ Schema.decodeOption(Value.CalendarDateFromString);
const decodeDateTime = /*#__PURE__*/ Schema.decodeOption(Value.DateTimeFromString);

/** The value type of a `DATE` or `DATE-TIME`, or `None` when the text is neither. */
const dateKind = (value: string): Option.Option<string> =>
  Option.orElse(Option.as(decodeDate(value), "DATE"), () =>
    Option.as(decodeDateTime(value), "DATE-TIME"),
  );

/** The value of a date property, its value type and its `TZID`. */
interface DateValue {
  readonly value: string;
  readonly kind: string;
  readonly zone: string;
}

const zoneOf = (parameters: ReadonlyArray<ContentLine.Parameter>): string =>
  Option.getOrElse(
    Option.flatMap(
      Array.findFirst(parameters, ({ name }) => name === "TZID"),
      ({ values }) => Array.head(values),
    ),
    () => "",
  );

const dateOf = (subject: Subject, name: string): Option.Option<Result.Result<DateValue, string>> =>
  Option.flatMap(Array.head(typedProperties(subject, name)), ({ value, parameters = [] }) =>
    Predicate.isString(value)
      ? Option.some(
          Option.match(dateKind(value), {
            onNone: () => Result.fail(value),
            onSome: (kind) => Result.succeed({ value, kind, zone: zoneOf(parameters) }),
          }),
        )
      : Option.none(),
  );

type ReadDate = ReturnType<typeof dateOf>;

const valid = (date: ReadDate): Option.Option<DateValue> => Option.flatMap(date, Result.getSuccess);

const malformedDate = (path: Path, name: string, date: ReadDate): Issues =>
  Array.fromOption(
    Option.map(Option.flatMap(date, Result.getFailure), (value) =>
      issueAt(path, "RFC 5545 §3.3.5")(
        "error",
        name,
        `${name} is not a DATE or a DATE-TIME: "${value}"`,
      ),
    ),
  );

/** `DTSTART` and the property that ends the component, if it has one. */
const checkDates = (subject: Subject, end: "DTEND" | "DUE", section: string): Issues => {
  const start = dateOf(subject, "DTSTART");
  const finish = dateOf(subject, end);
  const issue = issueAt(subject.path, section);
  return [
    ...malformedDate(subject.path, "DTSTART", start),
    ...malformedDate(subject.path, end, finish),
    ...Option.match(Option.all([valid(start), valid(finish)]), {
      onNone: () => [],
      onSome: ([from, to]) =>
        from.kind !== to.kind
          ? [issue("error", end, `${end} is a ${to.kind} but DTSTART is a ${from.kind}`)]
          : isComparable(from, to) && to.value <= from.value
            ? [
                to.value === from.value
                  ? issue("warning", end, `${end} is the same as DTSTART; it must be later`)
                  : issue("error", end, `${end} is before DTSTART`),
              ]
            : [],
    }),
  ];
};

/** Whether two values of one type are in the same zone, so that their text sorts in time order. */
const isComparable = (left: DateValue, right: DateValue): boolean =>
  left.zone === right.zone &&
  String.endsWith("Z")(left.value) === String.endsWith("Z")(right.value);

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

/** The alarm properties an `ACTION` requires, and those it allows once. */
const alarmActions: Record.ReadonlyRecord<
  string,
  { readonly required: ReadonlyArray<string>; readonly once: ReadonlyArray<string> }
> = {
  AUDIO: { required: [], once: ["ATTACH"] },
  DISPLAY: { required: ["DESCRIPTION"], once: ["DESCRIPTION"] },
  EMAIL: {
    required: ["DESCRIPTION", "SUMMARY", "ATTENDEE"],
    once: ["DESCRIPTION", "SUMMARY"],
  },
};

const checkAlarm = (subject: Subject, action: string): Issues => {
  const issue = issueAt(subject.path, "RFC 5545 §3.6.6");
  const has = (name: string) => occurrences(subject, name) > 0;
  const { required, once } = Option.getOrElse(Record.get(alarmActions, action), () => ({
    required: [],
    once: [],
  }));
  return [
    ...Array.flatMap(required, (name) =>
      when(!has(name), () => issue("error", name, `An ${action} alarm requires ${name}`)),
    ),
    ...Array.flatMap(once, (name) =>
      when(occurrences(subject, name) > 1, () =>
        issue("error", name, `${name} must not occur more than once in an ${action} alarm`),
      ),
    ),
    ...when(has("DURATION") !== has("REPEAT"), () =>
      issue(
        "error",
        has("DURATION") ? "REPEAT" : "DURATION",
        "DURATION and REPEAT must occur together",
      ),
    ),
  ];
};

/** The components of one list field, each with the path to it. */
const subjects = <A extends Model.Preserved>(
  type: string,
  parent: Path,
  field: string,
  components: ReadonlyArray<A> = [],
): ReadonlyArray<Subject & { readonly component: A }> =>
  Array.map(components, (component, index) => ({
    type,
    path: [...parent, field, index],
    component,
  }));

const check = (subject: Subject): Issues =>
  Option.match(Record.get(propertyTables, subject.type), {
    onNone: () => [],
    onSome: (table) => checkTable(subject, table),
  });

const checkAlarms = (parent: Path, alarms?: ReadonlyArray<Model.VAlarm>): Issues =>
  Array.flatMap(subjects("VALARM", parent, "alarms", alarms), (subject) => [
    ...check(subject),
    ...checkAlarm(subject, String.toUpperCase(subject.component.action?.value ?? "")),
  ]);

const checkTimezone = (subject: Subject & { readonly component: Model.VTimezone }): Issues => {
  const { standard = [], daylight = [] } = subject.component;
  return [
    ...check(subject),
    ...when(standard.length + daylight.length === 0, () =>
      issueAt(subject.path, "RFC 5545 §3.6.5")(
        "error",
        "VTIMEZONE",
        "VTIMEZONE requires a STANDARD or a DAYLIGHT component",
      ),
    ),
    ...Array.flatMap(
      [
        ...subjects("STANDARD", subject.path, "standard", standard),
        ...subjects("DAYLIGHT", subject.path, "daylight", daylight),
      ],
      check,
    ),
  ];
};

/** The components a calendar holds that describe something, by the field that holds them. */
const entries = (calendar: Model.VCalendar): ReadonlyArray<Subject> => [
  ...subjects("VEVENT", [], "events", calendar.events),
  ...subjects("VTODO", [], "todos", calendar.todos),
  ...subjects("VJOURNAL", [], "journals", calendar.journals),
  ...subjects("VFREEBUSY", [], "freebusys", calendar.freebusys),
];

// ---------------------------------------------------------------------------
// CalDAV
// ---------------------------------------------------------------------------

const caldav = "RFC 4791 §4.1";

/** Every parameter in a component, its sub-components of an unknown type included. */
const parametersIn = (subject: Subject): ReadonlyArray<ContentLine.Parameter> => [
  ...parametersOf(subject),
  ...Array.flatMap(subject.component.components ?? [], unknownParameters),
];

const unknownParameters = ({
  properties,
  components = [],
}: Model.UnknownComponent): ReadonlyArray<ContentLine.Parameter> => [
  ...Array.flatMap(properties, ({ parameters }) => parameters),
  ...Array.flatMap(components, unknownParameters),
];

const checkTimezonesDefined = (calendar: Model.VCalendar): Issues => {
  const defined = Array.map(calendar.timezones ?? [], ({ tzid }) => tzid?.value);
  const alarms = Array.flatMap(
    [...(calendar.events ?? []), ...(calendar.todos ?? [])],
    (component) => subjects("VALARM", [], "alarms", component.alarms),
  );
  const root: Subject = { type: "VCALENDAR", path: [], component: calendar };
  const used = Array.flatMap([root, ...entries(calendar), ...alarms], (subject) =>
    Array.flatMap(parametersIn(subject), ({ name, values }) => (name === "TZID" ? values : [])),
  );
  return Array.map(Array.difference(Array.dedupe(used), defined), (zone) =>
    issueAt([], caldav)("error", "TZID", `No VTIMEZONE defines the TZID "${zone}"`),
  );
};

const checkCalDav = (calendar: Model.VCalendar): Issues => {
  const issue = issueAt([], caldav);
  const all = entries(calendar);
  const uids = Array.dedupe(
    Array.flatMap(all, (subject) =>
      Array.map(typedProperties(subject, "UID"), ({ value }) => value),
    ),
  );
  const types = Array.dedupe(Array.map(all, ({ type }) => type));
  const masters = Array.filter(all, (subject) => occurrences(subject, "RECURRENCE-ID") === 0);
  return [
    ...when(hasMethod(calendar), () =>
      issue("error", "METHOD", "A calendar object resource must not have a METHOD"),
    ),
    ...when(types.length > 1, () =>
      issue(
        "error",
        "VCALENDAR",
        `A calendar object resource must hold one type of component, not ${Array.join(types, " and ")}`,
      ),
    ),
    ...when(uids.length > 1, () =>
      issue("error", "UID", "Every component of a calendar object resource must have the same UID"),
    ),
    ...when(uids.length === 1 && masters.length > 1, () =>
      issue(
        "error",
        "RECURRENCE-ID",
        "Only one component of a calendar object resource may lack a RECURRENCE-ID",
      ),
    ),
    ...checkTimezonesDefined(calendar),
  ];
};

/**
 * What {@link validate} checks beyond RFC 5545.
 *
 * @since 0.16.0
 */
export interface Options {
  /**
   * Also check the rules for a calendar object resource, the calendar a
   * CalDAV client puts on a server (RFC 4791 §4.1).
   */
  readonly caldav?: boolean;
}

/**
 * List where a calendar breaks RFC 5545: missing properties, properties that
 * repeat or occur together when they must not, dates that do not fit each
 * other, and alarms that lack what their `ACTION` needs.
 *
 * Properties and components the model does not know are not checked.
 *
 * @example
 * ```ts
 * import { Conformance, Parser } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const text = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//EN\r\nBEGIN:VEVENT\r\nUID:1\r\nDTSTART:20240115T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
 * const messages = Parser.parse(text).pipe(
 *   Effect.map((calendar) => Conformance.validate(calendar).map((issue) => issue.message)),
 * ) // ["VEVENT requires DTSTAMP"]
 * ```
 *
 * @since 0.16.0
 */
export const validate = (
  calendar: Model.VCalendar,
  options: Options = {},
): ReadonlyArray<Issue> => {
  const root: Subject = { type: "VCALENDAR", path: [], component: calendar };
  const all = entries(calendar);
  const timezones = subjects("VTIMEZONE", [], "timezones", calendar.timezones);
  return [
    ...check(root),
    ...when(all.length + timezones.length + (calendar.components ?? []).length === 0, () =>
      issueAt([], "RFC 5545 §3.6")("error", "VCALENDAR", "VCALENDAR requires a component"),
    ),
    ...Array.flatMap(timezones, checkTimezone),
    ...Array.flatMap(all, check),
    ...Array.flatMap(subjects("VEVENT", [], "events", calendar.events), (subject) => [
      ...when(!hasMethod(calendar) && occurrences(subject, "DTSTART") === 0, () =>
        issueAt(subject.path, "RFC 5545 §3.6.1")(
          "error",
          "DTSTART",
          "VEVENT requires DTSTART when the calendar has no METHOD",
        ),
      ),
      ...checkDates(subject, "DTEND", "RFC 5545 §3.8.2.2"),
      ...checkAlarms(subject.path, subject.component.alarms),
    ]),
    ...Array.flatMap(subjects("VTODO", [], "todos", calendar.todos), (subject) => [
      ...when(occurrences(subject, "DURATION") > 0 && occurrences(subject, "DTSTART") === 0, () =>
        issueAt(subject.path, "RFC 5545 §3.6.2")(
          "error",
          "DTSTART",
          "VTODO requires DTSTART when it has a DURATION",
        ),
      ),
      ...checkDates(subject, "DUE", "RFC 5545 §3.8.2.3"),
      ...checkAlarms(subject.path, subject.component.alarms),
    ]),
    ...Array.flatMap(subjects("VFREEBUSY", [], "freebusys", calendar.freebusys), (subject) =>
      checkDates(subject, "DTEND", "RFC 5545 §3.8.2.2"),
    ),
    ...(options.caldav === true ? checkCalDav(calendar) : []),
  ];
};

// ---------------------------------------------------------------------------
// vCard
// ---------------------------------------------------------------------------

type Instance = Pick<VCard.Property<unknown>, "parameters">;

/** A vCard property that may occur at most once, with the section that defines it. */
interface CardOnce {
  readonly name: string;
  readonly section: string;
  readonly field: (card: VCard.VCard) => Option.Option<Instance>;
}

const cardOnce: ReadonlyArray<CardOnce> = [
  { name: "KIND", section: "§6.1.4", field: ({ kind }) => Option.fromUndefinedOr(kind) },
  { name: "N", section: "§6.2.2", field: ({ n: property }) => Option.fromUndefinedOr(property) },
  { name: "BDAY", section: "§6.2.5", field: ({ bday }) => Option.fromUndefinedOr(bday) },
  {
    name: "ANNIVERSARY",
    section: "§6.2.6",
    field: ({ anniversary }) => Option.fromUndefinedOr(anniversary),
  },
  { name: "GENDER", section: "§6.2.7", field: ({ gender }) => Option.fromUndefinedOr(gender) },
  { name: "PRODID", section: "§6.7.3", field: ({ prodid }) => Option.fromUndefinedOr(prodid) },
  { name: "REV", section: "§6.7.4", field: ({ rev }) => Option.fromUndefinedOr(rev) },
  { name: "UID", section: "§6.7.6", field: ({ uid }) => Option.fromUndefinedOr(uid) },
];

/** The value of a property's first `name` parameter, if it has one. */
const cardParameter = ({ parameters = [] }: Instance, name: string): Option.Option<string> =>
  Option.flatMap(
    Array.findFirst(parameters, (parameter) => parameter.name === name),
    ({ values }) => Array.head(values),
  );

/** How many times a property occurs, instances that share an `ALTID` counting as one (§5.4). */
const cardCount = (properties: ReadonlyArray<Instance>): number => {
  const alternatives = Array.getSomes(
    Array.map(properties, (property) => cardParameter(property, "ALTID")),
  );
  return properties.length - alternatives.length + Array.dedupe(alternatives).length;
};

/**
 * List where a card breaks RFC 6350: a missing `FN`, a second instance of a
 * property that may occur once (instances that share an `ALTID` count as
 * one), and a `MEMBER` on a card that is not a group.
 *
 * `VERSION` is not checked: the model does not hold its place, and the
 * encoder always writes it first.
 *
 * @example
 * ```ts
 * import { Conformance, VCard } from "@thomasfosterau/effect-ical"
 *
 * Conformance.validateCard({ ...VCard.make("Team"), member: [{ value: "mailto:jane@example.com" }] })
 * // [{ severity: "error", property: "MEMBER", section: "RFC 6350 §6.6.5", … }]
 * ```
 *
 * @since 0.16.0
 */
export const validateCard = (card: VCard.VCard): ReadonlyArray<Issue> => [
  ...when(!Array.isReadonlyArrayNonEmpty(card.fn), () =>
    issueAt([], "RFC 6350 §6.2.1")("error", "FN", "VCARD requires FN"),
  ),
  ...Array.flatMap(cardOnce, ({ name, section, field }) => {
    const instances: ReadonlyArray<Instance> = [
      ...Option.toArray(field(card)),
      ...Array.filter(card.extra ?? [], (line) => line.name === name),
    ];
    return when(cardCount(instances) > 1, () =>
      issueAt([], `RFC 6350 ${section}`)(
        "error",
        name,
        `${name} must not occur more than once in VCARD`,
      ),
    );
  }),
  ...when(
    Array.isReadonlyArrayNonEmpty(card.member ?? []) &&
      String.toLowerCase(card.kind?.value ?? "") !== "group",
    () =>
      issueAt([], "RFC 6350 §6.6.5")(
        "error",
        "MEMBER",
        "MEMBER is only allowed when KIND is group",
      ),
  ),
];

/**
 * Fail with a {@link ConformanceError} when any issue is an error; otherwise
 * succeed with the warnings.
 *
 * @example
 * ```ts
 * import { Conformance, Encoder, Parser } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const forServer = (text: string) =>
 *   Parser.parse(text).pipe(
 *     Effect.tap((calendar) =>
 *       Conformance.orFail(Conformance.validate(calendar, { caldav: true })),
 *     ),
 *     Effect.flatMap(Encoder.encode),
 *   )
 * ```
 *
 * @since 0.16.0
 */
export const orFail = (
  issues: ReadonlyArray<Issue>,
): Effect.Effect<ReadonlyArray<Issue>, ConformanceError> =>
  Effect.suspend(() => {
    const errors = Array.filter(issues, ({ severity }) => severity === "error");
    return Array.isReadonlyArrayNonEmpty(errors)
      ? Effect.fail(
          new ConformanceError({
            message: Array.join(
              Array.map(errors, ({ message, section }) => `${message} (${section})`),
              "; ",
            ),
            issues,
          }),
        )
      : Effect.succeed(issues);
  });
