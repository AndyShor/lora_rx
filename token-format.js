/*
 * token-format.js - rules for tokens and names. No page elements, no USB.
 * The board checks the same rules again (auth.c and contacts.c).
 */
import { NAME_MAX_BYTES, byteLength, cleanText } from "./protocol.js";

export const TOKEN_MIN = 12;
export const TOKEN_MAX = 32;

const GENERATED_LENGTH = 16;
// 32 characters, so 5 bits each and 80 bits together. Without I, L, O and U,
// which are easily confused with 1, 0 and V.
const GENERATED_CHARACTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Typed text -> token: without spaces and hyphens, a-z in upper case.
 *  Other letters stay, so that tokenProblem() can report them. */
export function normalizeToken(text) {
  return text
    .replace(/[\s\-\u2010-\u2015]/g, "")          // phone keyboards may insert other dashes
    .replace(/[a-z]/g, (letter) => letter.toUpperCase());
}

/** Returns what is wrong with the token as text for the user, or "". */
export function tokenProblem(token) {
  if (token === "") return "Enter a token.";
  if (/[^\u0000-\u007f]/.test(token)) {
    return "This contains letters other than A–Z. They may look the same: switch to a Latin keyboard.";
  }
  if (/[^A-Z0-9]/.test(token)) return "Only the letters A–Z and the digits 0–9 are allowed.";
  if (token.length < TOKEN_MIN) {
    return "Too short: " + token.length + " of at least " + TOKEN_MIN + " characters.";
  }
  if (token.length > TOKEN_MAX) {
    return "Too long: " + token.length + " characters, at most " + TOKEN_MAX + ".";
  }
  return "";
}

/** Groups of four, easier to read and to copy: 7KQ2-M9XD-4TRA-W8HF */
export function groupToken(token) {
  return token.match(/.{1,4}/g)?.join("-") ?? "";
}

export function generateToken() {
  const random = crypto.getRandomValues(new Uint8Array(GENERATED_LENGTH));
  // 256 is a multiple of 32, so every character is equally likely.
  return Array.from(random, (byte) => GENERATED_CHARACTERS[byte % 32]).join("");
}

export function normalizeName(text) {
  return cleanText(text).trim();
}

/** Returns what is wrong with the name as text for the user, or "". */
export function nameProblem(name) {
  if (name === "") return "Enter a name.";
  const size = byteLength(name);
  if (size > NAME_MAX_BYTES) {
    return "Too long: " + size + " of " + NAME_MAX_BYTES + " bytes. Letters outside A–Z need 2 or more bytes.";
  }
  return "";
}
