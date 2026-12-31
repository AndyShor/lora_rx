/*
 * echo-tests.js - the automatic USB tests of step 1. No page elements in this file.
 *
 * Every test gets "board", which offers:
 *   board.request(line)       send one line, return the next line from the board
 *   board.requestRaw(pieces)  send pieces of bytes as they are, return the next line
 * A test passes by returning a short note and fails by throwing an Error.
 */
import { TEXT_MAX_BYTES, byteLength, encodeLine } from "./protocol.js";

/** Sends the text and checks that exactly the same text comes back. */
async function echo(board, text) {
  const expected = "ECHO," + byteLength(text) + "," + text;
  const answer = await board.request("ECHO," + text);
  if (answer !== expected) {
    throw new Error("sent " + JSON.stringify(text) + ", got " + JSON.stringify(answer));
  }
}

function expectLine(actual, expected) {
  if (actual !== expected) throw new Error("expected " + expected + ", got " + JSON.stringify(actual));
}

/** Repeats the sample and cuts it to at most maxBytes, never inside a character. */
export function fillText(sample, maxBytes) {
  let text = "";
  let used = 0;
  for (;;) {
    for (const character of sample) {
      const size = byteLength(character);
      if (used + size > maxBytes) return text;
      text += character;
      used += size;
    }
  }
}

const LANGUAGES = {
  English: "Meet at the north gate at six, bring water. ",
  German: "Grüße, wir treffen uns später am Südtor. ",
  Russian: "Привет, встречаемся у северных ворот. ",
  Armenian: "Բարև, հանդիպենք դարպասի մոտ։ ",
  Arabic: "مرحبا، نلتقي عند البوابة. ",
  Hindi: "नमस्ते, द्वार पर मिलते हैं। ",
  Chinese: "你好，六点在北门见。",
  Emoji: "👍🙂🚀👨‍👩‍👧‍👦 ",
};

// Same length as the longest MSG line of the final design (298 bytes).
const LONGEST_HEADER = "MSG,4294967295,4294967295,4294967295,4294967295,8,8,-128,-32,";

export const TESTS = [
  ["Board answers", async (board) => {
    expectLine(await board.request("PING"), "OK,PING");
    return "OK";
  }],

  ["Spaces and commas", async (board) => {
    for (const text of ["a", "a,b,,c", " starts with a space", "ends with a space ", "   "]) {
      await echo(board, text);
    }
    return "5 texts";
  }],

  ["Languages, full 237-byte text", async (board) => {
    for (const sample of Object.values(LANGUAGES)) await echo(board, fillText(sample, TEXT_MAX_BYTES));
    return Object.keys(LANGUAGES).length + " languages";
  }],

  ["Longest protocol line", async (board) => {
    const text = LONGEST_HEADER + fillText("x", TEXT_MAX_BYTES);
    await echo(board, text);
    return byteLength(text) + " bytes";
  }],

  // USB packets carry 64 bytes, so errors would show at particular lengths.
  ["Every length from 1 to 300 bytes", async (board) => {
    for (let length = 1; length <= 300; length++) await echo(board, fillText("0123456789", length));
    return "300 lines";
  }],

  ["Line split into single bytes", async (board) => {
    const bytes = encodeLine("ECHO,Привет");
    const pieces = Array.from(bytes, (byte) => new Uint8Array([byte]));
    expectLine(await board.requestRaw(pieces), "ECHO,12,Привет");
    return bytes.length + " bytes sent one by one";
  }],

  ["Too long line is refused", async (board) => {
    expectLine(await board.requestRaw([encodeLine(fillText("x", 400), 400)]), "ERR,LINE,too long");
    await echo(board, "still working");
    return "refused, next line OK";
  }],

  ["Unknown command is refused", async (board) => {
    expectLine(await board.request("NONSENSE"), "ERR,LINE,unknown command");
    return "refused";
  }],

  ["Endurance: 500 random lines", async (board) => {
    const samples = Object.values(LANGUAGES);
    const times = [];
    for (let i = 0; i < 500; i++) {
      const text = i + " " + fillText(samples[i % samples.length], 1 + Math.floor(Math.random() * 230));
      const start = performance.now();
      await echo(board, text);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    return "round trip: median " + times[250].toFixed(1) + " ms, longest " + times[499].toFixed(1) + " ms";
  }],
];
