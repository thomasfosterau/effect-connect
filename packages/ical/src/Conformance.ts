/**
 * Opt-in conformance checks for calendars (RFC 5545, and RFC 4791 for a
 * CalDAV resource) and contact cards (RFC 6350).
 *
 * The parsers accept what real files contain, so a value they return may
 * break the specifications. `validate` and `validateCard` list where, and
 * change nothing; `orFail` turns a list that holds an error into a failure.
 *
 * @module
 */

import * as Ascii from "@thomasfosterau/effect-parse/Ascii";
import * as Compiler from "@thomasfosterau/effect-parse/Compiler";
import * as Parser from "@thomasfosterau/effect-parse/Parser";
import * as Token from "@thomasfosterau/effect-parse/Token";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as ContentLine from "./ContentLine.js";
import { fieldName, isTypedProperty } from "./properties.js";
import type * as Types from "./types.js";
import type * as VCard from "./VCard.js";

/**
 * One place where a value breaks a specification.
 *
 * An `error` breaks a "MUST"; a `warning` breaks a "SHOULD", or is a breach
 * that readers commonly accept. `path` leads to the component from the value
 * that was checked (`["events", 0, "alarms", 1]`, or `[]` for the value
 * itself), `property` is the upper-cased property or component name the issue
 * is about, and `section` is where the rule is written.
 *
 * @category models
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
 * @category models
 */
export type Issue = typeof Issue.Type;

/**
 * The failure of {@link orFail}: `issues` holds every issue found, warnings
 * included.
 *
 * @category errors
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

/** One component to check: its name, where it is and its fields. */
interface Subject {
  readonly type: string;
  readonly path: Path;
  readonly component: Types.Preserved;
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

const propertyTables: R.ReadonlyRecord<string, PropertyTable> = {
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

/** The untyped lines of a component with this property name. */
const extraLines = (component: Types.Preserved, name: string) =>
  Arr.filter(component.extra ?? [], (line) => line.group === undefined && line.name === name);

/**
 * The typed field's values. A field the component does not type is ignored:
 * the parser fills it from a line `extra` holds too. A structured `geo` is
 * the exception, since it has no such line.
 */
const typedValues = ({ type, component }: Subject, name: string): ReadonlyArray<unknown> => {
  const field = fieldName(name);
  const value = P.hasProperty(component, field) ? component[field] : undefined;
  return isTypedProperty(type)(name) || (name === "GEO" && P.isObject(value))
    ? Arr.filter(
        Arr.isArray(value) ? value : [value],
        (item) => P.isNotNullish(item) && item !== "",
      )
    : [];
};

/** How many times a component holds a property. */
const occurrences = (subject: Subject, name: string): number =>
  typedValues(subject, name).length + extraLines(subject.component, name).length;

const hasMethod = (calendar: Types.VCalendar): boolean =>
  occurrences({ type: "VCALENDAR", path: [], component: calendar }, "METHOD") > 0;

const checkTable = (subject: Subject, table: PropertyTable): Issues => {
  const issue = issueAt(subject.path, table.section);
  const count = (name: string) => occurrences(subject, name);
  return [
    ...Arr.flatMap(table.required, (name) =>
      when(count(name) === 0, () => issue("error", name, `${subject.type} requires ${name}`)),
    ),
    ...Arr.flatMap([...table.required, ...table.once], (name) =>
      when(count(name) > 1, () =>
        issue("error", name, `${name} must not occur more than once in ${subject.type}`),
      ),
    ),
    ...Arr.flatMap(table.ideallyOnce ?? [], (name) =>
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

const digits = (count: number) => Token.takeWhile(Ascii.isDigit, { min: count, max: count });

/** The value type of a `DATE` or `DATE-TIME`, by its shape. */
const dateKind = /*#__PURE__*/ Compiler.jit(
  /*#__PURE__*/ Parser.allConsuming(
    /*#__PURE__*/ Parser.preceded(
      /*#__PURE__*/ digits(8),
      /*#__PURE__*/ Parser.alt(
        /*#__PURE__*/ Parser.as(
          /*#__PURE__*/ Parser.seq(
            /*#__PURE__*/ Token.literal("T"),
            /*#__PURE__*/ digits(6),
            /*#__PURE__*/ Parser.opt(/*#__PURE__*/ Token.literal("Z")),
          ),
          "DATE-TIME",
        ),
        /*#__PURE__*/ Parser.as(Parser.eof, "DATE"),
      ),
    ),
  ),
);

/** The value of a date property, its value type and its `TZID`. */
interface DateValue {
  readonly value: string;
  readonly kind: string;
  readonly zone: string;
}

const parameterOf = (component: Types.Preserved, name: string, parameter: string): string =>
  Option.getOrElse(
    Option.flatMap(
      Arr.findFirst(
        component.parameters?.[fieldName(name)]?.[0] ?? [],
        (p) => p.name === parameter,
      ),
      ({ values }) => Arr.head(values),
    ),
    () => "",
  );

const dateOf = (subject: Subject, name: string): Option.Option<Result.Result<DateValue, string>> =>
  Option.map(Option.filter(Arr.head(typedValues(subject, name)), P.isString), (value) =>
    Result.mapBoth(Parser.parse(dateKind, value), {
      onFailure: () => value,
      onSuccess: (kind) => ({ value, kind, zone: parameterOf(subject.component, name, "TZID") }),
    }),
  );

type ReadDate = ReturnType<typeof dateOf>;

const valid = (date: ReadDate): Option.Option<DateValue> => Option.flatMap(date, Result.getSuccess);

const malformedDate = (path: Path, name: string, date: ReadDate): Issues =>
  Arr.fromOption(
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
const isComparable = (a: DateValue, b: DateValue): boolean =>
  a.zone === b.zone && Str.endsWith("Z")(a.value) === Str.endsWith("Z")(b.value);

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

/** The alarm properties an `ACTION` requires, and those it allows once. */
const alarmActions: R.ReadonlyRecord<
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
  const { required, once } = Option.getOrElse(R.get(alarmActions, action), () => ({
    required: [],
    once: [],
  }));
  return [
    ...Arr.flatMap(required, (name) =>
      when(!has(name), () => issue("error", name, `An ${action} alarm requires ${name}`)),
    ),
    ...Arr.flatMap(once, (name) =>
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
const subjects = <A extends Types.Preserved>(
  type: string,
  parent: Path,
  field: string,
  components: ReadonlyArray<A> = [],
): ReadonlyArray<Subject & { readonly component: A }> =>
  Arr.map(components, (component, index) => ({
    type,
    path: [...parent, field, index],
    component,
  }));

const check = (subject: Subject): Issues =>
  Option.match(R.get(propertyTables, subject.type), {
    onNone: () => [],
    onSome: (table) => checkTable(subject, table),
  });

const checkAlarms = (parent: Path, alarms?: ReadonlyArray<Types.VAlarm>): Issues =>
  Arr.flatMap(subjects("VALARM", parent, "alarms", alarms), (subject) => [
    ...check(subject),
    ...checkAlarm(subject, Str.toUpperCase(subject.component.action ?? "")),
  ]);

const checkTimezone = (subject: Subject & { readonly component: Types.VTimezone }): Issues => {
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
    ...Arr.flatMap(
      [
        ...subjects("STANDARD", subject.path, "standard", standard),
        ...subjects("DAYLIGHT", subject.path, "daylight", daylight),
      ],
      check,
    ),
  ];
};

/** The components a calendar holds that describe something, by the field that holds them. */
const entries = (calendar: Types.VCalendar): ReadonlyArray<Subject> => [
  ...subjects("VEVENT", [], "events", calendar.events),
  ...subjects("VTODO", [], "todos", calendar.todos),
  ...subjects("VJOURNAL", [], "journals", calendar.journals),
  ...subjects("VFREEBUSY", [], "freebusys", calendar.freebusys),
];

// ---------------------------------------------------------------------------
// CalDAV
// ---------------------------------------------------------------------------

const caldav = "RFC 4791 §4.1";

/** Every parameter in a component, its sub-components included. */
const parametersIn = (component: Types.Preserved): ReadonlyArray<ContentLine.Parameter> => [
  ...Arr.flatten(Arr.flatten(R.values(component.parameters ?? {}))),
  ...Arr.flatMap(component.extra ?? [], ({ parameters }) => parameters),
  ...Arr.flatMap(component.components ?? [], unknownParameters),
];

const unknownParameters = ({
  properties,
  components = [],
}: Types.UnknownComponent): ReadonlyArray<ContentLine.Parameter> => [
  ...Arr.flatMap(properties, ({ parameters }) => parameters),
  ...Arr.flatMap(components, unknownParameters),
];

const checkTimezonesDefined = (calendar: Types.VCalendar): Issues => {
  // `tzid` keeps its TEXT escapes; the parameter that refers to it has none.
  const defined = Arr.map(calendar.timezones ?? [], ({ tzid }) =>
    ContentLine.unescapeText(tzid ?? ""),
  );
  const alarms = Arr.flatMap(
    [...(calendar.events ?? []), ...(calendar.todos ?? [])],
    (component) => component.alarms ?? [],
  );
  const used = Arr.flatMap(
    [calendar, ...Arr.map(entries(calendar), ({ component }) => component), ...alarms],
    (component) =>
      Arr.flatMap(parametersIn(component), ({ name, values }) => (name === "TZID" ? values : [])),
  );
  return Arr.map(Arr.difference(Arr.dedupe(used), defined), (zone) =>
    issueAt([], caldav)("error", "TZID", `No VTIMEZONE defines the TZID "${zone}"`),
  );
};

const checkCalDav = (calendar: Types.VCalendar): Issues => {
  const issue = issueAt([], caldav);
  const all = entries(calendar);
  const uids = Arr.dedupe(Arr.flatMap(all, (subject) => typedValues(subject, "UID")));
  const types = Arr.dedupe(Arr.map(all, ({ type }) => type));
  const masters = Arr.filter(all, (subject) => occurrences(subject, "RECURRENCE-ID") === 0);
  return [
    ...when(hasMethod(calendar), () =>
      issue("error", "METHOD", "A calendar object resource must not have a METHOD"),
    ),
    ...when(types.length > 1, () =>
      issue(
        "error",
        "VCALENDAR",
        `A calendar object resource must hold one type of component, not ${Arr.join(types, " and ")}`,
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
 * @category models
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
 * Properties and components the model does not know are not checked. A
 * repeated property the model holds once is found only where it is kept in
 * `extra`.
 *
 * @example
 * ```ts
 * import { Conformance, parse } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const text = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//EN\r\nBEGIN:VEVENT\r\nUID:1\r\nDTSTART:20240115T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
 * const messages = parse(text).pipe(
 *   Effect.map((calendar) => Conformance.validate(calendar).map((issue) => issue.message)),
 * ) // ["VEVENT requires DTSTAMP"]
 * ```
 *
 * @category validation
 */
export const validate = (
  calendar: Types.VCalendar,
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
    ...Arr.flatMap(timezones, checkTimezone),
    ...Arr.flatMap(all, check),
    ...Arr.flatMap(subjects("VEVENT", [], "events", calendar.events), (subject) => [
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
    ...Arr.flatMap(subjects("VTODO", [], "todos", calendar.todos), (subject) => [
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
    ...Arr.flatMap(subjects("VFREEBUSY", [], "freebusys", calendar.freebusys), (subject) =>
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
  { name: "N", section: "§6.2.2", field: ({ n }) => Option.fromUndefinedOr(n) },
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
    Arr.findFirst(parameters, (parameter) => parameter.name === name),
    ({ values }) => Arr.head(values),
  );

/** How many times a property occurs, instances that share an `ALTID` counting as one (§5.4). */
const cardCount = (properties: ReadonlyArray<Instance>): number => {
  const alternatives = Arr.getSomes(
    Arr.map(properties, (property) => cardParameter(property, "ALTID")),
  );
  return properties.length - alternatives.length + Arr.dedupe(alternatives).length;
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
 * @category validation
 */
export const validateCard = (card: VCard.VCard): ReadonlyArray<Issue> => [
  ...when(!Arr.isReadonlyArrayNonEmpty(card.fn), () =>
    issueAt([], "RFC 6350 §6.2.1")("error", "FN", "VCARD requires FN"),
  ),
  ...Arr.flatMap(cardOnce, ({ name, section, field }) => {
    const instances: ReadonlyArray<Instance> = [
      ...Option.toArray(field(card)),
      ...Arr.filter(card.extra ?? [], (line) => line.name === name),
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
    Arr.isReadonlyArrayNonEmpty(card.member ?? []) &&
      Str.toLowerCase(card.kind?.value ?? "") !== "group",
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
 * import { Conformance, encode, parse } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const forServer = (text: string) =>
 *   parse(text).pipe(
 *     Effect.tap((calendar) =>
 *       Conformance.orFail(Conformance.validate(calendar, { caldav: true })),
 *     ),
 *     Effect.flatMap(encode),
 *   )
 * ```
 *
 * @category validation
 */
export const orFail = (
  issues: ReadonlyArray<Issue>,
): Effect.Effect<ReadonlyArray<Issue>, ConformanceError> =>
  Effect.suspend(() => {
    const errors = Arr.filter(issues, ({ severity }) => severity === "error");
    return Arr.isReadonlyArrayNonEmpty(errors)
      ? Effect.fail(
          new ConformanceError({
            message: Arr.join(
              Arr.map(errors, ({ message, section }) => `${message} (${section})`),
              "; ",
            ),
            issues,
          }),
        )
      : Effect.succeed(issues);
  });
