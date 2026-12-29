/**
 * Older vCard versions: rewrites the content lines of a vCard 3.0 (RFC 2426)
 * or 2.1 card as the vCard 4.0 (RFC 6350) lines that say the same, for the 4.0
 * reader, and the lines of the 4.0 writer as vCard 3.0 ones.
 *
 * A line with no equivalent, or whose value cannot be decoded, is left as it
 * was, so nothing is lost.
 */

import * as Ascii from "@thomasfosterau/effect-parse/Ascii";
import * as Compiler from "@thomasfosterau/effect-parse/Compiler";
import * as Parser from "@thomasfosterau/effect-parse/Parser";
import * as Token from "@thomasfosterau/effect-parse/Token";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as P from "effect/Predicate";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import * as ContentLine from "../ContentLine.ts";

/** The vCard versions this module reads. */
export type LegacyVersion = "2.1" | "3.0";

type Line = ContentLine.ContentLine;

type Parameters = ReadonlyArray<ContentLine.Parameter>;

/** The parsed value, when the whole of `text` matches. */
const matching =
  <A, E>(parser: Parser.Parser<A, E>) =>
  (text: string): Option.Option<A> =>
    Result.getSuccess(Parser.parse(parser, text));

// ---------------------------------------------------------------------------
// Unfolding
// ---------------------------------------------------------------------------

/** A `CR` that does not start a `CRLF`: kept as content. */
const loneCr = /*#__PURE__*/ Parser.terminated(
  /*#__PURE__*/ Token.literal("\r"),
  /*#__PURE__*/ Parser.not(/*#__PURE__*/ Token.literal("\n")),
);

/** Everything up to the end of a line. */
const lineText = /*#__PURE__*/ Parser.repeat(
  /*#__PURE__*/ Parser.alt(/*#__PURE__*/ Token.takeTill("\r\n", { min: 1 }), loneCr),
);

/** The start of a line, up to its value, when it says `QUOTED-PRINTABLE`. */
const quotedPrintableHead = /*#__PURE__*/ Parser.filter(
  /*#__PURE__*/ Token.takeTill(":\r\n", { min: 1 }),
  (head) => Str.includes("QUOTED-PRINTABLE")(Str.toUpperCase(head)),
);

const softBreak = /*#__PURE__*/ Parser.as(
  /*#__PURE__*/ Parser.seq(/*#__PURE__*/ Token.literal("="), Ascii.lineEnding),
  "",
);

/**
 * How a quoted-printable value breaks over lines: `=` at a line's end. After
 * one, vCard 2.1 reads white space as text. vCard 3.0 folds every line, so
 * there it is a fold that happens to follow an `=`.
 */
const softBreaks: Readonly<Record<LegacyVersion, Parser.Parser<string>>> = {
  "2.1": softBreak,
  "3.0": /*#__PURE__*/ Parser.terminated(
    softBreak,
    /*#__PURE__*/ Parser.not(/*#__PURE__*/ Token.oneOf(" \t")),
  ),
};

/** A quoted-printable line, its soft line breaks and folds removed. */
const quotedPrintableLine = (version: LegacyVersion) =>
  Parser.map(
    Parser.seq(
      quotedPrintableHead,
      Parser.fold(
        Parser.alt(
          Token.takeTill("=\r\n", { min: 1 }),
          softBreaks[version],
          Token.literal("="),
          Parser.as(Parser.seq(Ascii.lineEnding, Token.oneOf(" \t")), ""),
          loneCr,
        ),
        { init: () => "", f: (text: string, chunk: string) => text + chunk },
      ),
    ),
    ([head, rest]) => Arr.of(head + rest),
  );

/** Any other line with its folds, unfolded; nothing for an empty line. */
const foldedLine = /*#__PURE__*/ Parser.map(
  /*#__PURE__*/ Parser.taken(
    /*#__PURE__*/ Parser.seq(
      lineText,
      /*#__PURE__*/ Parser.repeat(
        /*#__PURE__*/ Parser.seq(
          /*#__PURE__*/ Parser.repeat(Ascii.lineEnding, { min: 1 }),
          /*#__PURE__*/ Token.oneOf(" \t"),
          lineText,
        ),
      ),
    ),
  ),
  (text) => Arr.map(ContentLine.unfold(text), (line) => line.text),
);

const unfoldedLines = (version: LegacyVersion) =>
  Compiler.jit(
    Parser.separated(
      Parser.struct({
        offset: Parser.location,
        texts: Parser.alt(quotedPrintableLine(version), foldedLine),
      }),
      Ascii.lineEnding,
    ),
  );

const unfoldedLinesOf = {
  "2.1": /*#__PURE__*/ unfoldedLines("2.1"),
  "3.0": /*#__PURE__*/ unfoldedLines("3.0"),
};

/** `ContentLine.unfold`, joining the lines of a quoted-printable value too. */
export const unfold = (
  version: LegacyVersion,
  text: string,
): ReadonlyArray<ContentLine.UnfoldedLine> =>
  Result.match(Parser.parse(unfoldedLinesOf[version], text), {
    onFailure: () => ContentLine.unfold(text),
    onSuccess: Arr.flatMap(({ offset, texts }) =>
      Arr.map(texts, (line) => ({ text: line, offset })),
    ),
  });

// ---------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------

/** What a parameter written without a name (`TEL;HOME:`) is the value of; `TYPE` otherwise. */
const bareParameters: R.ReadonlyRecord<string, string> = {
  "7BIT": "ENCODING",
  "8BIT": "ENCODING",
  B: "ENCODING",
  BASE64: "ENCODING",
  "QUOTED-PRINTABLE": "ENCODING",
  INLINE: "VALUE",
  URL: "VALUE",
};

const nameBare = (parameter: ContentLine.Parameter): ContentLine.Parameter =>
  Arr.isReadonlyArrayNonEmpty(parameter.values)
    ? parameter
    : {
        name: Option.getOrElse(R.get(bareParameters, parameter.name), () => "TYPE"),
        values: [parameter.name],
      };

/** A parameter's values, upper-cased. */
const upperValues = (parameters: Parameters, name: string): ReadonlyArray<string> =>
  Arr.flatMap(parameters, (parameter) =>
    parameter.name === name ? Arr.map(parameter.values, Str.toUpperCase) : [],
  );

const without = (parameters: Parameters, ...names: ReadonlyArray<string>): Parameters =>
  Arr.filter(parameters, ({ name }) => !Arr.contains(names, name));

const withParameter = (line: Line, name: string, value: string): Line => ({
  ...line,
  parameters: [...line.parameters, { name, values: [value] }],
});

const isPreferred = (type: string): boolean => Str.toUpperCase(type) === "PREF";

/** The `TYPE` values, as written. */
const typesOf = ({ parameters }: Line): ReadonlyArray<string> =>
  Arr.flatMap(parameters, ({ name, values }) =>
    name === "TYPE" ? Arr.flatMap(values, (value) => Arr.map(Str.split(value, ","), Str.trim)) : [],
  );

const withTypes = (line: Line, types: ReadonlyArray<string>): Line => ({
  ...line,
  parameters: [
    ...(Arr.isReadonlyArrayNonEmpty(types) ? [{ name: "TYPE", values: types }] : []),
    ...without(line.parameters, "TYPE"),
  ],
});

/** One `TYPE` parameter, with `TYPE=PREF` as `PREF=1`. */
const normaliseTypes = (line: Line): Line => {
  const types = typesOf(line);
  const typed = withTypes(line, Arr.filter(types, P.not(isPreferred)));
  return Arr.some(types, isPreferred) && !Arr.some(line.parameters, ({ name }) => name === "PREF")
    ? withParameter(typed, "PREF", "1")
    : typed;
};

/** `VALUE` types with another name in vCard 4.0, or that are its default. */
const valueTypes: R.ReadonlyRecord<string, ReadonlyArray<string>> = {
  URL: ["uri"],
  INLINE: [],
  DATE: [],
  "DATE-TIME": [],
  "PHONE-NUMBER": [],
};

const normaliseValueType = (parameter: ContentLine.Parameter): Parameters =>
  parameter.name === "VALUE"
    ? Arr.map(
        Arr.flatMap(parameter.values, (value) =>
          Option.getOrElse(R.get(valueTypes, Str.toUpperCase(value)), () => [value]),
        ),
        (value) => ({ name: "VALUE", values: [value] }),
      )
    : [parameter];

// ---------------------------------------------------------------------------
// Encoded values
// ---------------------------------------------------------------------------

/** How a charset turns text and `=XX` octets into a string. */
interface Charset {
  readonly text: (text: string) => string;
  readonly octet: (hex: string) => string;
  readonly decode: (encoded: string) => string;
}

const utf8: Charset = {
  text: encodeURIComponent,
  octet: (hex) => `%${hex}`,
  decode: decodeURIComponent,
};

const latin1: Charset = {
  text: (text) => text,
  octet: (hex) => String.fromCharCode(Number.parseInt(hex, 16)),
  decode: (text) => text,
};

const charsets: R.ReadonlyRecord<string, Charset> = {
  "UTF-8": utf8,
  UTF8: utf8,
  "US-ASCII": utf8,
  ASCII: utf8,
  "ISO-8859-1": latin1,
};

const quotedPrintable = ({ text, octet }: Charset) =>
  Parser.allConsuming(
    Parser.fold(
      Parser.alt(
        Parser.map(Token.takeTill("=", { min: 1 }), text),
        Parser.map(
          Parser.preceded(
            Token.literal("="),
            Token.takeWhile(Ascii.isHexDigit, { min: 2, max: 2 }),
          ),
          octet,
        ),
      ),
      { init: () => "", f: (all: string, chunk: string) => all + chunk },
    ),
  );

/** A quoted-printable value, or nothing when it is malformed or in a charset not known here. */
const decodeQuotedPrintable = (value: string, charsetName: string): Option.Option<string> =>
  Option.flatMap(R.get(charsets, charsetName), (charset) =>
    Option.flatten(
      Result.getSuccess(
        Result.try(() => Option.map(matching(quotedPrintable(charset))(value), charset.decode)),
      ),
    ),
  );

const isBase64 = (parameters: Parameters): boolean =>
  Arr.some(upperValues(parameters, "ENCODING"), (value) => value === "B" || value === "BASE64");

/** The properties that hold a file, and the media type its `TYPE` belongs to. */
const media: R.ReadonlyRecord<string, string> = {
  PHOTO: "image",
  LOGO: "image",
  SOUND: "audio",
  KEY: "application",
};

const keyTypes: R.ReadonlyRecord<string, string> = {
  PGP: "application/pgp-keys",
  X509: "application/pkix-cert",
};

const mediaType = (top: string, type: string): string =>
  Option.getOrElse(R.get(keyTypes, Str.toUpperCase(type)), () =>
    Str.includes("/")(type) ? Str.toLowerCase(type) : `${top}/${Str.toLowerCase(type)}`,
  );

const isPlace = (type: string): boolean => Arr.contains(["HOME", "WORK"], Str.toUpperCase(type));

/**
 * A `PHOTO`, `LOGO`, `SOUND` or `KEY`: inline data becomes a `data:` URI, and
 * the format that `TYPE` gives a linked file its `MEDIATYPE`.
 */
const normaliseMedia = (line: Line): Line =>
  Option.match(R.get(media, line.name), {
    onNone: () => line,
    onSome: (top) => {
      const [places, formats] = Arr.partition(typesOf(line), (type) =>
        isPlace(type) ? Result.succeed(type) : Result.fail(type),
      );
      const format = Option.map(Arr.head(formats), (type) => mediaType(top, type));
      const typed = withTypes(line, [...Arr.drop(formats, 1), ...places]);
      return isBase64(line.parameters)
        ? {
            ...typed,
            parameters: without(typed.parameters, "ENCODING", "VALUE", "CHARSET"),
            value: `data:${Option.getOrElse(format, () => "application/octet-stream")};base64,${line.value.replace(/\s+/g, "")}`,
          }
        : Arr.contains(upperValues(line.parameters, "VALUE"), "URI") && Option.isSome(format)
          ? withParameter(typed, "MEDIATYPE", format.value)
          : line;
    },
  });

/** Properties whose value is TEXT, or is made of it. */
const textProperties = [
  "FN",
  "N",
  "ADR",
  "LABEL",
  "EMAIL",
  "TITLE",
  "ROLE",
  "ORG",
  "NOTE",
  "PRODID",
];

const escapeNewlines = (value: string): string => value.replace(/\r\n|\r|\n/g, "\\n");

/**
 * A decoded value as vCard 4.0 writes it. vCard 2.1 has one escape, `\;`, so
 * its other backslashes and its commas are text.
 */
const escapeValue = (version: LegacyVersion, name: string, value: string): string =>
  escapeNewlines(
    version === "2.1" && Arr.contains(textProperties, name)
      ? value.replace(/\\(?!;)/g, "\\\\").replace(/,/g, "\\,")
      : value,
  );

/** The line without `ENCODING` and `CHARSET`; as it was when its value cannot be decoded. */
const decodeLine =
  (version: LegacyVersion) =>
  (line: Line): Line => {
    const { name, parameters, value } = line;
    const plain = (decoded: string): Line => ({
      ...line,
      parameters: without(parameters, "ENCODING", "CHARSET"),
      value: escapeValue(version, name, decoded),
    });
    return isBase64(parameters)
      ? line
      : Arr.contains(upperValues(parameters, "ENCODING"), "QUOTED-PRINTABLE")
        ? Option.match(
            decodeQuotedPrintable(
              value,
              Option.getOrElse(Arr.head(upperValues(parameters, "CHARSET")), () => "UTF-8"),
            ),
            { onNone: () => line, onSome: plain },
          )
        : plain(value);
  };

// ---------------------------------------------------------------------------
// Values that changed their format
// ---------------------------------------------------------------------------

const twoDigits = /*#__PURE__*/ Token.takeWhile(Ascii.isDigit, { min: 2, max: 2 });

const optionalText = (parser: Parser.Parser<string>): Parser.Parser<string> =>
  Parser.map(
    Parser.opt(parser),
    Option.getOrElse(() => ""),
  );

const colon = /*#__PURE__*/ Parser.opt(/*#__PURE__*/ Token.literal(":"));

const concatenated = (...parts: ReadonlyArray<Parser.Parser<string>>): Parser.Parser<string> =>
  Arr.reduce(parts, Parser.succeed(""), (all: Parser.Parser<string>, part) =>
    Parser.zipWith(all, part, (start, end) => start + end),
  );

/** A UTC offset, without its colon. */
const offset = /*#__PURE__*/ concatenated(
  /*#__PURE__*/ Token.oneOf("+-"),
  twoDigits,
  /*#__PURE__*/ optionalText(/*#__PURE__*/ Parser.preceded(colon, twoDigits)),
);

/** `1996-04-15` or `1995-10-31T22:27:10Z`, without its separators and any fraction of a second. */
const extendedDate = /*#__PURE__*/ matching(
  /*#__PURE__*/ Parser.allConsuming(
    /*#__PURE__*/ concatenated(
      twoDigits,
      twoDigits,
      /*#__PURE__*/ Parser.preceded(/*#__PURE__*/ Token.literal("-"), twoDigits),
      /*#__PURE__*/ Parser.preceded(/*#__PURE__*/ Token.literal("-"), twoDigits),
      /*#__PURE__*/ optionalText(
        /*#__PURE__*/ concatenated(
          /*#__PURE__*/ Token.literal("T"),
          twoDigits,
          /*#__PURE__*/ Parser.preceded(colon, twoDigits),
          /*#__PURE__*/ Parser.preceded(colon, twoDigits),
          /*#__PURE__*/ Parser.as(
            /*#__PURE__*/ Parser.opt(
              /*#__PURE__*/ Parser.seq(
                /*#__PURE__*/ Token.oneOf(".,"),
                /*#__PURE__*/ Token.takeWhile(Ascii.isDigit, { min: 1 }),
              ),
            ),
            "",
          ),
          /*#__PURE__*/ optionalText(
            /*#__PURE__*/ Parser.alt(/*#__PURE__*/ Token.literal("Z"), offset),
          ),
        ),
      ),
    ),
  ),
);

const utcOffset = /*#__PURE__*/ matching(/*#__PURE__*/ Parser.allConsuming(offset));

const number = /*#__PURE__*/ Parser.taken(Ascii.float);

const coordinates = /*#__PURE__*/ matching(
  /*#__PURE__*/ Parser.allConsuming(
    /*#__PURE__*/ Parser.map(
      /*#__PURE__*/ Parser.separatedPair(number, /*#__PURE__*/ Token.literal(";"), number),
      ([latitude, longitude]) => `geo:${latitude},${longitude}`,
    ),
  ),
);

/** A URI, by its scheme. */
const uri = /*#__PURE__*/ matching(
  /*#__PURE__*/ Parser.seq(
    /*#__PURE__*/ Token.takeWhile(Ascii.isAlpha, { min: 1 }),
    /*#__PURE__*/ Token.takeTill(": "),
    /*#__PURE__*/ Token.literal(":"),
    Token.rest,
  ),
);

const reformat =
  (parse: (value: string) => Option.Option<string>) =>
  (line: Line): Line => ({ ...line, value: Option.getOrElse(parse(line.value), () => line.value) });

const hasValueType = (line: Line): boolean =>
  Arr.some(line.parameters, ({ name }) => name === "VALUE");

/** What Apple gives the year that a birthday has in 3.0, but does not mean. */
const omitYear = "X-APPLE-OMIT-YEAR";

/** `16040502` as `--0502`, when a parameter says that nobody was born in 1604. */
const withoutOmittedYear = (line: Line): Line =>
  Option.isSome(basicDate(line.value.slice(0, 8))) &&
  Arr.contains(parameterValues(line, omitYear), line.value.slice(0, 4))
    ? { ...withoutParameters(line, omitYear), value: `--${line.value.slice(4)}` }
    : line;

const formats: R.ReadonlyRecord<string, (line: Line) => Line> = {
  BDAY: (line) => withoutOmittedYear(reformat(extendedDate)(line)),
  REV: /*#__PURE__*/ reformat(extendedDate),
  GEO: /*#__PURE__*/ reformat(coordinates),
  TZ: (line) =>
    Option.match(hasValueType(line) ? Option.none() : utcOffset(line.value), {
      onNone: () => line,
      onSome: (value) => withParameter({ ...line, value }, "VALUE", "utc-offset"),
    }),
  UID: (line) =>
    hasValueType(line) || Option.isSome(uri(line.value))
      ? line
      : withParameter(line, "VALUE", "text"),
  AGENT: (line) =>
    Arr.contains(upperValues(line.parameters, "VALUE"), "URI")
      ? withTypes({ ...line, name: "RELATED" }, [...typesOf(line), "agent"])
      : line,
};

const reformatLine = (line: Line): Line =>
  Option.match(R.get(formats, line.name), {
    onNone: () => line,
    onSome: (format) => format(line),
  });

// ---------------------------------------------------------------------------
// Properties that became parameters
// ---------------------------------------------------------------------------

/**
 * Turns each `name` line into a `parameter` of the first line that `accepts`
 * it and does not have that parameter; a line that none accepts stays.
 */
const asParameter =
  (name: string, parameter: string, accepts: (line: Line, source: Line) => boolean) =>
  (lines: ReadonlyArray<Line>): ReadonlyArray<Line> => {
    const [sources, others] = Arr.partition(lines, (line) =>
      line.name === name ? Result.succeed(line) : Result.fail(line),
    );
    return Arr.reduce(sources, others, (target: ReadonlyArray<Line>, source) =>
      Option.getOrElse(
        Option.flatMap(
          Arr.findFirstIndex(
            target,
            (line) =>
              accepts(line, source) && Option.isNone(ContentLine.getParameter(line, parameter)),
          ),
          (index) =>
            Arr.modify(target, index, (line) =>
              withParameter(line, parameter, ContentLine.unescapeText(source.value)),
            ),
        ),
        () => Arr.append(target, source),
      ),
    );
  };

const typeKey = (line: Line): string =>
  Arr.join(Arr.sort(Arr.map(typesOf(line), Str.toUpperCase), Order.String), ",");

const labels = /*#__PURE__*/ asParameter(
  "LABEL",
  "LABEL",
  (line, label) =>
    line.name === "ADR" && line.group === label.group && typeKey(line) === typeKey(label),
);

const sortStrings = /*#__PURE__*/ asParameter("SORT-STRING", "SORT-AS", ({ name }) => name === "N");

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

const spaced = (values: ReadonlyArray<string>): string =>
  Arr.join(Arr.filter(Arr.map(values, Str.trim), Str.isNonEmpty), " ");

/** The name an `N` value (family; given; additional; prefixes; suffixes) reads as. */
const fullName = ([
  family = "",
  given = "",
  additional = "",
  prefixes = "",
  suffixes = "",
]: ReadonlyArray<string>): string => spaced([prefixes, given, additional, family, suffixes]);

/** An `FN` made from `N`, or else from `ORG`: vCard 2.1 does not require `FN`. */
const withFormattedName = (lines: ReadonlyArray<Line>): ReadonlyArray<Line> => {
  const valueOf = (name: string, read: (components: ReadonlyArray<string>) => string) =>
    Option.filter(
      Option.map(
        Arr.findFirst(lines, (line) => line.name === name),
        ({ value }) => read(ContentLine.splitValue(value, ";")),
      ),
      Str.isNonEmpty,
    );
  return Arr.some(lines, ({ name }) => name === "FN")
    ? lines
    : [
        ...lines,
        ...Arr.fromOption(
          Option.map(
            Option.orElse(valueOf("N", fullName), () => valueOf("ORG", spaced)),
            (value): Line => ({ name: "FN", parameters: [], value }),
          ),
        ),
      ];
};

/** The vCard 4.0 lines that say what a card's lines, its `BEGIN` and `END` left out, say. */
export const toVersion4 = (
  version: LegacyVersion,
  lines: ReadonlyArray<Line>,
): ReadonlyArray<Line> =>
  withFormattedName(
    sortStrings(
      labels(
        Arr.map(lines, (line) =>
          line.name === "VERSION"
            ? { ...line, value: "4.0" }
            : reformatLine(
                normaliseMedia(
                  normaliseTypes(
                    decodeLine(version)({
                      ...line,
                      parameters: Arr.flatMap(line.parameters, (parameter) =>
                        normaliseValueType(nameBare(parameter)),
                      ),
                    }),
                  ),
                ),
              ),
        ),
      ),
    ),
  );

// ---------------------------------------------------------------------------
// Writing vCard 3.0
// ---------------------------------------------------------------------------

const parameterValues = (line: Line, name: string): ReadonlyArray<string> =>
  Option.getOrElse(ContentLine.getParameter(line, name), () => []);

const withoutParameters = (line: Line, ...names: ReadonlyArray<string>): Line => ({
  ...line,
  parameters: without(line.parameters, ...names),
});

/** The `TYPE` that stands for a media type; none for data of an unknown type. */
const typeOfMedia = (top: string, type: string): ReadonlyArray<string> =>
  type === "" || type === "application/octet-stream"
    ? []
    : [
        Option.getOrElse(
          R.findFirst(keyTypes, (known) => known === type).pipe(Option.map(([key]) => key)),
          () =>
            Str.startsWith(`${top}/`)(type) ? Str.toUpperCase(type.slice(top.length + 1)) : type,
        ),
      ];

/** The media type and the data of a base64 `data:` URI. */
const inlineData = /*#__PURE__*/ matching(
  /*#__PURE__*/ Parser.seq(
    /*#__PURE__*/ Parser.preceded(
      /*#__PURE__*/ Token.literal("data:"),
      /*#__PURE__*/ Token.takeTill(";,"),
    ),
    /*#__PURE__*/ Parser.preceded(/*#__PURE__*/ Token.literal(";base64,"), Token.rest),
  ),
);

const media3 =
  (top: string) =>
  (line: Line): Line => {
    const typed = (types: ReadonlyArray<string>): Line =>
      withTypes(withoutParameters(line, "MEDIATYPE", "VALUE"), [...types, ...typesOf(line)]);
    return Option.match(inlineData(line.value), {
      onSome: ([type, value]) =>
        withParameter({ ...typed(typeOfMedia(top, type)), value }, "ENCODING", "b"),
      onNone: () =>
        isBase64(line.parameters)
          ? withoutParameters(line, "VALUE")
          : Arr.contains(upperValues(line.parameters, "VALUE"), "TEXT")
            ? line
            : withParameter(
                typed(
                  Arr.flatMap(parameterValues(line, "MEDIATYPE"), (type) => typeOfMedia(top, type)),
                ),
                "VALUE",
                "uri",
              ),
    });
  };

const geoUri = /*#__PURE__*/ matching(
  /*#__PURE__*/ Parser.allConsuming(
    /*#__PURE__*/ Parser.map(
      /*#__PURE__*/ Parser.preceded(
        /*#__PURE__*/ Token.literal("geo:"),
        /*#__PURE__*/ Parser.separatedPair(number, /*#__PURE__*/ Token.literal(","), number),
      ),
      ([latitude, longitude]) => `${latitude};${longitude}`,
    ),
  ),
);

/** A `tel:` URI that is only a number. */
const telUri = /*#__PURE__*/ matching(
  /*#__PURE__*/ Parser.allConsuming(
    /*#__PURE__*/ Parser.preceded(
      /*#__PURE__*/ Token.literal("tel:"),
      /*#__PURE__*/ Token.takeTill(";", { min: 1 }),
    ),
  ),
);

/** `19960415` as `1996-04-15`, the form vCard 3.0 readers expect. */
const basicDate = /*#__PURE__*/ matching(
  /*#__PURE__*/ Parser.allConsuming(
    /*#__PURE__*/ Parser.map(
      /*#__PURE__*/ Parser.seq(twoDigits, twoDigits, twoDigits, twoDigits),
      ([century, year, month, day]) => `${century}${year}-${month}-${day}`,
    ),
  ),
);

/** `--0502` as `1604-05-02`: 3.0 requires a year, and Apple picks that leap year. */
const birthdayWithoutYear = /*#__PURE__*/ matching(
  /*#__PURE__*/ Parser.allConsuming(
    /*#__PURE__*/ Parser.map(
      /*#__PURE__*/ Parser.preceded(
        /*#__PURE__*/ Token.literal("--"),
        /*#__PURE__*/ Parser.seq(twoDigits, twoDigits),
      ),
      ([month, day]) => `1604-${month}-${day}`,
    ),
  ),
);

/** `-0500` as `-05:00`. */
const basicOffset = /*#__PURE__*/ matching(
  /*#__PURE__*/ Parser.allConsuming(
    /*#__PURE__*/ Parser.map(
      /*#__PURE__*/ Parser.seq(
        /*#__PURE__*/ Token.oneOf("+-"),
        twoDigits,
        /*#__PURE__*/ Parser.preceded(colon, /*#__PURE__*/ Parser.opt(twoDigits)),
      ),
      ([sign, hours, minutes]) => `${sign}${hours}:${Option.getOrElse(minutes, () => "00")}`,
    ),
  ),
);

/** The line with the value `parse` gives and no `VALUE`, or `otherwise` when it gives none. */
const plainValue =
  (parse: (value: string) => Option.Option<string>, otherwise: (line: Line) => Line) =>
  (line: Line): Line =>
    Option.match(parse(line.value), {
      onNone: () => otherwise(line),
      onSome: (value) => ({ ...withoutParameters(line, "VALUE"), value }),
    });

const unchanged = (line: Line): Line => line;

const formats3: R.ReadonlyRecord<string, (line: Line) => Line> = {
  ...R.map(media, media3),
  BDAY: /*#__PURE__*/ plainValue(basicDate, (line) =>
    Option.match(birthdayWithoutYear(line.value), {
      onNone: () => line,
      onSome: (value) =>
        withParameter({ ...withoutParameters(line, "VALUE"), value }, omitYear, "1604"),
    }),
  ),
  GEO: /*#__PURE__*/ plainValue(geoUri, unchanged),
  TEL: /*#__PURE__*/ plainValue(telUri, unchanged),
  TZ: /*#__PURE__*/ plainValue(basicOffset, (line) =>
    hasValueType(line) ? line : withParameter(line, "VALUE", "text"),
  ),
  UID: (line) =>
    Arr.contains(upperValues(line.parameters, "VALUE"), "TEXT")
      ? withoutParameters(line, "VALUE")
      : line,
  RELATED: (line) => {
    const [agents, types] = Arr.partition(typesOf(line), (type) =>
      Str.toUpperCase(type) === "AGENT" ? Result.succeed(type) : Result.fail(type),
    );
    return Arr.isReadonlyArrayNonEmpty(agents) &&
      !Arr.contains(upperValues(line.parameters, "VALUE"), "TEXT")
      ? withParameter(
          withoutParameters(withTypes({ ...line, name: "AGENT" }, types), "VALUE"),
          "VALUE",
          "uri",
        )
      : line;
  },
};

/** A line's `PREF`, when it is a number. */
const preferenceOf = (line: Line): Option.Option<number> =>
  Option.flatMap(Arr.head(parameterValues(line, "PREF")), preferenceNumber);

const preferenceNumber = /*#__PURE__*/ matching(/*#__PURE__*/ Parser.allConsuming(Ascii.decUint));

/**
 * `PREF` as `TYPE=pref`, which has no degrees: only the most preferred lines
 * of a property get it.
 */
const flagPreferred = (lines: ReadonlyArray<Line>): ReadonlyArray<Line> => {
  const best = R.map(
    Arr.groupBy(lines, ({ name }) => name),
    (same) =>
      Arr.reduce(Arr.getSomes(Arr.map(same, preferenceOf)), Infinity, (a, b) => Math.min(a, b)),
  );
  return Arr.map(lines, (line) =>
    Option.match(preferenceOf(line), {
      onNone: () => line,
      onSome: (preference) => {
        const plain = withoutParameters(line, "PREF");
        return preference === best[line.name]
          ? withTypes(plain, [...typesOf(plain), "pref"])
          : plain;
      },
    }),
  );
};

/** The line, then the line its `parameter` becomes, which `build` starts. */
const splitParameter = (
  line: Line,
  parameter: string,
  build: (value: string) => Line,
): ReadonlyArray<Line> => {
  const values = parameterValues(line, parameter);
  return Arr.isReadonlyArrayNonEmpty(values)
    ? [withoutParameters(line, parameter), build(ContentLine.escapeText(Arr.join(values, ",")))]
    : [line];
};

const splitParameters = (line: Line): ReadonlyArray<Line> =>
  line.name === "ADR"
    ? splitParameter(line, "LABEL", (value) =>
        withTypes({ ...line, name: "LABEL", parameters: [], value }, typesOf(line)),
      )
    : line.name === "N"
      ? splitParameter(line, "SORT-AS", (value) => ({
          name: "SORT-STRING",
          parameters: [],
          value,
        }))
      : [line];

/** Every parameter with a name, and its `TYPE` as {@link normaliseTypes} leaves it. A repeated `VERSION` would contradict the card's own. */
const normaliseLine = (line: Line): Result.Result<Line, void> => {
  const named: Line = { ...line, parameters: Arr.map(line.parameters, nameBare) };
  return line.name === "VERSION" ? Result.failVoid : Result.succeed(normaliseTypes(named));
};

/**
 * The vCard 3.0 lines that say what vCard 4.0 lines say. vCard 3.0 requires
 * `N`, so a card without one gets an empty one. A property that 3.0 does not
 * define keeps its 4.0 form, which readers may ignore.
 */
export const toVersion3 = (lines: ReadonlyArray<Line>): ReadonlyArray<Line> => {
  const [names, others] = Arr.partition(lines, (line) =>
    line.name === "FN" ? Result.succeed(line) : Result.fail(line),
  );
  const named = Arr.some(others, ({ name }) => name === "N")
    ? lines
    : [...names, { name: "N", parameters: [], value: ";;;;" }, ...others];
  return Arr.flatMap(flagPreferred(Arr.filterMap(named, normaliseLine)), (line) =>
    splitParameters(
      Option.match(R.get(formats3, line.name), {
        onNone: () => line,
        onSome: (format) => format(line),
      }),
    ),
  );
};
