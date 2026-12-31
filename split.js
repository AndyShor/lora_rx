/*
 * split.js - long messages: cutting them into parts and joining them again.
 * No page elements in this file.
 *
 * One LoRa packet carries TEXT_MAX_BYTES of text. The boards treat each part as
 * a message of its own; only the PWA knows that they belong together.
 */
import { TEXT_MAX_BYTES, byteLength } from "./protocol.js";

export const PARTS_MAX = 8;          // PACKET_PARTS_MAX in packet.h

/** Cuts the text into parts of at most TEXT_MAX_BYTES, never inside a character.
 *  Can return more than PARTS_MAX parts: the caller must check that. */
export function splitText(text) {
  const parts = [];
  let part = "";
  let size = 0;
  for (const character of text) {    // goes through whole characters
    const bytes = byteLength(character);
    if (size + bytes > TEXT_MAX_BYTES) {
      parts.push(part);
      part = "";
      size = 0;
    }
    part += character;
    size += bytes;
  }
  if (part !== "") parts.push(part);
  return parts;
}

/** Joins the parts received so far. parts: array with null for missing ones.
 *  A gap is shown as " … ". */
export function joinParts(parts) {
  let text = "";
  let inGap = false;
  for (const part of parts) {
    if (part !== null) text += part;
    else if (!inGap) text += " … ";
    inGap = part === null;
  }
  return text;
}
