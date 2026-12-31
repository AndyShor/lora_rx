/*
 * app.js - the messenger page: connects the board with the screens.
 *
 *   board.js      lines to and from the board
 *   store.js      chat history in this browser
 *   messenger.js  sending and receiving
 *   tokens.js     screens "My token" and "Contacts"
 *   chat.js       screen with one chat
 *   offline.js    keeps the page usable without internet
 */
import { Board } from "./board.js";
import { ChatScreen } from "./chat.js";
import { Messenger } from "./messenger.js";
import { keepPageOffline } from "./offline.js";
import { Store } from "./store.js";
import { TokenScreens } from "./tokens.js";
import {
  HAS_SERIAL, HAS_USB, chooseBoard, defaultMethod, knownBoard, methodName, onBoardPluggedIn,
} from "./transport.js";
import { PAGE_VERSION } from "./version.js";

const FIRMWARE = "step6-inbox";      // FIRMWARE_NAME in commands.c

const element = (id) => document.getElementById(id);

let method = defaultMethod();
let busy = true;                         // until start() is through

let store, messenger, chat;              // set in start()

const board = new Board({
  takeMessages: true,
  onLine: (line) => {
    screens.receiveLine(line);
    messenger.receiveLine(line);
    if (line.startsWith("ERR,STORAGE,")) {
      showProblem("The board cannot read its memory (" + line.slice("ERR,STORAGE,".length) +
        "). Token and contacts are not available. See README.md, section \"If the board cannot read its memory\".");
    }
    if (line.startsWith("ERR,INBOX,")) {
      showProblem("The board cannot store received messages (" + line.slice("ERR,INBOX,".length) +
        "). Sending works, but others see \"failed\". See README.md, section \"If the board cannot store messages\".");
    }
  },
  onLost: (reason) => {
    disconnected();
    setStatus(reason, "error");
    refresh();
  },
});

const screens = new TokenScreens(board, {
  onOpen: openChat,
  onList: (contacts) => store.saveNames(contacts).catch(showError),
  onRenamed: (contact, name) => { if (chat?.contact === contact) chat.setName(name); },
  onForgotten: (contact) => messenger.forgetContact(contact).then(showUnread).catch(showError),
});

/** The board is gone: an open chat stays readable, but nothing can be sent. */
function disconnected() {
  screens.reset();
  chat.setCanSend(false);
  messenger.stop();
}

function showProblem(text) {
  element("problem").textContent = text;
}

function showError(error) {
  showProblem(error.message);
}

async function showUnread() {
  screens.showUnread(await store.countUnread());
}

/* ---------------- chat screen ---------------- */

/** The browser's "back" (on phones a swipe or button) closes the chat, too. */
function openChat(contact, name) {
  history.pushState({ chat: true }, "");
  element("home").hidden = true;
  chat.open(contact, name).catch(showError);
}
window.addEventListener("popstate", () => {
  chat.close();
  element("home").hidden = false;
  showUnread().catch(showError);
});

/* ---------------- connection ---------------- */

function setStatus(text, state = "") {
  element("status").textContent = text;
  element("dot").className = state;             // "", "ok", "wait" or "error"
}

function refresh() {
  element("connect").textContent = board.connected ? "Disconnect" : "Connect";
  element("connect").disabled = busy || !method || !window.isSecureContext;
  element("switch").hidden = !(HAS_SERIAL && HAS_USB) || board.connected;
  element("switch").disabled = busy;
  element("switch").textContent = "Use " + methodName(method === "usb" ? "serial" : "usb") + " instead";
}

async function open(chosen) {
  setStatus("connecting", "wait");
  showProblem("");
  const ready = await board.open(method, chosen);
  if (ready.firmware !== FIRMWARE) {
    showProblem("The board runs the firmware \"" + ready.firmware + "\", this page needs \"" + FIRMWARE +
      "\". Flash the firmware from the same package.");
  }
  screens.start(ready);
  chat.setCanSend(true);
  setStatus("connected", "ok");
}

/** Runs one connecting or disconnecting action at a time. */
async function exclusively(action) {
  if (busy) return;
  busy = true;
  refresh();
  try {
    await action();
  } catch (error) {
    disconnected();
    setStatus(error.name === "NotFoundError" ? "no board selected" : "failed: " + error.message, "error");
  }
  busy = false;
  refresh();
}

element("connect").addEventListener("click", () => exclusively(async () => {
  if (board.connected) {
    await board.close();
    disconnected();
    setStatus("not connected");
  } else {
    setStatus("choose the board in the browser's list", "wait");
    await open(await chooseBoard(method));
  }
}));

element("switch").addEventListener("click", () => {
  method = method === "usb" ? "serial" : "usb";
  setStatus("not connected, method: " + methodName(method));
  refresh();
});

/** Connects without a click to a board that was allowed before. */
async function connectToKnownBoard() {
  if (board.connected || busy) return;
  const known = await knownBoard(method).catch(() => undefined);
  if (known) await exclusively(() => open(known));
}

async function start() {
  if (!window.isSecureContext) {
    throw new Error("open this page through https:// or http://localhost; USB is blocked on other addresses");
  }
  if (!method) throw new Error("this browser has neither WebUSB nor Web Serial");

  store = await Store.open().catch((error) => {
    throw new Error("the browser does not allow this page to save the chats (" + error.message + ")");
  });
  await store.failUnfinished();
  messenger = new Messenger(board, store, {
    onChange: (message) => {
      chat.update(message).then(() => message.unread && showUnread()).catch(showError);
    },
    onProblem: showProblem,
  });
  chat = new ChatScreen(messenger, { onClose: () => history.back(), onProblem: showProblem });
  screens.showRemembered(await store.loadNames());
  await showUnread();

  setStatus("not connected");
  onBoardPluggedIn(() => setTimeout(connectToKnownBoard, 500));     // as in LoRa RX v6
  busy = false;
  refresh();
  connectToKnownBoard();
}
element("version").textContent = PAGE_VERSION;
start().catch((error) => setStatus(error.message, "error"));

keepPageOffline((useIt) => {
  element("update").hidden = false;
  element("update-now").addEventListener("click", useIt);
}).catch((error) => showProblem("This page could not be saved for offline use: " + error.message));

// Asks the browser not to delete the chats when space runs out. Only as an
// installed app, because some browsers show a question for this.
if (matchMedia("(display-mode: standalone)").matches) navigator.storage?.persist?.();
