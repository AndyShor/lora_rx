/*
 * messenger.js - sends and receives messages: between board.js and store.js.
 * No page elements in this file.
 *
 * Sending: one message after the other, and of each message one part after the
 * other. The next part goes to the board only after the previous one was
 * delivered. If a part fails, the message stops there as "failed"; resend()
 * continues with the missing parts.
 *
 * Receiving: the board repeats a part until it gets GOT. GOT is sent only after
 * the part has been saved, so a part cannot get lost on the way. Until then the
 * board keeps it in flash.
 */
import { BoardError } from "./board.js";
import { splitLine } from "./protocol.js";

/** The board reports each attempt; between two of them are at most 2 s. */
const REPORT_TIMEOUT_MS = 10000;
const ATTEMPTS = 4;                 // 1 + LINK_REPEATS in link.h

/** Texts for the reasons that the board gives, see link_send() in link.h. */
const REASONS = {
  "no own token": "Set your own token first.",
  "unknown contact": "The board does not have this contact any more.",
  "busy": "The board is still sending another message. Try again.",
  "storage": "The board could not write to its memory.",
};

export class Messenger {
  /** onChange(message): a message is new or has changed.
   *  onProblem(text): something the user should know. */
  constructor(board, store, { onChange = () => {}, onProblem = () => {} } = {}) {
    this.board = board;
    this.store = store;
    this.onChange = onChange;
    this.onProblem = onProblem;
    this.queue = [];                // messages that wait for sending
    this.sending = false;
    this.waiting = null;            // { prefix, report } for the part on its way
    this.notes = new Map();         // message id -> text, only for the display
    this.deleted = new Set();       // contacts whose chat was deleted
  }

  /** What to show next to the state, for example why a message failed. */
  note(message) {
    return this.notes.get(message.id) ?? "";
  }

  /* ---------------- sending ---------------- */

  async send(contact, parts) {
    const message = await this.store.addOutgoing(contact, parts);
    this.#enqueue(message);
  }

  async resend(message) {
    if (message.state !== "failed") return;
    await this.#setState(message, "queued");
    this.#enqueue(message);
  }

  #enqueue(message) {
    this.queue.push(message);
    this.onChange(message);
    this.#work();
  }

  async #setState(message, state, note = "") {
    message.state = state;
    this.notes.set(message.id, note);
    this.onChange(message);
    if (this.deleted.has(message.contact)) return;     // saving would bring it back
    await this.store.save(message);
  }

  async #work() {
    if (this.sending) return;
    this.sending = true;
    while (this.queue.length > 0) {
      const message = this.queue.shift();
      try {
        await this.#sendMessage(message);
      } catch (error) {
        this.onProblem("The chat history could not be saved: " + error.message);
      }
    }
    this.sending = false;
  }

  async #sendMessage(message) {
    await this.#setState(message, "sending");
    for (let i = 0; i < message.parts.length; i++) {
      if (message.delivered[i]) continue;
      const problem = await this.#sendPart(message, i + 1);
      if (problem !== "") {
        await this.#setState(message, "failed", problem);
        return;
      }
      message.delivered[i] = true;
      await this.#setState(message, "sending");
    }
    await this.#setState(message, "delivered");
  }

  /** Returns "" if the part was delivered, otherwise what went wrong. */
  async #sendPart(message, part) {
    const { id, contact, time, parts } = message;
    const prefix = "STATE," + id + "," + part + ",";
    const result = this.#result(message, prefix);      // first, so that no report is missed
    try {
      await this.board.request(
        ["SEND", contact, id, time, part, parts.length, parts[part - 1]].join(","),
        (line) => line === prefix + "queued");
    } catch (error) {
      this.waiting?.report("cancel");
      await result;
      return error instanceof BoardError ? (REASONS[error.reason] ?? error.message) : error.message;
    }
    return result;
  }

  /** Waits for the last report about a part. */
  #result(message, prefix) {
    return new Promise((resolve) => {
      let timer;
      let attempt = 0;
      const end = (problem) => {
        clearTimeout(timer);
        this.waiting = null;
        resolve(problem);
      };
      const restartTimer = () => {
        clearTimeout(timer);
        timer = setTimeout(() => end("No report from the board."), REPORT_TIMEOUT_MS);
      };
      const showNote = (note) => {
        if (this.note(message) === note) return;
        this.notes.set(message.id, note);
        this.onChange(message);
      };
      const report = (state) => {
        if (state === "delivered") end("");
        else if (state === "failed") end("No confirmation from the other board.");
        else if (state === "cancel") end("Connection to the board lost.");
        else if (state === "waiting") {
          clearTimeout(timer);                         // can take up to an hour
          showNote("waiting: 36 s of radio time per hour are used up");
        } else {
          if (state === "sent") attempt++;
          restartTimer();
          showNote(attempt > 1 ? "attempt " + attempt + " of " + ATTEMPTS : "");
        }
      };
      this.waiting = { prefix, report };
      restartTimer();
    });
  }

  /** Call when the board is gone: nothing more can be sent. */
  async stop() {
    const unsent = this.queue.splice(0);
    this.waiting?.report("cancel");
    try {
      for (const message of unsent) await this.#setState(message, "failed", "Not sent: no board connected.");
    } catch (error) {
      this.onProblem("The chat history could not be saved: " + error.message);
    }
  }

  /** Call after a contact was deleted on the board: deletes the chat too. */
  async forgetContact(contact) {
    this.deleted.add(contact);
    this.queue = this.queue.filter((message) => message.contact !== contact);
    await this.store.removeContact(contact);
  }

  /* ---------------- receiving ---------------- */

  receiveLine(line) {
    if (this.waiting && line.startsWith(this.waiting.prefix)) {
      this.waiting.report(line.slice(this.waiting.prefix.length));
    } else if (line.startsWith("MSG,")) {
      this.#receivePart(line);
    }
  }

  async #receivePart(line) {
    const [, inboxNumber, contact, time, part, parts, signal, snr, text] = splitLine(line, 9);
    try {
      const message = await this.store.addIncoming({
        contact, text,
        time: Number(time), part: Number(part), parts: Number(parts),
        signal: Number(signal), snr: Number(snr),
      });
      if (message) this.onChange(message);
    } catch (error) {
      this.onProblem("A received message could not be saved. It stays on the board. (" + error.message + ")");
      return;                       // no GOT: the board sends it again
    }
    // If GOT gets lost, the board sends the part again and we answer again.
    await this.board.request("GOT," + inboxNumber, (answer) => answer === "OK,GOT").catch(() => {});
  }
}
