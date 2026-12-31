/**
 * Scheduling messages (iTIP, RFC 5546): invitations, answers and
 * cancellations, made from a calendar object and applied to one.
 *
 * @module
 * @since 0.16.0
 */

import * as Array from "effect/Array";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as String from "effect/String";
import * as Struct from "effect/Struct";
import { encode, type EncodeError } from "./Encoder.ts";
import * as Objects from "./internal/scheduled.ts";
import type { RecurrenceError, Start } from "./internal/starts.ts";
import type * as TimeZone from "./TimeZone.ts";
import type * as Model from "./Model.ts";
import * as Value from "./Value.ts";

export {
  /**
   * A message that cannot be made or used: it does not say what its method needs,
   * or it comes from someone who may not send it.
   *
   * @since 0.16.0
   */
  ItipError,
} from "./internal/scheduled.ts";

type Failure = Objects.ItipError | RecurrenceError | TimeZone.TimeZoneError | Value.ValueError;

/**
 * What an attendee answers.
 *
 * @since 0.16.0
 */
export type Answer =
  | "ACCEPTED"
  | "DECLINED"
  | "TENTATIVE"
  | "DELEGATED"
  | "COMPLETED"
  | "IN-PROCESS";

/**
 * A message to send, and the sender's own copy of the object once it is sent.
 *
 * @since 0.16.0
 */
export interface Sent {
  readonly message: Model.VCalendar;
  readonly calendar: Model.VCalendar;
}

// ---------------------------------------------------------------------------
// Making messages
// ---------------------------------------------------------------------------

const fail = (message: string) => new Objects.ItipError({ message });

const nowStamp = Effect.flatMap(DateTime.now, (now) =>
  Effect.mapBoth(Effect.fromResult(Value.formatDate(Value.fromDateTime(now))), {
    onFailure: ({ message }) => fail(message),
    onSuccess: (stamp) => stamp,
  }),
);

/** Remembers the `DTSTAMP` of an attendee's last answer, so that an older one is not taken for it. */
const answeredAt = "X-EFFECT-ICAL-ANSWERED";

const forgetAnswerTimes = (component: Objects.Scheduled): Objects.Scheduled =>
  component.attendee === undefined
    ? component
    : Objects.withAttendees(
        component,
        Array.map(component.attendee, (attendee) =>
          Objects.withParameter(attendee, answeredAt, Option.none()),
        ),
      );

/** What belongs to the sender alone: their alarms, and when each answer came. */
const withoutPrivate = (component: Objects.Scheduled): Objects.Scheduled => {
  const shared = forgetAnswerTimes(component);
  if (shared.component === "VJOURNAL") {
    return shared;
  }
  const { alarms: _alarms, ...others } = shared;
  return others;
};

/** The message with these components, each stamped with the time it is made. */
const messageOf = Effect.fn(function* (
  method: string,
  calendar: Model.VCalendar,
  components: ReadonlyArray<Objects.Scheduled>,
) {
  const dtstamp = yield* nowStamp;

  const message: Model.VCalendar = {
    ...Objects.withComponents(
      {
        component: "VCALENDAR",
        version: "2.0",
        prodid: calendar.prodid,
        ...Record.getSomes({ timezones: Option.fromUndefinedOr(calendar.timezones) }),
      },
      Array.map(components, (component) => ({ ...withoutPrivate(component), dtstamp })),
    ),
    method: { value: method },
  };
  return message;
});

const needOrganizer = (components: ReadonlyArray<Objects.Scheduled>) =>
  Array.every(components, ({ organizer }) => organizer !== undefined)
    ? Effect.void
    : fail("The object has no ORGANIZER, so nobody can schedule it");

const isInvited = ({ attendee }: Objects.Scheduled): boolean =>
  Array.isReadonlyArrayNonEmpty(attendee ?? []);

/**
 * An invitation, or a change to one, for the attendees (`REQUEST`): the whole
 * object without the organizer's alarms. The organizer sends it.
 *
 * Raise the `sequence` of a component when you change its time, its place in
 * a rule or its `status`, before you send it (RFC 5546 §2.1.4).
 *
 * @example
 * ```ts
 * import { Itip, type Model } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const invite = (meeting: Model.VCalendar) =>
 *   Itip.request(meeting).pipe(Effect.flatMap(Itip.toMime))
 * ```
 *
 * @since 0.16.0
 */
export const request = Effect.fn("Itip.request")(function* (
  calendar: Model.VCalendar,
): Effect.fn.Return<Model.VCalendar, Failure> {
  const components = yield* Objects.objectOf(calendar);
  yield* needOrganizer(components);

  return Array.some(components, isInvited)
    ? yield* messageOf("REQUEST", calendar, components)
    : yield* fail("The object has no ATTENDEE to invite");
});

/**
 * The object for anyone to read, with no answer expected (`PUBLISH`). It does
 * not say who attends.
 *
 * @since 0.16.0
 */
export const publish = Effect.fn("Itip.publish")(function* (
  calendar: Model.VCalendar,
): Effect.fn.Return<Model.VCalendar, Failure> {
  const components = yield* Objects.objectOf(calendar);
  yield* needOrganizer(components);
  return yield* messageOf(
    "PUBLISH",
    calendar,
    Array.map(components, (component): Objects.Scheduled => {
      const { attendee: _attendee, ...others } = component;
      return others;
    }),
  );
});

/**
 * Adds an occurrence to an object that the attendees have (`ADD`): `added` has
 * only the new component, with the `UID` of the object, a raised `sequence`
 * and no `RECURRENCE-ID`. The organizer sends it.
 *
 * Few programs understand it. A {@link request} with the whole object, and an
 * `RDATE` for the new occurrence, says the same to all of them.
 *
 * @since 0.16.0
 */
export const add = Effect.fn("Itip.add")(function* (
  added: Model.VCalendar,
): Effect.fn.Return<Model.VCalendar, Failure> {
  const components = yield* Objects.objectOf(added);
  yield* needOrganizer(components);

  return components.length === 1 && components[0].recurid === undefined
    ? yield* messageOf("ADD", added, components)
    : yield* fail("ADD has one component, without a RECURRENCE-ID");
});

/** A component with only what says which one it is. */
const reference = (component: Objects.Scheduled): Objects.Scheduled => {
  const shared = {
    ...Record.getSomes({
      uid: Option.fromUndefinedOr(component.uid),
      organizer: Option.fromUndefinedOr(component.organizer),
      recurid: Option.fromUndefinedOr(component.recurid),
      summary: Option.fromUndefinedOr(component.summary),
      dtstart: Option.fromUndefinedOr(component.dtstart),
    }),
    ...(component.sequence !== undefined && { sequence: component.sequence }),
  };
  return { ...shared, component: component.component };
};

/** The occurrence that is meant, or without an id every component of the object. */
const chosen = Effect.fn(function* (calendar: Model.VCalendar, recurrenceId?: Start) {
  const components = yield* Objects.objectOf(calendar);
  yield* needOrganizer(components);
  const own = yield* Objects.keyed(calendar, components);
  if (recurrenceId === undefined) {
    return { own, targets: own };
  }
  const target = yield* Objects.occurrenceAt(calendar, own, recurrenceId);

  return Option.isSome(target)
    ? { own, targets: [target.value] }
    : yield* fail("The object has no occurrence with that RECURRENCE-ID");
});

/** The object with these components in the place of those with the same key, or added. */
const replace = (
  calendar: Model.VCalendar,
  own: ReadonlyArray<Objects.Keyed>,
  changed: ReadonlyArray<Objects.Keyed>,
): Model.VCalendar =>
  Objects.withComponents(
    calendar,
    Array.map(
      [
        ...Array.map(own, (each) =>
          Option.getOrElse(
            Array.findFirst(changed, ({ key }) => key === each.key),
            () => each,
          ),
        ),
        ...Array.filter(changed, ({ key }) => !Array.some(own, (each) => each.key === key)),
      ],
      ({ component }) => component,
    ),
  );

/** Which occurrence a message is about. */
interface About {
  /** The `recurrenceId` of an occurrence. Without it, the message is about them all. */
  readonly recurrenceId?: Value.CalendarDate | Value.DateTime;
}

/**
 * Tells the attendees that the object, or one occurrence of it, does not
 * happen (`CANCEL`). The organizer sends it.
 *
 * In the organizer's `calendar` it is then there with the status `CANCELLED`.
 * To take back an invitation from some attendees only, send the message only
 * to them, and take them off the object instead of using that `calendar`.
 *
 * @since 0.16.0
 */
export const cancel = Effect.fn("Itip.cancel")(function* (
  calendar: Model.VCalendar,
  { recurrenceId }: About = {},
): Effect.fn.Return<Sent, Failure> {
  const { own, targets } = yield* chosen(calendar, recurrenceId);
  const highest = Array.reduce(
    Array.map(own, ({ component }) => component.sequence?.value ?? 0),
    0,
    Number.max,
  );
  const revision = { sequence: { value: highest + 1 }, status: { value: "CANCELLED" as const } };
  const dtstamp = yield* nowStamp;
  const whole = Array.filter(targets, ({ key }) => key === Objects.wholeObject);
  const message = yield* messageOf(
    "CANCEL",
    calendar,
    Array.map(Array.isReadonlyArrayNonEmpty(whole) ? whole : targets, ({ component }) => ({
      ...Objects.withAttendees(reference(component), component.attendee ?? []),
      ...revision,
    })),
  );

  return {
    message,
    calendar: replace(
      calendar,
      own,
      Array.map(targets, ({ key, component }) => ({
        key,
        component: { ...component, ...revision, dtstamp },
      })),
    ),
  };
});

/**
 * What {@link reply} answers.
 *
 * @since 0.16.0
 */
export interface ReplyOptions extends About {
  /** The address that was invited, with or without `mailto:`. */
  readonly attendee: string;
  readonly answer: Answer;
  /** Who goes instead, with `DELEGATED`: their address, with its `mailto:`. */
  readonly delegateTo?: string;
  readonly comment?: string;
}

/**
 * Answers an invitation (`REPLY`). An attendee sends it to the organizer. The
 * `calendar` is the attendee's own copy, with the answer in it.
 *
 * With a `recurrenceId` it answers for one occurrence, and otherwise for all
 * of them, also those that were changed.
 *
 * @example
 * ```ts
 * import { Itip, type Model } from "@thomasfosterau/effect-ical"
 *
 * const accept = (invitation: Model.VCalendar) =>
 *   Itip.reply(invitation, { attendee: "me@example.com", answer: "ACCEPTED" })
 * ```
 *
 * @since 0.16.0
 */
export const reply = Effect.fn("Itip.reply")(function* (
  calendar: Model.VCalendar,
  { attendee, answer, delegateTo, comment, recurrenceId }: ReplyOptions,
): Effect.fn.Return<Sent, Failure> {
  if ((answer === "DELEGATED") !== (delegateTo !== undefined)) {
    return yield* fail("DELEGATED needs a delegateTo, and no other answer has one");
  }
  const { own, targets } = yield* chosen(calendar, recurrenceId);
  const answered = Array.getSomes(
    Array.map(targets, ({ key, component }) =>
      Option.map(
        Objects.changeAttendee(component, attendee, (them) =>
          Objects.withParameter(
            Objects.withParameter(
              Objects.withParameter(them, "PARTSTAT", Option.some(answer)),
              "DELEGATED-TO",
              Option.fromUndefinedOr(delegateTo),
            ),
            "RSVP",
            Option.none(),
          ),
        ),
        (changed): Objects.Keyed => ({ key, component: changed }),
      ),
    ),
  );
  if (Array.isReadonlyArrayEmpty(answered)) {
    return yield* fail(`${attendee} is not an ATTENDEE`);
  }
  const message = yield* messageOf(
    "REPLY",
    calendar,
    Array.map(answered, ({ component }) => ({
      ...Objects.withAttendees(
        reference(component),
        Array.filter(component.attendee ?? [], ({ value }) =>
          Objects.isSameAddress(value, attendee),
        ),
      ),
      ...Record.getSomes({
        comment: Option.map(Option.fromUndefinedOr(comment), (value) => [{ value }]),
      }),
      rstatus: [{ value: "2.0;Success" }],
    })),
  );

  return {
    message,
    // The organizer's METHOD is for the invitation, not for the attendee's own copy.
    calendar: Struct.omit(replace(calendar, own, answered), ["method"]),
  };
});

/**
 * Which attendee a message is from or to.
 *
 * @since 0.16.0
 */
export interface AttendeeOptions extends About {
  /** Their address as invited, with or without `mailto:`. */
  readonly attendee: string;
  readonly comment?: string;
}

/** A message that says which object and attendee it is about, and no more. */
const about = Effect.fn(function* (
  method: string,
  calendar: Model.VCalendar,
  { attendee, comment, recurrenceId }: AttendeeOptions,
) {
  const { targets } = yield* chosen(calendar, recurrenceId);
  const them = Array.head(
    Array.flatMap(targets, ({ component }) =>
      Array.map(
        Array.filter(component.attendee ?? [], ({ value }) =>
          Objects.isSameAddress(value, attendee),
        ),
        (found) => ({ component, found }),
      ),
    ),
  );
  if (Option.isNone(them)) {
    return yield* fail(`${attendee} is not an ATTENDEE`);
  }
  const { component, found } = them.value;
  return yield* messageOf(method, calendar, [
    {
      ...Objects.withAttendees(reference(component), [found]),
      ...Record.getSomes({
        comment: Option.map(Option.fromUndefinedOr(comment), (value) => [{ value }]),
      }),
    },
  ]);
});

/**
 * Asks the organizer for the latest version of an object (`REFRESH`), after
 * {@link apply} gives `NeedsRefresh`. An attendee sends it, and the organizer
 * answers with a {@link request}.
 *
 * @since 0.16.0
 */
export const refresh = (
  calendar: Model.VCalendar,
  options: AttendeeOptions,
): Effect.Effect<Model.VCalendar, Failure> => about("REFRESH", calendar, options);

/**
 * Proposes a change to the organizer (`COUNTER`): `proposal` is the object as
 * the attendee would like it, or only the occurrences to change. The organizer
 * answers with a new {@link request}, or with {@link declineCounter}.
 *
 * @since 0.16.0
 */
export const counter = Effect.fn("Itip.counter")(function* (
  proposal: Model.VCalendar,
): Effect.fn.Return<Model.VCalendar, Failure> {
  const components = yield* Objects.objectOf(proposal);
  yield* needOrganizer(components);
  return yield* messageOf("COUNTER", proposal, components);
});

/**
 * Tells an attendee that their {@link counter} is not taken
 * (`DECLINECOUNTER`). The organizer sends it.
 *
 * @since 0.16.0
 */
export const declineCounter = (
  calendar: Model.VCalendar,
  options: AttendeeOptions,
): Effect.Effect<Model.VCalendar, Failure> => about("DECLINECOUNTER", calendar, options);

// ---------------------------------------------------------------------------
// Applying messages
// ---------------------------------------------------------------------------

/**
 * What a message does to the stored object.
 *
 * - `Updated`: `calendar` is what to store now.
 * - `Outdated`: a later revision or answer is already there. Do nothing.
 * - `Unknown`: there is no stored object, or not that occurrence. Do nothing.
 * - `Uninvited`: an answer from someone who is not on the list. The organizer
 *   may add them.
 * - `NeedsRefresh`: an occurrence was added (`ADD`). Send a {@link refresh} to
 *   get the whole object.
 * - `Asked`: a `REFRESH`, `COUNTER` or `DECLINECOUNTER`, which changes nothing
 *   by itself. A person, or your program, decides what to do.
 *
 * @since 0.16.0
 */
export type Outcome =
  | { readonly _tag: "Updated"; readonly calendar: Model.VCalendar }
  | { readonly _tag: "Outdated" }
  | { readonly _tag: "Unknown" }
  | { readonly _tag: "Uninvited"; readonly attendee: string }
  | { readonly _tag: "NeedsRefresh" }
  | { readonly _tag: "Asked"; readonly method: "REFRESH" | "COUNTER" | "DECLINECOUNTER" };

/**
 * Makes and matches an {@link Outcome}.
 *
 * @since 0.16.0
 */
export const Outcome = /*#__PURE__*/ Data.taggedEnum<Outcome>();

/**
 * Whose calendar a message is for, and who sent it.
 *
 * @since 0.16.0
 */
export interface ApplyOptions {
  /** The object with the message's `UID`, if the user has one. */
  readonly stored?: Model.VCalendar;
  /** The user's own address. */
  readonly user: string;
  /**
   * The address that the message really came from, such as the `From` of an
   * email whose signature was checked. Anyone can write any `ORGANIZER` or
   * `ATTENDEE` in a message, so with `{ unverified: true }` a stranger can
   * cancel a meeting or answer for someone else.
   */
  readonly sender: string | { readonly unverified: true };
}

/** The attendee's own things that an update from the organizer does not have. */
const keepOwn = (
  incoming: Objects.Scheduled,
  previous: Option.Option<Objects.Scheduled>,
  user: string,
): Objects.Scheduled => {
  const received = withoutPrivate(incoming);
  if (Option.isNone(previous)) {
    return received;
  }
  const own = previous.value;
  const mine = Option.filter(
    Array.findFirst(own.attendee ?? [], ({ value }) => Objects.isSameAddress(value, user)),
    // A new revision asks again; another edit of the same one does not.
    (me) =>
      (own.sequence?.value ?? 0) === (incoming.sequence?.value ?? 0) &&
      Option.exists(Objects.parameterOf(me, "PARTSTAT"), (answer) => answer !== "NEEDS-ACTION"),
  );
  const answered = Option.getOrElse(
    Option.flatMap(mine, (me) =>
      Objects.changeAttendee(received, user, (them) =>
        Array.reduce(["PARTSTAT", "DELEGATED-TO"], them, (attendee, name) =>
          Objects.withParameter(attendee, name, Objects.parameterOf(me, name)),
        ),
      ),
    ),
    () => received,
  );
  return answered.component === "VJOURNAL" || own.component === "VJOURNAL"
    ? answered
    : { ...answered, ...(own.alarms !== undefined && { alarms: own.alarms }) };
};

const wholeOf = (own: ReadonlyArray<Objects.Keyed>) =>
  Array.findFirst(own, ({ key }) => key === Objects.wholeObject);

const addTimezones = (calendar: Model.VCalendar, message: Model.VCalendar): Model.VCalendar => {
  const received = message.timezones ?? [];
  const kept = Array.filter(
    calendar.timezones ?? [],
    ({ tzid }) => !Array.some(received, (zone) => zone.tzid?.value === tzid?.value),
  );
  const timezones = [...received, ...kept];
  return { ...calendar, ...(Array.isArrayNonEmpty(timezones) && { timezones }) };
};

/** An invitation or a published object: the later revision of each component. */
const applyRequest = (
  message: Model.VCalendar,
  received: ReadonlyArray<Objects.Keyed>,
  own: ReadonlyArray<Objects.Keyed>,
  { stored, user }: ApplyOptions,
): Outcome => {
  const whole = wholeOf(received);
  const accepted = Array.filter(received, ({ key, component }) =>
    Option.match(
      Array.findFirst(own, (each) => each.key === key),
      {
        onNone: () =>
          // One that a later revision of the whole object no longer has.
          !Option.exists(wholeOf(own), (each) => Objects.isNewer(each.component, component)),
        onSome: (each) => Objects.isNewer(component, each.component),
      },
    ),
  );
  if (Array.isReadonlyArrayEmpty(accepted)) {
    return Outcome.Outdated();
  }
  // The whole object names every occurrence that is different from it.
  const isReplaced = Option.exists(whole, ({ key }) =>
    Array.some(accepted, (each) => each.key === key),
  );
  const kept = Array.filter(
    own,
    ({ key, component }) =>
      !isReplaced ||
      Array.some(received, (each) => each.key === key) ||
      Option.exists(whole, (each) => Objects.isNewer(component, each.component)),
  );
  const { method: _method, ...base } = stored ?? Objects.withComponents(message, []);
  return Outcome.Updated({
    calendar: replace(
      addTimezones(base, message),
      kept,
      Array.map(accepted, ({ key, component }) => ({
        key,
        component: keepOwn(
          component,
          Option.map(
            Option.orElse(
              Array.findFirst(own, (each) => each.key === key),
              () => wholeOf(own),
            ),
            (each) => each.component,
          ),
          user,
        ),
      })),
    ),
  });
};

const cancelled = ({ key, component }: Objects.Keyed, by: Objects.Scheduled): Objects.Keyed => ({
  key,
  component: {
    ...component,
    status: { value: "CANCELLED" as const },
    ...(by.sequence !== undefined && { sequence: by.sequence }),
    ...(by.dtstamp !== undefined && { dtstamp: by.dtstamp }),
  },
});

const applyCancel = Effect.fn(function* (
  message: Model.VCalendar,
  received: ReadonlyArray<Objects.Keyed>,
  own: ReadonlyArray<Objects.Keyed>,
  stored: Model.VCalendar,
) {
  const whole = wholeOf(received);
  if (Option.isSome(whole)) {
    const { component: by } = whole.value;
    const changed = Array.filter(own, ({ component }) => Objects.isNewer(by, component));
    return Array.isReadonlyArrayEmpty(changed)
      ? Outcome.Outdated()
      : Outcome.Updated({
          calendar: replace(
            stored,
            own,
            Array.map(changed, (each) => cancelled(each, by)),
          ),
        });
  }
  const found = yield* Effect.forEach(
    received,
    ({ component }) =>
      Effect.map(Objects.targetOf(message, stored, own, component), (target) => ({
        target,
        component,
      })),
    { concurrency: 1 },
  );

  const targets = Array.getSomes(
    Array.map(found, ({ target, component }) =>
      Option.map(target, (each) => ({ each, by: component })),
    ),
  );
  const changed = Array.filter(targets, ({ each, by }) => Objects.isNewer(by, each.component));
  return Array.isReadonlyArrayNonEmpty(changed)
    ? Outcome.Updated({
        calendar: replace(
          stored,
          own,
          Array.map(changed, ({ each, by }) => cancelled(each, by)),
        ),
      })
    : Array.isReadonlyArrayNonEmpty(targets)
      ? Outcome.Outdated()
      : Outcome.Unknown();
});

/** One answer: the component it changes, or why it changes none. */
const applyAnswer = Effect.fn(function* (
  message: Model.VCalendar,
  answer: Objects.Scheduled,
  own: ReadonlyArray<Objects.Keyed>,
  stored: Model.VCalendar,
) {
  const [them, ...others] = answer.attendee ?? [];
  const partstat = Option.flatMap(Option.fromUndefinedOr(them), (attendee) =>
    Objects.parameterOf(attendee, "PARTSTAT"),
  );
  if (them === undefined || Option.isNone(partstat) || Array.isReadonlyArrayNonEmpty(others)) {
    return yield* fail("A REPLY has one ATTENDEE, with a PARTSTAT");
  }
  const target = yield* Objects.targetOf(message, stored, own, answer);

  if (Option.isNone(target)) {
    return Result.fail<Outcome>(Outcome.Unknown());
  }
  const { key, component } = target.value;
  const known = Array.findFirst(component.attendee ?? [], ({ value }) =>
    Objects.isSameAddress(value, them.value),
  );
  if (Option.isNone(known)) {
    return Result.fail<Outcome>(Outcome.Uninvited({ attendee: them.value }));
  }
  const at = String.toUpperCase(answer.dtstamp?.value ?? "");
  const isLate =
    (answer.sequence?.value ?? 0) < (component.sequence?.value ?? 0) ||
    Option.exists(Objects.parameterOf(known.value, answeredAt), (last) => at <= last);
  if (isLate) {
    return Result.fail<Outcome>(Outcome.Outdated());
  }
  const changed = Objects.changeAttendee(component, them.value, (attendee) =>
    Objects.withParameter(
      Objects.withParameter(
        Objects.withParameter(attendee, "PARTSTAT", partstat),
        "DELEGATED-TO",
        Objects.parameterOf(them, "DELEGATED-TO"),
      ),
      answeredAt,
      Option.liftPredicate(at, String.isNonEmpty),
    ),
  );
  return Result.succeed<Objects.Keyed>({
    key,
    component: Option.getOrElse(changed, () => component),
  });
});

const applyReply = Effect.fn(function* (
  message: Model.VCalendar,
  received: ReadonlyArray<Objects.Keyed>,
  own: ReadonlyArray<Objects.Keyed>,
  stored: Model.VCalendar,
) {
  const answers = yield* Effect.forEach(
    received,
    ({ component }) => applyAnswer(message, component, own, stored),
    { concurrency: 1 },
  );

  const [changed, refused] = Array.partition(answers, (answer) => answer);
  return Array.isReadonlyArrayNonEmpty(changed)
    ? Outcome.Updated({ calendar: replace(stored, own, changed) })
    : Option.getOrElse(Array.head(refused), () => Outcome.Unknown());
});

/** Checks that the organizer is the one of the stored object, and sent the message. */
const checkOrganizer = (
  received: ReadonlyArray<Objects.Keyed>,
  own: ReadonlyArray<Objects.Keyed>,
  { sender }: ApplyOptions,
) =>
  Effect.gen(function* () {
    const organizers = Array.map(
      [...received, ...own],
      ({ component }) => component.organizer?.value,
    );
    const [organizer] = organizers;
    if (organizer === undefined) {
      return yield* fail("The message has no ORGANIZER");
    }
    if (
      !Array.every(
        organizers,
        (each) => each !== undefined && Objects.isSameAddress(each, organizer),
      )
    ) {
      return yield* fail("The message is not from the ORGANIZER of the object");
    }

    return Predicate.isString(sender) && !Objects.isSameAddress(sender, organizer)
      ? yield* fail(`The message is from ${sender}, not from its ORGANIZER ${organizer}`)
      : yield* Effect.void;
  });

/** Checks that an attendee sent the message, to the organizer. */
const checkAttendee = (
  received: ReadonlyArray<Objects.Keyed>,
  own: ReadonlyArray<Objects.Keyed>,
  { sender, user }: ApplyOptions,
) =>
  Effect.gen(function* () {
    const isMine = Array.every(
      own,
      ({ component }) =>
        component.organizer !== undefined && Objects.isSameAddress(component.organizer.value, user),
    );
    if (!isMine) {
      return yield* fail(`${user} is not the ORGANIZER, who alone gets answers`);
    }

    const isTheirs =
      !Predicate.isString(sender) ||
      Array.every(received, ({ component }) =>
        Array.some(component.attendee ?? [], ({ value }) => Objects.isSameAddress(value, sender)),
      );
    return isTheirs
      ? yield* Effect.void
      : yield* fail(`The message is from ${sender}, who is not its ATTENDEE`);
  });

/**
 * Applies a received message to the user's stored object: an invitation, a
 * change or a cancellation from the organizer, or an attendee's answer. An
 * older message never replaces a newer one, in whatever order they come.
 *
 * It fails when the message is not from the person who may send it: from the
 * object's organizer, or for an answer from that attendee. That is only worth
 * something if `sender` is.
 *
 * An invitation does not bring its alarms, and the user's own alarms stay. The
 * user's answer stays too, unless the organizer raised the `sequence`, which
 * asks again. Something cancelled stays in the calendar, with the status
 * `CANCELLED`.
 *
 * @example
 * ```ts
 * import { Itip, type Model } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const receive = (
 *   message: Model.VCalendar,
 *   stored: Model.VCalendar,
 *   save: (calendar: Model.VCalendar) => Effect.Effect<void>,
 * ) =>
 *   Itip.apply(message, { stored, user: "me@example.com", sender: "boss@example.com" }).pipe(
 *     Effect.flatMap((outcome) =>
 *       Itip.Outcome.$is("Updated")(outcome) ? save(outcome.calendar) : Effect.void,
 *     ),
 *   )
 * ```
 *
 * @since 0.16.0
 */
export const apply = Effect.fn("Itip.apply")(function* (
  message: Model.VCalendar,
  options: ApplyOptions,
): Effect.fn.Return<Outcome, Failure> {
  const { stored } = options;
  const method: string = String.toUpperCase(message.method?.value ?? "");
  const components = yield* Objects.objectOf(message);
  const received = yield* Objects.keyed(message, components);
  const mine = stored === undefined ? [] : yield* Objects.objectOf(stored);
  const [{ component: kind, uid }] = components;
  if (Array.some(mine, (each) => each.uid?.value !== uid?.value || each.component !== kind)) {
    return yield* fail("The message is about another object than the stored one");
  }
  const own = stored === undefined ? [] : yield* Objects.keyed(stored, mine);
  const isAnswer = method === "REPLY" || method === "REFRESH" || method === "COUNTER";
  yield* (isAnswer ? checkAttendee : checkOrganizer)(received, own, options);
  if (method === "REQUEST" || method === "PUBLISH") {
    return applyRequest(message, received, own, options);
  }
  if (stored === undefined) {
    return Outcome.Unknown();
  }
  return yield* Match.value(method).pipe(
    Match.when("CANCEL", () => applyCancel(message, received, own, stored)),
    Match.when("REPLY", () => applyReply(message, received, own, stored)),
    Match.when("ADD", () => Effect.succeed(Outcome.NeedsRefresh())),
    Match.whenOr("REFRESH", "COUNTER", "DECLINECOUNTER", (asked) =>
      Effect.succeed(Outcome.Asked({ method: asked })),
    ),
    Match.orElse(() => fail(`"${method}" is not a METHOD of iTIP`)),
  );
});

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

/**
 * A message as a part of an email (iMIP, RFC 6047): send `body` with this
 * `contentType`, next to a text that people can read.
 *
 * @since 0.16.0
 */
export interface MimePart {
  readonly contentType: string;
  readonly body: string;
}

/**
 * Writes a message as a part of an email.
 *
 * @since 0.16.0
 */
export const toMime = Effect.fn("Itip.toMime")(function* (
  message: Model.VCalendar,
): Effect.fn.Return<MimePart, Objects.ItipError | EncodeError> {
  const [{ component }] = yield* Objects.objectOf(message);

  const method = message.method?.value ?? "";
  // It goes into a header, where a line break would start another.
  return /^[A-Za-z]+$/.test(method)
    ? {
        contentType: `text/calendar; charset=utf-8; method=${String.toUpperCase(method)}; component=${component}`,
        body: yield* encode(message),
      }
    : yield* fail("The calendar has no METHOD, so it is not a message");
});
