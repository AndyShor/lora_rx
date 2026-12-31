/*
 * app.js - the messenger page: connects the board with the screens.
 * Step 4: own token and contacts. The chat follows in steps 5 to 7.
 */
import { Board } from "./board.js";
import { TokenScreens } from "./tokens.js";
import {
  HAS_SERIAL, HAS_USB, chooseBoard, defaultMethod, knownBoard, methodName, onBoardPluggedIn,
} from "./transport.js";

const element = (id) => document.getElementById(id);

let method = defaultMethod();
let busy = false;

const board = new Board({
  onLine: (line) => {
    screens.receiveLine(line);
    if (line.startsWith("ERR,STORAGE,")) {
      element("storage-error").textContent =
        "The board cannot read its memory (" + line.slice("ERR,STORAGE,".length) +
        "). Token and contacts are not available. See README.md, section \"If the board cannot read its memory\".";
    }
  },
  onLost: (reason) => {
    screens.reset();
    setStatus(reason, "error");
    refresh();
  },
});
const screens = new TokenScreens(board);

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
  element("storage-error").textContent = "";
  const ready = await board.open(method, chosen);
  screens.start(ready);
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
    screens.reset();
    setStatus(error.name === "NotFoundError" ? "no board selected" : "failed: " + error.message, "error");
  }
  busy = false;
  refresh();
}

element("connect").addEventListener("click", () => exclusively(async () => {
  if (board.connected) {
    await board.close();
    screens.reset();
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

if (!window.isSecureContext) {
  setStatus("open this page through https:// or http://localhost; USB is blocked on other addresses", "error");
} else if (!method) {
  setStatus("this browser has neither WebUSB nor Web Serial", "error");
} else {
  setStatus("not connected");
  onBoardPluggedIn(() => setTimeout(connectToKnownBoard, 500));     // as in LoRa RX v6
  connectToKnownBoard();
}
refresh();
