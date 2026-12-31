/*
 * board.js - talks to the board in lines. Used by the app and by the test page.
 * No page elements in this file.
 *
 * One command at a time: the next one is sent only after the answer to the
 * previous one, because the board's USB driver drops bytes when its buffer is
 * full (see usb_lines.h in the firmware).
 */
import { LineReader, encodeLine, hideTokens, splitLine } from "./protocol.js";
import { openBoard } from "./transport.js";

const ANSWER_TIMEOUT_MS = 2000;
const HELLO_ATTEMPTS = 3;
const PING_EVERY_MS = 5000;     // the board waits 12 s, PWA_GONE_AFTER_MS in commands.c

/** Lines that the board sends by itself. "queued" is the answer to SEND. */
function isAnswer(line) {
  return !line.startsWith("MSG,") && (!line.startsWith("STATE,") || line.endsWith(",queued"));
}

/** The board answered with ERR. "reason" is its text, for example "duplicate". */
export class BoardError extends Error {
  constructor(command, reason) {
    super("board reports: " + command + ", " + reason);
    this.reason = reason;
  }
}

export class Board {
  /** onLine(line): every line after the connection is ready, also answers.
   *  onLost(reason): the connection ended without close().
   *  onLog(text): lines in both directions, without tokens. Optional.
   *  takeMessages: true tells the board all the time that somebody is here to
   *  take received messages. */
  constructor({ onLine = () => {}, onLost = () => {}, onLog = () => {}, takeMessages = false } = {}) {
    this.onLine = onLine;
    this.onLost = onLost;
    this.onLog = onLog;
    this.takeMessages = takeMessages;
    this.pingTimer = null;
    this.connection = null;         // from transport.js
    this.ready = false;             // READY was received
    this.waiting = null;            // { accept, resolve } of the running command
    this.previous = Promise.resolve();
  }

  get connected() {
    return this.ready;
  }

  /** Opens the connection and says HELLO.
   *  Returns { kind, firmware, ownTokenSet, contacts, storedParts }. */
  async open(method, chosen) {
    const reader = new LineReader();
    this.connection = await openBoard(method, chosen, {
      onBytes: (bytes) => reader.push(bytes).forEach((line) => this.#receive(line)),
      onLost: (reason) => {
        this.connection = null;
        this.ready = false;
        clearInterval(this.pingTimer);
        this.onLost(reason);
      },
    });
    try {
      const ready = await this.#sayHello();
      if (this.takeMessages) this.#startPing();
      return ready;
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async close() {
    const connection = this.connection;
    this.connection = null;
    this.ready = false;
    clearInterval(this.pingTimer);
    await connection?.close();
  }

  #startPing() {
    clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      // A missed answer does no harm: the next PING follows.
      this.request("PING", (line) => line === "OK,PING").catch(() => {});
    }, PING_EVERY_MS);
  }

  /** Sends one line and returns the board's answer to it.
   *  accept(line) decides which line is the answer; by default the next one.
   *  ERR lines always count as the answer and are thrown as BoardError, unless
   *  accept takes them. */
  request(line, accept = () => true, timeoutMs = ANSWER_TIMEOUT_MS) {
    const run = this.previous.then(() => this.#requestNow([encodeLine(line)], line, accept, timeoutMs));
    this.previous = run.catch(() => {});      // a failed command must not block the next
    return run;
  }

  /** For tests: sends pieces of bytes as they are and returns the next line. */
  requestRaw(pieces, timeoutMs = ANSWER_TIMEOUT_MS) {
    const run = this.previous.then(() => this.#requestNow(pieces, "(raw bytes)", () => true, timeoutMs));
    this.previous = run.catch(() => {});
    return run;
  }

  async #requestNow(pieces, line, accept, timeoutMs) {
    if (!this.connection) throw new Error("not connected");
    this.onLog("page:  " + hideTokens(line));

    let timer;
    const answer = new Promise((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error("no answer from the board within " + timeoutMs / 1000 + " s")), timeoutMs);
      this.waiting = { accept, resolve };
    });
    answer.catch(() => {});                   // reported below; this avoids a second report
    try {
      for (const bytes of pieces) await this.connection.write(bytes);
      const received = await answer;
      if (received.startsWith("ERR,") && !accept(received)) {
        const [, command, reason] = splitLine(received, 3);
        throw new BoardError(command, reason);
      }
      return received;
    } finally {
      clearTimeout(timer);
      this.waiting = null;
    }
  }

  #receive(line) {
    this.onLog("board: " + hideTokens(line));
    if (this.waiting && isAnswer(line) && (this.waiting.accept(line) || this.#isErrorAnswer(line))) {
      const { resolve } = this.waiting;
      this.waiting = null;
      resolve(line);
    }
    if (this.ready) this.onLine(line);
  }

  /** ERR,STORAGE and ERR,INBOX come by themselves after READY and are no answers.
   *  (The test page asks for INBOX and accepts every answer.) */
  #isErrorAnswer(line) {
    return this.ready && line.startsWith("ERR,") && !line.startsWith("ERR,STORAGE,") &&
      !line.startsWith("ERR,INBOX,");
  }

  /** Everything before READY is old output that was still waiting in the board. */
  async #sayHello() {
    await this.connection.write(encodeLine(""));    // ends a half line of an earlier connection
    const hello = () => "HELLO,1," + Math.floor(Date.now() / 1000);
    for (let attempt = 1; ; attempt++) {
      try {
        const answer = await this.request(hello(), (line) => {
          const isReady = line.startsWith("READY,");
          if (isReady) this.ready = true;           // CONTACT lines follow at once
          return isReady;
        });
        const [, firmware, ownTokenSet, contacts, storedParts] = answer.split(",");
        return {
          kind: this.connection.kind,
          firmware,
          ownTokenSet: ownTokenSet === "1",
          contacts: Number(contacts),
          storedParts: Number(storedParts),
        };
      } catch (error) {
        if (!this.connection) throw error;
        if (attempt === HELLO_ATTEMPTS) {
          throw new Error("the board does not answer. Are page and firmware from the same package?");
        }
      }
    }
  }
}
