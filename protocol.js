/*
 * protocol.js - text lines <-> bytes. No page elements and no USB in this file.
 *
 * Board and PWA exchange UTF-8 text lines that end with "\n".
 * The limits must match line_buf.h in the firmware.
 */

export const LINE_MAX_BYTES = 320;   // LINE_MAX_BYTES in line_buf.h
export const TEXT_MAX_BYTES = 237;   // message text in one LoRa packet
export const NAME_MAX_BYTES = 40;    // CONTACT_NAME_MAX_BYTES in contacts.h

const encoder = new TextEncoder();

/** Number of bytes the text takes in UTF-8. */
export function byteLength(text) {
  return encoder.encode(text).length;
}

/** Replaces line breaks and other control characters with one space, because
 *  one message is always one line. Ordinary spaces stay as typed. */
export function cleanText(text) {
  return text.replace(/[\u0000-\u001f\u007f]+/g, " ");
}

/** Line -> bytes including "\n". Pass maxBytes only to test the board's limit. */
export function encodeLine(line, maxBytes = LINE_MAX_BYTES) {
  if (line !== cleanText(line)) throw new Error("line contains control characters");
  const bytes = encoder.encode(line + "\n");
  if (bytes.length - 1 > maxBytes) throw new Error("line is longer than " + maxBytes + " bytes");
  return bytes;
}

/** Splits a line at its first commas. The last field keeps all further commas,
 *  because free text is always last. splitLine("A,1,x,y", 3) -> ["A","1","x,y"] */
export function splitLine(line, fields) {
  const parts = line.split(",");
  return parts.length <= fields
    ? parts
    : [...parts.slice(0, fields - 1), parts.slice(fields - 1).join(",")];
}

/** The line as it may appear in a log: tokens are replaced. */
export function hideTokens(line) {
  if (line.startsWith("OWN,")) return "OWN,(token)";
  if (line.startsWith("ADD,")) return "ADD,(token)," + splitLine(line, 3)[2];
  if (line.startsWith("TOKEN,")) return "TOKEN," + splitLine(line, 3)[1] + ",(token)";
  if (line.startsWith("RETOKEN,")) return "RETOKEN," + splitLine(line, 3)[1] + ",(token)";
  return line;
}

/** Collects received bytes and returns complete lines.
 *  Spaces at the end of a line are kept: a message part may end with a space. */
export class LineReader {
  constructor() {
    // ignoreBOM: keep the character U+FEFF instead of removing it silently
    this.decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    this.rest = "";
  }

  /** Returns an array of the lines completed by these bytes; often empty.
   *  "stream" keeps a character that is split between two USB packets. */
  push(bytes) {
    this.rest += this.decoder.decode(bytes, { stream: true });
    const lines = this.rest.split(/\r?\n/);
    this.rest = lines.pop();
    return lines.filter((line) => line !== "");
  }
}
