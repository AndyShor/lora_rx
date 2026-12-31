/*
 * chat.js - the chat with one contact: bubbles and the message field.
 */
import { byteLength, cleanText } from "./protocol.js";
import { PARTS_MAX, joinParts, splitText } from "./split.js";

const element = (id) => document.getElementById(id);

const NEAR_THE_END_PX = 80;
const MAX_FIELD_HEIGHT_PX = 140;

const timeOnly = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const dateAndTime = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });

function showTime(seconds) {
  const date = new Date(seconds * 1000);
  const isToday = date.toDateString() === new Date().toDateString();
  return (isToday ? timeOnly : dateAndTime).format(date);
}

/** Line below a sent message. */
function outgoingState(message, note) {
  const count = message.delivered.filter(Boolean).length;
  const progress = message.parts.length > 1 && count < message.parts.length
    ? ", " + count + " of " + message.parts.length + " parts delivered" : "";
  const word = { queued: "waiting", sending: "sending", delivered: "delivered", failed: "failed" }[message.state];
  return word + progress + (note ? ". " + note : "");
}

/** Line below a received message. */
function incomingState(message) {
  const count = message.parts.filter((part) => part !== null).length;
  return (count < message.parts.length ? count + " of " + message.parts.length + " parts received, " : "") +
    "signal " + message.signal + " dBm, SNR " + message.snr + " dB";
}

export class ChatScreen {
  /** onClose(): the user leaves the chat.
   *  onProblem(text): something the user should know. */
  constructor(messenger, { onClose, onProblem }) {
    this.messenger = messenger;
    this.onProblem = onProblem;
    this.contact = null;             // number of the open chat, or null
    this.bubbles = new Map();        // message id -> element
    this.drafts = new Map();         // contact -> text that was not sent

    element("chat-back").addEventListener("click", onClose);
    element("chat-form").addEventListener("submit", (event) => {
      event.preventDefault();
      this.#send();
    });
    // Enter sends, on every keyboard: phones report it as this event as well.
    element("chat-text").addEventListener("beforeinput", (event) => {
      if (event.inputType !== "insertLineBreak" && event.inputType !== "insertParagraph") return;
      event.preventDefault();
      this.#send();
    });
    element("chat-text").addEventListener("input", () => this.#showSize());
    this.setCanSend(false);
  }

  async open(contact, name) {
    this.contact = contact;
    this.setName(name);
    this.bubbles.clear();
    element("bubbles").replaceChildren();
    element("chat-text").value = this.drafts.get(contact) ?? "";
    element("chat").hidden = false;
    this.#showSize();

    const messages = await this.messenger.store.list(contact);
    if (this.contact !== contact) return;                    // closed again meanwhile
    for (const message of messages) {
      if (!this.bubbles.has(message.id)) this.#draw(message);
    }
    this.#scrollToEnd();
    await this.messenger.store.markRead(contact);
  }

  close() {
    if (this.contact !== null) this.drafts.set(this.contact, element("chat-text").value);
    this.contact = null;
    element("chat").hidden = true;
  }

  setName(name) {
    element("chat-name").textContent = name;
  }

  setCanSend(canSend) {
    this.canSend = canSend;
    element("chat-text").placeholder = canSend ? "Message" : "Connect the board to send";
    this.#showSize();
    for (const button of document.querySelectorAll("#bubbles button")) button.disabled = !canSend;
  }

  /** A message is new or has changed. */
  async update(message) {
    if (message.contact !== this.contact) return;
    const list = element("bubbles");
    const wasAtEnd = list.scrollHeight - list.scrollTop - list.clientHeight < NEAR_THE_END_PX;
    const isNew = !this.bubbles.has(message.id);
    this.#draw(message);
    if (wasAtEnd || (isNew && message.direction === "out")) this.#scrollToEnd();
    if (message.unread) await this.messenger.store.markRead(message.contact);
  }

  #scrollToEnd() {
    element("bubbles").scrollTop = element("bubbles").scrollHeight;
  }

  #draw(message) {
    const isOut = message.direction === "out";
    const bubble = document.createElement("li");
    bubble.dataset.id = message.id;
    bubble.className = "bubble " + message.direction + (message.state === "failed" ? " failed" : "");

    const text = document.createElement("p");
    text.dir = "auto";                                       // for Arabic and Hebrew
    text.textContent = joinParts(message.parts);

    const state = document.createElement("small");
    state.textContent = showTime(message.time) + " · " +
      (isOut ? outgoingState(message, this.messenger.note(message)) : incomingState(message));
    bubble.append(text, state);

    if (message.state === "failed") {
      const button = document.createElement("button");
      button.textContent = "Resend";
      button.disabled = !this.canSend;
      button.addEventListener("click", () => {
        button.disabled = true;
        this.messenger.resend(message).catch((error) => this.onProblem(error.message));
      });
      bubble.append(button);
    }

    const old = this.bubbles.get(message.id);
    if (old) old.replaceWith(bubble);
    else this.#insert(bubble);
    this.bubbles.set(message.id, bubble);
  }

  /** Puts a new bubble in its place, nearly always the end. */
  #insert(bubble) {
    let next = null;
    let previous = element("bubbles").lastElementChild;
    while (previous && Number(previous.dataset.id) > Number(bubble.dataset.id)) {
      next = previous;
      previous = previous.previousElementSibling;
    }
    element("bubbles").insertBefore(bubble, next);
  }

  /* ---------------- message field ---------------- */

  #typedText() {
    return cleanText(element("chat-text").value).trim();
  }

  #showSize() {
    const field = element("chat-text");
    const text = this.#typedText();
    const parts = splitText(text).length;
    const tooLong = parts > PARTS_MAX;

    element("chat-size").textContent = parts < 2 ? "" :
      byteLength(text) + " bytes, " + parts + " parts" + (tooLong ? ": too long, at most " + PARTS_MAX + " parts" : "");
    element("chat-size").className = tooLong ? "error" : "";
    element("chat-send").disabled = !this.canSend || parts === 0 || tooLong;

    field.style.height = "auto";                             // grows with the text
    field.style.height = Math.min(field.scrollHeight + 2, MAX_FIELD_HEIGHT_PX) + "px";
  }

  async #send() {
    if (element("chat-send").disabled) return;
    const text = this.#typedText();
    element("chat-text").value = "";
    this.#showSize();
    element("chat-text").focus();
    try {
      await this.messenger.send(this.contact, splitText(text));
    } catch (error) {
      if (element("chat-text").value === "") element("chat-text").value = text;
      this.#showSize();
      this.onProblem("The message could not be saved and was not sent: " + error.message);
    }
  }
}
