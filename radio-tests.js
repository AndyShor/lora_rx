/*
 * radio-tests.js - the automatic radio tests of step 2. No page elements here.
 *
 * The connected board sends a packet, the second board sends it back, and the
 * connected board compares (firmware: radio_test.c). The second board only
 * needs power and the same firmware.
 *
 * All tests together use about 15 of the 36 seconds of airtime per hour that
 * the 1 % limit allows, if no packet has to be repeated.
 */

const TEST_TIMEOUT_MS = 4000;          // the board needs up to 1.2 s per round
const ATTEMPTS = 3;                    // other devices use 868.1 MHz too, so single losses are normal
const ENDURANCE_ROUNDS = 30;
const ENDURANCE_MAX_LOST = 3;
const SENDING_MARGIN_MS = 60;          // switching, SPI and the board's 10 ms steps

// Short and long packets, both sides of each power of two, and the sizes of
// the design: 13 = ACK, 19 = shortest message, 255 = longest message.
const LENGTHS = [1, 2, 3, 8, 13, 16, 17, 19, 31, 32, 33, 63, 64, 65, 127, 128, 129, 200, 254, 255];

/** Runs one round. Returns { ok, result, rssi, snr }. */
async function round(board, length) {
  const answer = await board.request("TEST," + length, TEST_TIMEOUT_MS);
  const [kind, size, result, rssi, snr, sendingMs, calculatedMs] = answer.split(",");
  if (kind !== "RESULT") {
    throw new Error(answer.includes("airtime limit")
      ? "the board has used its airtime for this hour (36 s, 1 % limit)"
      : "board reports: " + answer);
  }
  if (Number(size) !== length) throw new Error("expected a result for " + length + " bytes, got " + answer);

  const extraMs = Number(sendingMs) - Number(calculatedMs);
  if (extraMs < -2 || extraMs > SENDING_MARGIN_MS) {
    throw new Error(length + " bytes took " + sendingMs + " ms to send, calculated " + calculatedMs + " ms");
  }
  return { ok: result === "OK", result, rssi: Number(rssi), snr: Number(snr) };
}

function range(values, unit) {
  const low = Math.min(...values);
  const high = Math.max(...values);
  return (low === high ? low : low + " to " + high) + " " + unit;
}

export const RADIO_TESTS = [
  ["Radio chip works", async (board) => {
    const answer = await board.request("RADIO");
    if (!answer.startsWith("RADIO,OK,")) throw new Error("board reports: " + answer);
    const [, , frequency, power] = answer.split(",");
    return Number(frequency) / 1e6 + " MHz, " + power + " dBm";
  }, { stopOnFailure: true }],

  ["Second board answers", async (board) => {
    for (let attempt = 1; attempt <= 5; attempt++) {
      const { ok, rssi, snr } = await round(board, 20);
      if (ok) return "signal " + rssi + " dBm, SNR " + snr + " dB, attempt " + attempt;
    }
    throw new Error("no answer in 5 attempts: is the second board powered, with this firmware and its antenna?");
  }, { stopOnFailure: true }],

  ["Packet lengths from 1 to 255 bytes", async (board) => {
    let repeats = 0;
    for (const length of LENGTHS) {
      const results = [];
      while (!results.includes("OK")) {
        if (results.length === ATTEMPTS) {
          throw new Error(length + " bytes failed " + ATTEMPTS + " times: " + results.join(", "));
        }
        results.push((await round(board, length)).result);
      }
      repeats += results.length - 1;
    }
    return LENGTHS.length + " lengths, both directions, " + repeats + " repeated";
  }],

  ["Endurance: " + ENDURANCE_ROUNDS + " rounds with 255 bytes", async (board) => {
    const good = [];
    const bad = [];
    for (let i = 0; i < ENDURANCE_ROUNDS; i++) {
      const outcome = await round(board, 255);
      (outcome.ok ? good : bad).push(outcome);
    }
    if (bad.length > ENDURANCE_MAX_LOST) {
      throw new Error(bad.length + " of " + ENDURANCE_ROUNDS + " failed: " + bad.map((b) => b.result).join(", "));
    }
    return bad.length + " lost, signal " + range(good.map((g) => g.rssi), "dBm") +
      ", SNR " + range(good.map((g) => g.snr), "dB");
  }],

  ["Board counters", async (board) => {
    const answer = await board.request("STATS");
    const [kind, sent, received, damaged, airtimeMs] = answer.split(",");
    if (kind !== "STATS") throw new Error("board reports: " + answer);
    return sent + " sent, " + received + " received, " + damaged + " damaged, " +
      (Number(airtimeMs) / 1000).toFixed(1) + " s of 36 s airtime used in the last hour";
  }],
];
