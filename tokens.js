/*
 * tokens.js - the sections "My token" and "Contacts" of the page.
 *
 * Tokens are only passed on to the board. They are not saved in the browser and
 * are removed from the page as soon as they are no longer shown.
 */
import { BoardError } from "./board.js";
import { splitLine } from "./protocol.js";
import {
  generateToken, groupToken, nameProblem, normalizeName, normalizeToken, tokenProblem,
} from "./token-format.js";

const element = (id) => document.getElementById(id);

/** Texts for the reasons that the board gives, see commands.h. */
const REASONS = {
  "bad token": "The board refuses this token: 12 to 32 characters, only A–Z and 0–9.",
  "bad name": "The board refuses this name: 1 to 40 bytes.",
  "duplicate": "One of your contacts already has this token.",
  "own token": "This is your own token. Enter the token of the other person.",
  "list full": "The list is full: the board stores 32 contacts.",
  "unknown contact": "The board does not have this contact any more. Connect again to update the list.",
  "storage": "The board could not write to its memory. Nothing was changed.",
};

function describe(error) {
  return error instanceof BoardError ? (REASONS[error.reason] ?? error.message) : error.message;
}

export class TokenScreens {
  /** onOpen(number, name): the user wants to chat with this contact.
   *  onRenamed(number, name), onForgotten(number): changed on the board.
   *  onList(contacts): the list from the board is complete or has changed. */
  constructor(board, { onOpen, onRenamed, onForgotten, onList }) {
    this.board = board;
    this.onOpen = onOpen;
    this.onRenamed = onRenamed;
    this.onForgotten = onForgotten;
    this.onList = onList;
    this.expected = 0;                // contacts announced by the board
    this.unread = new Map();          // number (text) -> unread messages
    this.contacts = new Map();        // number (text) -> name
    this.ownTokenSet = false;
    this.#connectButtons();
    this.reset();
  }

  /** Not connected: the names stay, so that the chats can be read. Everything
   *  that needs the board disappears. */
  reset() {
    this.ownTokenSet = false;
    this.#hideOwnToken();
    element("own-form").hidden = true;
    for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
    this.#draw();
  }

  /** After READY. The contacts follow as CONTACT lines. */
  start({ ownTokenSet }) {
    this.ownTokenSet = ownTokenSet;
    element("own-form").hidden = ownTokenSet;
    this.#draw();
  }

  /** Shows the names that the browser remembers from the last connection. */
  showRemembered(contacts) {
    this.contacts = contacts;
    this.#draw();
  }

  receiveLine(line) {
    if (line.startsWith("READY,")) {
      const [, , ownTokenSet, count] = line.split(",");
      this.contacts = new Map();                 // the CONTACT lines follow
      this.expected = Number(count);
      // A board without token and contacts is new, or its memory cannot be read.
      // Then the remembered names stay as they are.
      if (this.expected === 0 && ownTokenSet === "1") this.onList(this.contacts);
      return;
    }
    if (!line.startsWith("CONTACT,")) return;
    const [, number, name] = splitLine(line, 3);
    this.contacts.set(number, name);
    this.onRenamed(number, name);
    if (this.contacts.size >= this.expected) this.onList(this.contacts);
    this.#draw();
  }

  /** counts: number of the contact -> unread messages. */
  showUnread(counts) {
    this.unread = counts;
    this.#draw();
  }

  /* ---------------- drawing ---------------- */

  #draw() {
    const connected = this.board.connected;
    element("needs-board").hidden = connected;
    element("own-section").hidden = !connected;
    element("contacts-section").hidden = !connected && this.contacts.size === 0;
    element("contact-add").hidden = !connected;
    element("own-saved").hidden = !this.ownTokenSet || !element("own-form").hidden;
    element("own-cancel").hidden = !this.ownTokenSet;
    element("own-warning").hidden = !this.ownTokenSet;

    const names = [...this.contacts].sort((a, b) => a[1].localeCompare(b[1]));
    element("contact-list").replaceChildren(...names.map(([number, name]) => this.#contactRow(number, name)));
    element("no-contacts").hidden = names.length > 0;
  }

  #contactRow(number, name) {
    const row = document.createElement("li");
    const open = document.createElement("button");
    open.className = "open";
    open.addEventListener("click", () => this.onOpen(number, name));
    const label = document.createElement("span");
    label.className = "name";
    label.dir = "auto";
    label.textContent = name;
    open.append(label);
    const unread = this.unread.get(number);
    if (unread) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = unread + " new";
      open.append(badge);
    }
    const chat = document.createElement("button");
    chat.className = "primary";
    chat.textContent = "Chat";
    chat.setAttribute("aria-label", "Chat with " + name);
    chat.addEventListener("click", () => this.onOpen(number, name));
    const edit = document.createElement("button");
    edit.hidden = !this.board.connected;
    edit.className = "edit";
    edit.textContent = "Edit";
    edit.setAttribute("aria-label", "Edit " + name);
    edit.addEventListener("click", () => this.#openContact(number));
    row.append(open, chat, edit);
    return row;
  }

  #hideOwnToken() {
    element("own-shown").textContent = "";
    element("own-show").textContent = "Show";
    element("own-input").value = "";
    element("own-error").textContent = "";
  }

  /* ---------------- own token ---------------- */

  async #toggleOwnToken() {
    if (element("own-shown").textContent !== "") {
      this.#hideOwnToken();
      return;
    }
    try {
      const answer = await this.board.request("OWN?", (line) => line.startsWith("OWN,"));
      element("own-shown").textContent = groupToken(splitLine(answer, 2)[1]);
      element("own-show").textContent = "Hide";
    } catch (error) {
      element("own-shown").textContent = "";
      element("own-error").textContent = describe(error);
    }
  }

  async #saveOwnToken() {
    const token = normalizeToken(element("own-input").value);
    const problem = tokenProblem(token);
    element("own-error").textContent = problem;
    if (problem) return;
    try {
      await this.board.request("OWN," + token, (line) => line === "OK,OWN");
    } catch (error) {
      element("own-error").textContent = describe(error);
      return;
    }
    this.ownTokenSet = true;
    element("own-form").hidden = true;
    this.#hideOwnToken();
    this.#draw();
  }

  /* ---------------- contacts ---------------- */

  /** number = null: new contact. */
  #openContact(number) {
    const isNew = number === null;
    this.edited = number;
    element("contact-title").textContent = isNew ? "Add contact" : "Edit contact";
    element("contact-name").value = isNew ? "" : this.contacts.get(number);
    element("contact-token").value = "";
    element("contact-token-label").textContent = isNew ? "Their token" : "New token (leave empty to keep the old one)";
    this.#hideContactToken();
    element("contact-saved").hidden = isNew;
    element("contact-forget").hidden = isNew;
    element("contact-confirm").hidden = true;
    element("contact-error").textContent = "";
    element("contact-dialog").showModal();
  }

  #hideContactToken() {
    element("contact-shown").textContent = "";
    element("contact-show").textContent = "Show saved token";
  }

  async #toggleContactToken() {
    if (element("contact-shown").textContent !== "") {
      this.#hideContactToken();
      return;
    }
    try {
      const answer = await this.board.request("TOKEN?," + this.edited, (line) => line.startsWith("TOKEN,"));
      if (!element("contact-dialog").open) return;          // closed meanwhile
      element("contact-shown").textContent = groupToken(splitLine(answer, 3)[2]);
      element("contact-show").textContent = "Hide saved token";
    } catch (error) {
      element("contact-error").textContent = describe(error);
    }
  }

  /** Name and token are two commands. If the second one fails, the dialog stays
   *  open and says why; what the first one changed is already saved. */
  async #saveContact() {
    const name = normalizeName(element("contact-name").value);
    const token = normalizeToken(element("contact-token").value);
    const isNew = this.edited === null;
    const problem = nameProblem(name) || (isNew || token !== "" ? tokenProblem(token) : "");
    element("contact-error").textContent = problem;
    if (problem) return;

    const isContact = (line) => line.startsWith("CONTACT,");
    try {
      if (isNew) {
        await this.board.request("ADD," + token + "," + name, isContact);
      } else {
        if (token !== "") await this.board.request("RETOKEN," + this.edited + "," + token, isContact);
        if (name !== this.contacts.get(this.edited)) {
          await this.board.request("NAME," + this.edited + "," + name, isContact);
        }
      }
    } catch (error) {
      element("contact-error").textContent = describe(error);
      return;
    }
    element("contact-dialog").close();
  }

  async #forgetContact() {
    try {
      await this.board.request("FORGET," + this.edited, (line) => line === "OK,FORGET");
    } catch (error) {
      element("contact-error").textContent = describe(error);
      return;
    }
    this.contacts.delete(this.edited);
    this.expected = 0;                           // the list is complete already
    this.onList(this.contacts);
    element("contact-dialog").close();
    this.#draw();
    this.onForgotten(this.edited);
  }

  /* ---------------- buttons ---------------- */

  #connectButtons() {
    /** Runs the action once, even if the button is pressed twice. */
    const once = (action) => {
      let running = false;
      return async (event) => {
        event.preventDefault();
        if (running) return;
        running = true;
        try { await action(); } finally { running = false; }
      };
    };
    element("own-show").addEventListener("click", once(() => this.#toggleOwnToken()));
    element("own-form").addEventListener("submit", once(() => this.#saveOwnToken()));
    element("own-change").addEventListener("click", () => {
      this.#hideOwnToken();
      element("own-form").hidden = false;
      this.#draw();
      element("own-input").focus();
    });
    element("own-cancel").addEventListener("click", () => {
      this.#hideOwnToken();
      element("own-form").hidden = true;
      this.#draw();
    });
    element("own-generate").addEventListener("click", () => {
      element("own-input").value = groupToken(generateToken());
      element("own-error").textContent = "";
    });

    element("contact-add").addEventListener("click", () => this.#openContact(null));
    element("contact-form").addEventListener("submit", once(() => this.#saveContact()));
    element("contact-show").addEventListener("click", once(() => this.#toggleContactToken()));
    element("contact-cancel").addEventListener("click", () => element("contact-dialog").close());
    element("contact-forget").addEventListener("click", () => {
      element("contact-confirm").hidden = false;
      element("contact-forget").hidden = true;
    });
    element("contact-forget-yes").addEventListener("click", once(() => this.#forgetContact()));
    // Do not leave a token in a closed dialog.
    element("contact-dialog").addEventListener("close", () => {
      element("contact-token").value = "";
      this.#hideContactToken();
    });
  }
}
