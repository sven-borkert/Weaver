import { decodeHTMLStrict } from "entities/decode";

/** What follows the `&` of a character reference such as `&copy;` or `&#169;`. */
export const REFERENCE =
  "(?:[A-Za-z][A-Za-z0-9]{0,31}|#[0-9]{1,7}|#[xX][0-9A-Fa-f]{1,6});";
const REFERENCE_RE = new RegExp(`&${REFERENCE}`, "g");
const OPENER_RE = new RegExp(`&(?=${REFERENCE})`, "g");
const ESCAPE_RE = new RegExp(`\\\\([!-/:-@[-\`{-~])|&${REFERENCE}`, "g");

/** `text` with each character reference as the character it stands for. */
export const decodeEntities = (text: string): string =>
  text.replace(REFERENCE_RE, (reference) => decodeHTMLStrict(reference));

/** The same for running text, where a line break written as a reference becomes a space. */
export const decodeText = (text: string): string =>
  text.replace(REFERENCE_RE, (reference) =>
    decodeHTMLStrict(reference).replace(/[\n\r]/, " "),
  );

/** `text` without its character references and backslash escapes. */
export const unescapeText = (text: string): string =>
  text.replace(
    ESCAPE_RE,
    (match, char?: string) => char ?? decodeHTMLStrict(match),
  );

/** `text` written so that nothing in it reads as a character reference. */
export const escapeEntities = (text: string): string =>
  text.replace(OPENER_RE, "&amp;");
