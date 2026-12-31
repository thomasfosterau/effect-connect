/**
 * Decides which objects match the filters of `calendar-query` (RFC 4791 §9.7)
 * and `addressbook-query` (RFC 6352 §10.5), and makes the part of an object
 * that a report asks for.
 */

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import * as ContentLine from "../ContentLine.ts";
import type * as DavXml from "../DavXml.ts";
import * as Occurrences from "./occurrences.ts";
import * as Parser from "../Parser.ts";
import { parseTree } from "./parser.ts";
import * as Scheduled from "./scheduled.ts";
import { isDate, type RecurrenceError, type Start } from "./starts.ts";
import * as TimeZone from "../TimeZone.ts";
import type * as Model from "../Model.ts";
import * as Value from "../Value.ts";

/** A filter that cannot be used: it is wrong, or needs a collation that is not here. */
export type Problem = "valid-filter" | "supported-collation";

// ---------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------

/** From `from` up to `to`. */
export interface Span {
  readonly from: DateTime.Utc;
  readonly to: DateTime.Utc;
}

const earliest = /*#__PURE__*/ DateTime.makeUnsafe("0001-01-01T00:00:00Z");
const latest = /*#__PURE__*/ DateTime.makeUnsafe("9999-12-31T23:59:59Z");

const decodeTime = /*#__PURE__*/ Schema.decodeResult(Value.DateTimeFromString);

/** An instant in UTC, as `20240101T000000Z`. */
const instantIn = (text: string): Option.Option<DateTime.Utc> =>
  Option.flatMap(Result.getSuccess(decodeTime(text)), (value) =>
    Predicate.isTagged(value, "Utc") ? Option.some(Value.toDateTime(value)) : Option.none(),
  );

/** Where a range starts or ends; without that, as early or late as can be. */
const boundOf = (otherwise: DateTime.Utc, text?: string): Option.Option<DateTime.Utc> =>
  text === undefined ? Option.some(otherwise) : instantIn(text);

/** Reads a range, which must have a start or an end, the one before the other. */
export const spanOf = ({ start, end }: DavXml.TimeRange, isOpen = true): Option.Option<Span> =>
  (isOpen ? start === undefined && end === undefined : start === undefined || end === undefined)
    ? Option.none()
    : Option.filter(
        Option.all({ from: boundOf(earliest, start), to: boundOf(latest, end) }),
        ({ from, to }) => DateTime.isLessThan(from, to),
      );

const isIn =
  ({ from, to }: Span) =>
  (instant: DateTime.Utc): boolean =>
    DateTime.isGreaterThanOrEqualTo(instant, from) && DateTime.isLessThan(instant, to);

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

type Fold = (text: string) => string;

const asciiFold: Fold = (text) => text.replace(/[a-z]+/g, (letters) => letters.toUpperCase());

const unicodeFold: Fold = (text) => text.normalize("NFKD").toUpperCase().normalize("NFKD");

const folds = {
  "i;octet": (text: string) => text,
  "i;ascii-casemap": asciiFold,
  "i;unicode-casemap": unicodeFold,
  default: unicodeFold,
};

const comparisons = {
  contains: String.includes,
  equals: (text: string) => (value: string) => value === text,
  "starts-with": String.startsWith,
  "ends-with": String.endsWith,
};

type Test<A> = (value: A) => boolean;

const textTest = (
  { text, collation, negate = false, matchType = "contains" }: DavXml.CardTextMatch,
  usual: string,
): Result.Result<Test<string>, Problem> =>
  Result.map(
    Result.fromOption(
      Record.get<string, Fold>(folds, collation ?? usual),
      (): Problem => "supported-collation",
    ),
    (fold) => {
      const isMatch = comparisons[matchType](fold(text));
      return (value) => isMatch(fold(value)) !== negate;
    },
  );

/** A condition on a parameter of a line. */
const paramTest = (
  { name, isNotDefined, textMatch }: DavXml.ParamFilter<DavXml.CardTextMatch>,
  usual: string,
): Result.Result<Test<ContentLine.ContentLine>, Problem> =>
  Result.map(
    textMatch === undefined ? Result.succeed(() => true) : textTest(textMatch, usual),
    (isMatch) => (line) =>
      Option.match(ContentLine.getParameter(line, name), {
        onNone: () => isNotDefined === true,
        onSome: (values) => isNotDefined !== true && Array.some(values, isMatch),
      }),
  );

/** What a line says, as text. */
const textOf = ({ value }: ContentLine.ContentLine): string => ContentLine.unescapeText(value);

// ---------------------------------------------------------------------------
// Calendars
// ---------------------------------------------------------------------------

type Failure = RecurrenceError | TimeZone.TimeZoneError | Value.ValueError;

/** An object to look at, and the zone of its times without one. */
export interface CalendarObject {
  readonly calendar: Model.VCalendar;
  readonly tree: Model.UnknownComponent;
  readonly local: TimeZone.TimeZone;
}

export const parseObject = (
  text: string,
  local: TimeZone.TimeZone,
): Result.Result<CalendarObject, Parser.ParseError> =>
  Result.map(
    Result.all({ calendar: Parser.parseResult(text), tree: parseTree(text) }),
    (parsed) => ({ ...parsed, local }),
  );

type Timed = Scheduled.Scheduled | Model.VFreeBusy;

/** A component as its lines, and as the model has it where that has times. */
interface Subject {
  readonly lines: Model.UnknownComponent;
  readonly timed: Option.Option<Timed>;
  /** The component that an alarm is in. */
  readonly parent: Option.Option<Subject>;
}

const readOptions = ({ local }: CalendarObject) => ({ local, unknownAsFloating: true });

const occurrencesOf = (object: CalendarObject, { from, to }: Span) =>
  Occurrences.occurrences(object.calendar, { from, to, ...readOptions(object) });

const typedOf = (calendar: Model.VCalendar): ReadonlyArray<Timed> => [
  ...Scheduled.componentsOf(calendar),
  ...(calendar.freebusys ?? []),
];

/** The components in another one. The model keeps those of one type in order. */
const childrenOf = (
  object: CalendarObject,
  parent: Subject,
  name: string,
): ReadonlyArray<Subject> => {
  const children = Array.filter(
    parent.lines.components ?? [],
    (child) => child.component === String.toUpperCase(name),
  );
  const isTop = parent.lines === object.tree;
  const typed = isTop
    ? Array.filter(
        typedOf(object.calendar),
        ({ component }) => component === String.toUpperCase(name),
      )
    : [];
  return Array.map(children, (lines, index) => ({
    lines,
    timed: Array.get(typed, index),
    parent: isTop ? Option.none() : Option.some(parent),
  }));
};

const instantsOf = (object: CalendarObject, component: Value.Component, property: string) =>
  Effect.fromResult(Value.readDates(component, property)).pipe(
    Effect.flatMap((values) =>
      Effect.forEach(
        Array.filter(values, (value) => !Predicate.isTagged(value, "Period")),
        (value) =>
          TimeZone.toUtc(
            isDate(value) ? { ...value, _tag: "Floating", hour: 0, minute: 0, second: 0 } : value,
            readOptions(object),
          ),
        { concurrency: 1 },
      ),
    ),
    TimeZone.withCalendar(object.calendar),
  );

const isBetween = ({ from, to }: Span, start: DateTime.Utc, end: DateTime.Utc): boolean =>
  DateTime.isLessThanOrEqualTo(from, end) && DateTime.isGreaterThan(to, start);

/** A to-do without a start (RFC 4791 §9.9). */
const isTodoIn = Effect.fn(function* (object: CalendarObject, todo: Model.VTodo, span: Span) {
  const first = (property: string) => Effect.map(instantsOf(object, todo, property), Array.head);
  const due = yield* first("DUE");
  if (Option.isSome(due)) {
    return (
      DateTime.isLessThan(span.from, due.value) &&
      DateTime.isGreaterThanOrEqualTo(span.to, due.value)
    );
  }
  const known = Array.getSomes([yield* first("CREATED"), yield* first("COMPLETED")]);

  return (
    Array.isReadonlyArrayEmpty(known) ||
    (Array.some(known, (instant) => DateTime.isLessThanOrEqualTo(span.from, instant)) &&
      Array.some(known, (instant) => DateTime.isGreaterThanOrEqualTo(span.to, instant)))
  );
});

const isFreeBusyIn = Effect.fn(function* (
  object: CalendarObject,
  component: Model.VFreeBusy,
  span: Span,
) {
  const [start] = yield* instantsOf(object, component, "DTSTART");
  const [end] = yield* instantsOf(object, component, "DTEND");
  if (start !== undefined && end !== undefined) {
    return isBetween(span, start, end);
  }
  const values = yield* Effect.fromResult(Value.readDates(component, "FREEBUSY"));
  const starts = Array.filterMap(values, (value) =>
    Predicate.isTagged(value, "Period") ? Result.succeed(value.start) : Result.failVoid,
  );
  const instants = yield* Effect.forEach(
    starts,
    (value) => TimeZone.toUtc(value, readOptions(object)),
    { concurrency: 1 },
  );

  return Array.some(instants, isIn(span));
});

/** Whether the component describes an occurrence that passes. */
const happens = (
  object: CalendarObject,
  component: Timed,
  span: Span,
  isWanted: Test<Occurrences.Occurrence> = () => true,
) =>
  Effect.map(
    occurrencesOf(object, span).pipe(
      Stream.filter((occurrence) => occurrence.component === component && isWanted(occurrence)),
      Stream.runHead,
    ),
    Option.isSome,
  );

/** An alarm that repeats more often is not looked at after this many times. */
const maxRepeat = 100;

const millisOf = (duration: Value.IsoDuration): number =>
  (((duration.weeks * 7 + duration.days) * 24 + duration.hours) * 60 + duration.minutes) * 60_000 +
  duration.seconds * 1000;

const decodeDuration = /*#__PURE__*/ Schema.decodeResult(Value.IsoDurationFromString);

const lineOf = ({ properties }: Model.UnknownComponent, name: string) =>
  Array.findFirst(properties, (line) => line.name === name);

const durationIn = (text: string): Option.Option<number> =>
  Option.map(Result.getSuccess(decodeDuration(text)), (duration) =>
    duration.negative ? -millisOf(duration) : millisOf(duration),
  );

/** Whether an alarm goes off in the span, for the first time or again. */
const isAlarmIn = Effect.fn(function* (
  object: CalendarObject,
  { lines, parent }: Subject,
  span: Span,
) {
  const trigger = lineOf(lines, "TRIGGER");
  const component = Option.flatMap(parent, ({ timed }) => timed);
  if (Option.isNone(trigger) || Option.isNone(component)) {
    return false;
  }
  const count = Option.getOrElse(
    Option.flatMap(lineOf(lines, "REPEAT"), ({ value }) => Number.parse(value)),
    () => 0,
  );
  const pause = Option.getOrElse(
    Option.flatMap(lineOf(lines, "DURATION"), ({ value }) => durationIn(value)),
    () => 0,
  );
  const later = Array.makeBy(
    pause > 0 ? Number.clamp(Math.floor(count), { minimum: 0, maximum: maxRepeat }) + 1 : 1,
    (index) => index * pause,
  );
  const { value } = trigger.value;
  const absolute = instantIn(value);
  if (Option.isSome(absolute)) {
    return Array.some(later, (millis) =>
      isIn(span)(DateTime.add(absolute.value, { milliseconds: millis })),
    );
  }
  const offset = durationIn(value);
  if (Option.isNone(offset)) {
    return false;
  }
  const isAtEnd = Option.exists(ContentLine.getParameter(trigger.value, "RELATED"), (related) =>
    Array.some(related, (name) => String.toUpperCase(name) === "END"),
  );
  return yield* Effect.map(
    Effect.findFirst(later, (millis) => {
      const shifted: Span = {
        from: DateTime.subtract(span.from, { milliseconds: offset.value + millis }),
        to: DateTime.subtract(span.to, { milliseconds: offset.value + millis }),
      };
      // One that ends just when the span starts is in it, too.
      const wide = { ...shifted, from: DateTime.subtract(shifted.from, { milliseconds: 1 }) };
      return happens(object, component.value, wide, ({ startsAt, endsAt }) =>
        isIn(shifted)(isAtEnd ? endsAt : startsAt),
      );
    }),
    Option.isSome,
  );
});

const hasStart = (component: Scheduled.Scheduled): boolean => component.dtstart !== undefined;

const isSubjectIn = (
  object: CalendarObject,
  subject: Subject,
  span: Span,
): Effect.Effect<boolean, Failure> =>
  subject.lines.component === "VALARM"
    ? isAlarmIn(object, subject, span)
    : Option.match(subject.timed, {
        onNone: () => Effect.succeed(false),
        onSome: (component) => {
          if (component.component === "VFREEBUSY") {
            return isFreeBusyIn(object, component, span);
          }
          return component.component === "VTODO" && !hasStart(component)
            ? isTodoIn(object, component, span)
            : happens(object, component, span);
        },
      });

type SubjectTest = (object: CalendarObject, subject: Subject) => Effect.Effect<boolean, Failure>;

const always: SubjectTest = () => Effect.succeed(true);

const every =
  (tests: ReadonlyArray<SubjectTest>): SubjectTest =>
  (object, subject) =>
    Effect.map(
      Effect.findFirst(tests, (test) => Effect.map(test(object, subject), (passes) => !passes)),
      Option.isNone,
    );

const calendarCollation = "i;ascii-casemap";

const rangeTest = (
  toTest: (span: Span) => SubjectTest,
  range?: DavXml.TimeRange,
): Result.Result<SubjectTest, Problem> =>
  range === undefined
    ? Result.succeed(always)
    : Result.map(
        Result.fromOption(spanOf(range), (): Problem => "valid-filter"),
        toTest,
      );

const propTest = (filter: DavXml.PropFilter): Result.Result<SubjectTest, Problem> => {
  const name = String.toUpperCase(filter.name);
  const { isNotDefined, textMatch, paramFilters = [] } = filter;
  return Result.map(
    Result.all({
      isText:
        textMatch === undefined
          ? Result.succeed((): boolean => true)
          : textTest(textMatch, calendarCollation),
      params: Result.all(Array.map(paramFilters, (each) => paramTest(each, calendarCollation))),
      inRange: rangeTest(
        (span) =>
          (object, { timed }) =>
            Option.match(timed, {
              onNone: () => Effect.succeed(false),
              onSome: (component) =>
                Effect.map(instantsOf(object, component, name), Array.some(isIn(span))),
            }),
        filter.timeRange,
      ),
    }),
    ({ isText, params, inRange }): SubjectTest =>
      (object, subject) => {
        const lines = Array.filter(subject.lines.properties, (line) => line.name === name);
        if (isNotDefined === true) {
          return Effect.succeed(Array.isReadonlyArrayEmpty(lines));
        }
        return Array.some(
          lines,
          (line) => isText(textOf(line)) && Array.every(params, (isMatch) => isMatch(line)),
        )
          ? inRange(object, subject)
          : Effect.succeed(false);
      },
  );
};

/** What must hold for a component that a filter names. */
const conditionsOf = (filter: DavXml.CompFilter): Result.Result<SubjectTest, Problem> =>
  Result.map(
    Result.all({
      inRange: rangeTest(
        (span) => (object, subject) => isSubjectIn(object, subject, span),
        filter.timeRange,
      ),
      props: Result.all(Array.map(filter.propFilters ?? [], propTest)),
      comps: Result.all(Array.map(filter.compFilters ?? [], childTest)),
    }),
    // The time comes last, because it takes the longest.
    ({ inRange, props, comps }) => every([...props, ...comps, inRange]),
  );

/** Whether a component has one that a filter describes. */
const childTest = (filter: DavXml.CompFilter): Result.Result<SubjectTest, Problem> =>
  Result.map(conditionsOf(filter), (isMatch) => (object, parent) => {
    const children = childrenOf(object, parent, filter.name);
    return filter.isNotDefined === true
      ? Effect.succeed(Array.isReadonlyArrayEmpty(children))
      : Effect.map(
          Effect.findFirst(children, (child) => isMatch(object, child)),
          Option.isSome,
        );
  });

/** Makes a filter for calendar objects, whose outermost component is `VCALENDAR`. */
export const calendarFilter = (
  filter: DavXml.CompFilter,
): Result.Result<(object: CalendarObject) => Effect.Effect<boolean, Failure>, Problem> =>
  String.toUpperCase(filter.name) !== "VCALENDAR" || filter.timeRange !== undefined
    ? Result.fail("valid-filter")
    : Result.map(
        conditionsOf(filter),
        (isMatch) => (object) =>
          filter.isNotDefined === true
            ? Effect.succeed(false)
            : isMatch(object, { lines: object.tree, timed: Option.none(), parent: Option.none() }),
      );

// ---------------------------------------------------------------------------
// Parts of calendars
// ---------------------------------------------------------------------------

/** More occurrences than this in one object are not worked out for one request. */
const maxOccurrences = 10_000;

/** Whether the object has too many occurrences to list. */
export const hasTooMany = (object: CalendarObject, span: Span) =>
  Effect.map(
    occurrencesOf(object, span).pipe(Stream.drop(maxOccurrences), Stream.runHead),
    Option.isSome,
  );

const toUtc = (object: CalendarObject, value: Start) =>
  Predicate.isTagged(value, "Zoned")
    ? Effect.map(TimeZone.toUtc(value, readOptions(object)), Value.fromDateTime).pipe(
        TimeZone.withCalendar(object.calendar),
      )
    : Effect.succeed(value);

const isRecurring = ({ rrule, rdate, recurid }: Scheduled.Scheduled): boolean =>
  rrule !== undefined || rdate !== undefined || recurid !== undefined;

const withoutEnd = (component: Scheduled.Scheduled): Scheduled.Scheduled => {
  if (component.component === "VEVENT") {
    const { dtend: _dtend, ...event } = component;
    return event;
  }
  return component;
};

const withoutId = ({ recurid: _recurid, ...component }: Scheduled.Scheduled) => component;

/**
 * The object with each occurrence in the span as a component of its own, in
 * UTC and without rules (`CALDAV:expand`). What has no `DTSTART` stays.
 */
export const expand = Effect.fn(function* (object: CalendarObject, span: Span) {
  const { calendar } = object;
  const components = Scheduled.componentsOf(calendar);
  const recurs = Array.some(components, isRecurring);
  const occurrences = yield* Stream.runCollect(occurrencesOf(object, span));
  const instances = yield* Effect.forEach(
    occurrences,
    Effect.fn(function* (occurrence) {
      const { start, end, startsAt, endsAt } = occurrence;
      const instance = yield* Scheduled.instanceOf({
        ...occurrence,
        recurrenceId: yield* toUtc(object, occurrence.recurrenceId),
        start: Predicate.isTagged(start, "Zoned") ? Value.fromDateTime(startsAt) : start,
        end: Predicate.isTagged(end, "Zoned") ? Value.fromDateTime(endsAt) : end,
      });

      const timed = DateTime.Equivalence(startsAt, endsAt) ? withoutEnd(instance) : instance;
      return recurs ? timed : withoutId(timed);
    }),
    { concurrency: 1 },
  );

  const { timezones: _timezones, ...others } = Scheduled.withComponents(calendar, [
    ...instances,
    ...Array.filter(components, (component) => !hasStart(component)),
  ]);
  return others;
});

/**
 * The object with only the changed occurrences that are, or were before the
 * change, in the span (`CALDAV:limit-recurrence-set`).
 */
export const limitInstances = Effect.fn(function* (object: CalendarObject, span: Span) {
  const components = Scheduled.componentsOf(object.calendar);
  const own = Array.filter(components, ({ recurid }) => recurid === undefined);
  const unchanged = { ...object, calendar: Scheduled.withComponents(object.calendar, own) };
  const kept = yield* Effect.filter(
    components,
    Effect.fn(function* (component) {
      if (component.recurid === undefined || (yield* happens(object, component, span))) {
        return true;
      }
      const isAll = Array.isReadonlyArrayNonEmpty(Scheduled.rangeOf(component));
      const [id] = yield* instantsOf(object, component, "RECURRENCE-ID");

      return (
        isAll ||
        id === undefined ||
        (yield* Effect.map(
          Stream.runHead(
            Stream.filter(occurrencesOf(unchanged, span), ({ startsAt }) =>
              DateTime.Equivalence(startsAt, id),
            ),
          ),
          Option.isSome,
        ))
      );
    }),
    { concurrency: 1 },
  );

  return Scheduled.withComponents(object.calendar, kept);
});

/** The zone that the text of a calendar with one `VTIMEZONE` defines. */
export const zoneIn = (text: string): Option.Option<TimeZone.TimeZone> =>
  Option.flatMap(Result.getSuccess(Parser.parseResult(text)), ({ timezones = [] }) =>
    Option.flatMap(Array.head(timezones), (definition) =>
      Result.getSuccess(TimeZone.fromVTimezone(definition)),
    ),
  );

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

type Lines = ReadonlyArray<ContentLine.ContentLine>;

const cardCollation = "i;unicode-casemap";

const combine = <A>(tests: ReadonlyArray<Test<A>>, how: "anyof" | "allof" = "anyof"): Test<A> =>
  Array.isReadonlyArrayEmpty(tests)
    ? () => true
    : (value) =>
        how === "allof"
          ? Array.every(tests, (test) => test(value))
          : Array.some(tests, (test) => test(value));

const cardPropTest = (filter: DavXml.CardPropFilter): Result.Result<Test<Lines>, Problem> => {
  const [property, group] = Array.reverse(String.split(String.toUpperCase(filter.name), "."));
  const { isNotDefined, test, textMatches = [], paramFilters = [] } = filter;
  return Result.map(
    Result.all([
      ...Array.map(textMatches, (match) =>
        Result.map(
          textTest(match, cardCollation),
          (isMatch): Test<ContentLine.ContentLine> =>
            (line) =>
              isMatch(textOf(line)),
        ),
      ),
      ...Array.map(paramFilters, (each) => paramTest(each, cardCollation)),
    ]),
    (conditions) => {
      const isMatch = combine(conditions, test);
      return (card) => {
        const lines = Array.filter(
          card,
          (line) =>
            line.name === property &&
            (group === undefined || String.toUpperCase(line.group ?? "") === group),
        );
        return isNotDefined === true
          ? Array.isReadonlyArrayEmpty(lines)
          : Array.some(lines, isMatch);
      };
    },
  );
};

/** Makes a filter for the text of cards. */
export const cardFilter = (
  filters: ReadonlyArray<DavXml.CardPropFilter>,
  test?: "anyof" | "allof",
): Result.Result<Test<string>, Problem> =>
  Result.map(Result.all(Array.map(filters, cardPropTest)), (tests) => {
    const isMatch = combine(tests, test);
    return (text) =>
      isMatch(
        Array.getSomes(
          Array.map(ContentLine.unfold(text), (line) =>
            Result.getSuccess(ContentLine.parse(line.text)),
          ),
        ),
      );
  });
