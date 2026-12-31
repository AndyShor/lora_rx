/*
 * message-tests.js - the automatic tests of steps 5 to 7: splitting, chat
 * history, offline use, message memory of the board, and sending without an answer. No page elements in this file.
 *
 * No second board is needed. The history tests use a database of their own; the
 * real chats are not touched. The contact used for sending is deleted again.
 */
import { byteLength, splitLine } from "./protocol.js";
import { PARTS_MAX, joinParts, splitText } from "./split.js";
import { Store } from "./store.js";
import { generateToken } from "./token-format.js";

const TEST_DATABASE = "lora-messenger-test";
const ATTEMPTS = 4;                     // 1 + LINK_REPEATS in link.h
const FAILED_AFTER_MS = 15000;          // the board needs 2 to 7 s

const OFFLINE_WAIT_MS = 15000;

const SAMPLES = [
  "Meet at the north gate, bring water. ", "Grüße aus Dortmund, ", "Привет, встречаемся у ворот. ",
  "Բարև, հանդիպենք դարպասի մոտ։ ", "مرحبا، نلتقي عند البوابة. ", "नमस्ते, द्वार पर मिलते हैं। ",
  "你好，六点在北门见。", "👍🙂🚀👨‍👩‍👧‍👦 ",
];

function expect(actual, expected, what) {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) throw new Error(what + ": expected " + b + ", got " + a);
}

/** Opens an empty test database, runs the test, and deletes the database. */
async function withTestStore(test) {
  const remove = () => new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(TEST_DATABASE);
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
  await remove();
  const store = await Store.open(TEST_DATABASE);
  try {
    return await test(store);
  } finally {
    store.close();
    await remove();
  }
}

function incoming(contact, time, part, parts, text, signal = -80) {
  return { contact, time, part, parts, text, signal, snr: 7 };
}

export const MESSAGE_TESTS = [
  ["Splitting and joining", async () => {
    let texts = 0;
    for (const sample of SAMPLES) {
      for (let length = 1; length <= 1500; length += 7) {
        const characters = [...sample.repeat(Math.ceil(length / [...sample].length))].slice(0, length);
        const text = characters.join("");
        const parts = splitText(text);
        for (const part of parts) {
          if (part === "" || byteLength(part) > 237) throw new Error("part with " + byteLength(part) + " bytes");
        }
        expect(joinParts(parts), text, "joined text");
        texts++;
      }
    }
    expect(splitText("x".repeat(237)).length, 1, "parts of 237 bytes");
    expect(splitText("x".repeat(238)).length, 2, "parts of 238 bytes");
    expect(splitText("x".repeat(237 * PARTS_MAX)).length, PARTS_MAX, "parts of the longest message");
    expect(splitText("").length, 0, "parts of an empty text");
    expect(joinParts([null, null, "end"]), " … end", "text with a gap");
    return texts + " texts in " + SAMPLES.length + " languages";
  }],

  ["Chat history", () => withTestStore(async (store) => {
    const first = await store.addOutgoing("1", ["a", "b"], 1000);
    const second = await store.addOutgoing("1", ["c"], 1000);
    expect([first.time, second.time], [1000, 1001], "times of two messages in one second");
    expect((await store.addOutgoing("2", ["d"], 1000)).time, 1000, "time for another contact");

    // Parts in the wrong order, one of them twice, two messages mixed.
    await store.addIncoming(incoming("1", 500, 3, 3, "three", -70));
    await store.addIncoming(incoming("1", 501, 1, 1, "other"));
    await store.addIncoming(incoming("1", 500, 1, 3, "one ", -90));
    expect(await store.addIncoming(incoming("1", 500, 1, 3, "one ")), null, "repeated part");
    await store.addIncoming(incoming("2", 500, 1, 1, "from 2"));
    const message = await store.addIncoming(incoming("1", 500, 2, 3, "two ", -75));
    expect(joinParts(message.parts), "one two three", "joined message");
    expect(message.signal, -90, "signal of the weakest part");
    expect([...await store.countUnread()], [["1", 2], ["2", 1]], "unread messages");
    await store.markRead("1");
    expect([...await store.countUnread()], [["2", 1]], "unread after opening a chat");

    second.state = "delivered";
    await store.save(second);
    await store.failUnfinished();
    const again = await Store.open(TEST_DATABASE);
    const list = await again.list("1").finally(() => again.close());
    expect(list.map((entry) => entry.state ?? joinParts(entry.parts)),
      ["failed", "delivered", "one two three", "other"], "chat after opening it again");

    await store.saveNames(new Map([["1", "Anna"], ["2", "Борис"]]));
    await store.saveNames(new Map([["2", "Борис 👍"]]));
    expect([...await store.loadNames()], [["2", "Борис 👍"]], "remembered names");

    await store.removeContact("1");
    expect([(await store.list("1")).length, (await store.list("2")).length], [0, 2], "messages after deleting a chat");
    return "saved, joined, repeated part recognised";
  })],

  ["Page is saved for offline use", async () => {
    if (!("serviceWorker" in navigator)) throw new Error("this browser cannot do that");
    const waiting = new Promise((_, reject) => setTimeout(
      () => reject(new Error("not saved yet. After an upload wait 10 minutes, then load the page again")),
      OFFLINE_WAIT_MS));
    await Promise.race([navigator.serviceWorker.ready, waiting]);
    let files = 0;
    for (const name of await caches.keys()) {
      if (name.startsWith("lora-messenger-")) files = Math.max(files, (await (await caches.open(name)).keys()).length);
    }
    if (files === 0) throw new Error("no saved files found");
    return files + " files";
  }],

  ["Radio chip works", async (board) => {
    const answer = await board.request("RADIO");
    if (!answer.startsWith("RADIO,OK,")) throw new Error("board reports: " + answer);
    const [, , frequency, power] = answer.split(",");
    return Number(frequency) / 1e6 + " MHz, " + power + " dBm";
  }, { stopOnFailure: true }],

  ["Message memory of the board works", async (board) => {
    const answer = await board.request("INBOX");
    if (!answer.startsWith("INBOX,OK,")) throw new Error("board reports: " + answer);
    const [, , waiting, limit] = answer.split(",");
    return waiting + " of " + limit + " parts used";
  }],

  ["Wrong message commands are refused", async (board) => {
    const refused = async (line, expected) => expect(await board.request(line), expected, line);
    await refused("SEND,0,1,1000,1,1,Hello", (await board.request("OWN?")) === "OWN,"
      ? "ERR,SEND,no own token" : "ERR,SEND,unknown contact");
    await refused("SEND,1,1,1000,9,9,Hello", "ERR,SEND,bad message");
    await refused("SEND,1,1,1000,1,1", "ERR,SEND,bad message");
    await refused("SEND,1,-1,1000,1,1,Hello", "ERR,SEND,bad message");
    await refused("GOT,", "ERR,GOT,number missing");
    await refused("GOT,0", "OK,GOT");
    await refused("TOKEN?,0", "ERR,TOKEN?,unknown contact");
    return "6 commands";
  }],

  ["Nobody answers: " + ATTEMPTS + " attempts, then failed", async (board) => {
    if ((await board.request("OWN?")) === "OWN,") {
      throw new Error("save your own token on the messenger page first");
    }
    const token = generateToken();
    const [, contact] = splitLine(await board.request("ADD," + token + ",Test, nobody"), 3);
    try {
      expect(await board.request("TOKEN?," + contact), "TOKEN," + contact + "," + token, "saved token");

      const id = 4000000000;            // far away from the numbers of real messages
      const states = [];
      const start = performance.now();
      await new Promise((resolve, reject) => {
        const end = (action, value) => { clearTimeout(timer); stop(); action(value); };
        const timer = setTimeout(
          () => end(reject, new Error("no result, only: " + states.join(", "))), FAILED_AFTER_MS);
        const stop = board.listen((line) => {
          if (!line.startsWith("STATE," + id + ",1,")) return;
          states.push(line.split(",")[3]);
          if (line.endsWith(",failed") || line.endsWith(",delivered")) end(resolve);
        });
        board.request("SEND," + contact + "," + id + ",1000,1,1,Test")
          .then((answer) => { if (!answer.endsWith(",queued")) throw new Error("board reports: " + answer); })
          .catch((error) => end(reject, error));
      });
      expect(states, ["queued", ...Array(ATTEMPTS).fill("sent"), "failed"], "reports");
      return ((performance.now() - start) / 1000).toFixed(1) + " s";
    } finally {
      await board.request("FORGET," + contact);
    }
  }],

  ["Board counters", async (board) => {
    const answer = await board.request("STATS");
    const [kind, sent, received, damaged, airtimeMs] = answer.split(",");
    if (kind !== "STATS") throw new Error("board reports: " + answer);
    return sent + " sent, " + received + " received, " + damaged + " damaged, " +
      (Number(airtimeMs) / 1000).toFixed(1) + " s of 36 s airtime used in the last hour";
  }],
];
