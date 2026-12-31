/*
 * store.js - what the browser remembers, in IndexedDB: the chat history, and the
 * names of the contacts, so that the chats can be read without the board.
 * Tokens are never stored here.
 * No page elements and no USB in this file.
 *
 * One entry per message, sent or received:
 *   id          number, rises with every new entry. For sent messages it is also
 *               the <id> in the USB protocol
 *   contact     number of the contact as text, as in the USB protocol
 *   direction   "out" or "in"
 *   time        seconds since 1970, from the sender
 *   parts       array of texts; null = part not received yet
 * Only "out":
 *   state       "queued", "sending", "delivered" or "failed"
 *   delivered   array: true for each part that the other board has confirmed
 * Only "in":
 *   signal      strength of the weakest part in dBm
 *   snr         signal to noise ratio of that part in dB
 *   unread      1 until the chat is opened, then missing
 *
 * Contact, direction and time together are unique. That is how a repeated part
 * is recognised, and how parts of one message find each other.
 *
 * Contacts: { contact, name }, the list of the board that was connected last.
 */
const VERSION = 2;         // 1: without contacts (steps 5 and 6)

/** Creates what is missing in a database of an older version, or everything. */
function upgrade(database, oldVersion) {
  if (oldVersion < 1) {
    const messages = database.createObjectStore("messages", { keyPath: "id", autoIncrement: true });
    messages.createIndex("key", ["contact", "direction", "time"], { unique: true });
    messages.createIndex("contact", "contact");
    messages.createIndex("unread", "unread");        // contains only entries that have this field
  }
  if (oldVersion < 2) database.createObjectStore("contacts", { keyPath: "contact" });
}

/** IndexedDB request -> promise. */
function done(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export class Store {
  /** Opens the database and creates it if necessary. */
  static async open(name = "lora-messenger") {
    const request = indexedDB.open(name, VERSION);
    request.onupgradeneeded = (event) => upgrade(request.result, event.oldVersion);
    const blocked = new Promise((_, reject) => {
      request.onblocked = () => reject(new Error("close all other tabs with this page, then load it again"));
    });
    const database = await Promise.race([done(request), blocked]);
    // A newer page in another tab wants to change the database: do not block it.
    database.onversionchange = () => database.close();
    return new Store(database);
  }

  constructor(database) {
    this.database = database;
  }

  close() {
    this.database.close();
  }

  /** Runs work(objectStore) in one transaction: all of it is saved, or nothing.
   *  Resolves with the result of work after the browser has saved it. */
  async #change(work, name = "messages") {
    // "strict": the browser reports success only after writing to the disk.
    const transaction = this.database.transaction(name, "readwrite", { durability: "strict" });
    const finished = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error ?? new Error("history could not be saved"));
    });
    finished.catch(() => {});             // reported below; this avoids a second report
    let result;
    try {
      result = await work(transaction.objectStore(name));
    } catch (error) {
      try { transaction.abort(); } catch {}   // already ended
      throw error;
    }
    await finished;
    return result;
  }

  #read() {
    return this.database.transaction("messages").objectStore("messages");
  }

  /** Saves a new message to a contact and returns the entry.
   *  Two messages in the same second get different times. */
  addOutgoing(contact, parts, now = Math.floor(Date.now() / 1000)) {
    return this.#change(async (messages) => {
      const earlier = IDBKeyRange.bound([contact, "out", 0], [contact, "out", Infinity]);
      const last = await done(messages.index("key").openCursor(earlier, "prev"));
      const message = {
        contact,
        direction: "out",
        time: last ? Math.max(now, last.value.time + 1) : now,
        parts,
        state: "queued",
        delivered: parts.map(() => false),
      };
      message.id = await done(messages.add(message));
      return message;
    });
  }

  /** Saves a received part. Returns the whole message, or null if this part was
   *  there already or does not fit to the other parts. */
  addIncoming({ contact, time, part, parts, signal, snr, text }) {
    return this.#change(async (messages) => {
      const known = await done(messages.index("key").get([contact, "in", time]));
      const message = known ?? {
        contact, direction: "in", time, parts: Array(parts).fill(null), signal, snr,
      };
      if (message.parts.length !== parts || message.parts[part - 1] !== null) return null;

      message.parts[part - 1] = text;
      message.unread = 1;
      if (signal < message.signal) Object.assign(message, { signal, snr });
      message.id = await done(messages.put(message));
      return message;
    });
  }

  /** Saves a changed entry. */
  save(message) {
    return this.#change((messages) => done(messages.put(message)));
  }

  /** All messages of a contact, in the order in which they were saved. */
  async list(contact) {
    return done(this.#read().index("contact").getAll(contact));
  }

  /** Contact -> number of unread messages. */
  async countUnread() {
    const counts = new Map();
    for (const { contact } of await done(this.#read().index("unread").getAll())) {
      counts.set(contact, (counts.get(contact) ?? 0) + 1);
    }
    return counts;
  }

  markRead(contact) {
    return this.#change(async (messages) => {
      for (const message of await done(messages.index("unread").getAll())) {
        if (message.contact !== contact) continue;
        delete message.unread;
        await done(messages.put(message));
      }
    });
  }

  /** Messages that were not finished when the page was closed. */
  failUnfinished() {
    return this.#change(async (messages) => {
      for (const message of await done(messages.getAll())) {
        if (message.state !== "queued" && message.state !== "sending") continue;
        message.state = "failed";
        await done(messages.put(message));
      }
    });
  }

  /** Replaces the remembered names. names: Map of contact -> name. */
  saveNames(names) {
    return this.#change(async (contacts) => {
      await done(contacts.clear());
      for (const [contact, name] of names) await done(contacts.put({ contact, name }));
    }, "contacts");
  }

  /** The remembered names as Map of contact -> name. */
  async loadNames() {
    const contacts = this.database.transaction("contacts").objectStore("contacts");
    return new Map((await done(contacts.getAll())).map(({ contact, name }) => [contact, name]));
  }

  /** Deletes the whole chat with a contact. */
  removeContact(contact) {
    return this.#change(async (messages) => {
      for (const id of await done(messages.index("contact").getAllKeys(contact))) {
        await done(messages.delete(id));
      }
    });
  }
}
