/**
 * The issue formatting every channel's boundary decoder shares. Internal:
 * not re-exported from the package index, and excluded from docgen.
 */

import * as Array from "effect/Array";
import type * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as String from "effect/String";

/** Effect's default (tree) issue formatter, one line per leaf issue. */
const formatIssue: (issue: SchemaIssue.Issue) => string = SchemaIssue.makeFormatterDefault();

/** A schema failure as one trimmed, non-empty line per issue. */
export const issueLines = (error: Schema.SchemaError): ReadonlyArray<string> =>
  Array.filter(
    Array.map(Array.fromIterable(String.linesIterator(formatIssue(error.issue))), String.trimEnd),
    String.isNonEmpty,
  );
