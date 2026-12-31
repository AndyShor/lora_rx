/*
 * tests.js - the test page: runs the automatic tests of the steps so far.
 */
import { Board } from "./board.js";
import { CONTACT_TESTS } from "./contact-tests.js";
import { TESTS as USB_TESTS } from "./echo-tests.js";
import { MESSAGE_TESTS } from "./message-tests.js";
import { TEXT_MAX_BYTES, byteLength, cleanText } from "./protocol.js";
import { keepPageOffline } from "./offline.js";
import { PAGE_VERSION } from "./version.js";
import { HAS_SERIAL, HAS_USB, chooseBoard, defaultMethod, methodName } from "./transport.js";

const MAX_LOG_LINES = 300;

const element = (id) => document.getElementById(id);

let method = defaultMethod();
let busy = false;           // connecting or testing

const listeners = new Set();        // see testBoard.listen()

const board = new Board({
  onLog: log,
  onLine: (line) => listeners.forEach((listener) => listener(line)),
  onLost: (reason) => {
    setStatus(reason, "error");
    refresh();
  },
});

/** What the tests use: ERR lines are answers here, not errors. */
const testBoard = {
  request: (line, timeoutMs) => board.request(line, () => true, timeoutMs),
  requestRaw: (pieces) => board.requestRaw(pieces),
  /** Calls listener(line) for every line. Returns a function that ends it. */
  listen: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/* ---------------- page ---------------- */

function setStatus(text, state = "") {
  element("status").textContent = text;
  element("dot").className = state;       // "", "ok", "wait" or "error"
}

function log(text) {
  const row = document.createElement("div");
  row.textContent = text;
  element("log").append(row);
  while (element("log").childElementCount > MAX_LOG_LINES) element("log").firstChild.remove();
  element("log").scrollTop = element("log").scrollHeight;
}

function refresh() {
  element("connect").textContent = board.connected ? "Disconnect" : "Connect";
  element("connect").disabled = busy || !method || !window.isSecureContext;
  for (const id of ["run-usb", "run-contacts", "run-messages", "send"]) {
    element(id).disabled = busy || !board.connected;
  }
  element("switch").hidden = !(HAS_SERIAL && HAS_USB) || board.connected;
  element("switch").disabled = busy;
  element("switch").textContent = "Use " + methodName(method === "usb" ? "serial" : "usb") + " instead";
}

function addResult(state, name, note) {
  const row = document.createElement("li");
  const show = (newState, newNote) => {
    const word = { ok: "PASS", wait: "…", error: "FAIL" }[newState];
    row.className = newState;
    row.textContent = word + "  " + name + (newNote ? ": " + newNote : "");
  };
  show(state, note);
  element("results").append(row);
  return show;
}

/* ---------------- connect ---------------- */

element("connect").addEventListener("click", async () => {
  busy = true;
  refresh();
  try {
    if (board.connected) {
      await board.close();
      setStatus("not connected");
    } else {
      setStatus("choose the board in the browser's list", "wait");
      const chosen = await chooseBoard(method);
      setStatus("connecting", "wait");
      const { kind, firmware, contacts, storedParts } = await board.open(method, chosen);
      setStatus("connected by " + kind + ", firmware: " + firmware + ", contacts: " + contacts +
        ", waiting message parts: " + storedParts, "ok");
    }
  } catch (error) {
    setStatus(error.name === "NotFoundError" ? "no board selected" : "failed: " + error.message, "error");
    log("[page] " + error.name + ": " + error.message);
  }
  busy = false;
  refresh();
});

element("switch").addEventListener("click", () => {
  method = method === "usb" ? "serial" : "usb";
  setStatus("not connected, method: " + methodName(method));
  refresh();
});

/* ---------------- tests ---------------- */

async function runTests(tests) {
  busy = true;
  refresh();
  element("results").replaceChildren();
  let failed = 0;
  let done = 0;
  for (const [name, test, options] of tests) {
    done++;
    const show = addResult("wait", name, "running");
    try {
      show("ok", await test(testBoard));
    } catch (error) {
      failed++;
      show("error", error.message);
      if (!board.connected || options?.stopOnFailure) break;
      // Let late answers arrive now, so they don't disturb the next test.
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  const skipped = tests.length - done;
  const summary = failed === 0
    ? "all " + tests.length + " tests passed"
    : failed + " failed" + (skipped > 0 ? ", " + skipped + " not run" : "");
  addResult(failed === 0 ? "ok" : "error", "Summary", summary);
  busy = false;
  refresh();
}
element("run-usb").addEventListener("click", () => runTests(USB_TESTS));
element("run-contacts").addEventListener("click", () => runTests(CONTACT_TESTS));
element("run-messages").addEventListener("click", () => runTests(MESSAGE_TESTS));

/* ---------------- typed text ---------------- */

element("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || !board.connected) return;
  const text = cleanText(element("text").value);
  const size = byteLength(text);
  if (size === 0) return;
  if (size > TEXT_MAX_BYTES) {
    addResult("error", "Typed text", size + " bytes, limit is " + TEXT_MAX_BYTES);
    return;
  }
  busy = true;
  refresh();
  try {
    const answer = await testBoard.request("ECHO," + text);
    const same = answer === "ECHO," + size + "," + text;
    addResult(same ? "ok" : "error", "Typed text", (same ? "came back unchanged: " : "got: ") + answer);
    if (same) element("text").value = "";
  } catch (error) {
    addResult("error", "Typed text", error.message);
  }
  busy = false;
  refresh();
  showSize();
  element("text").focus();
});

function showSize() {
  const left = TEXT_MAX_BYTES - byteLength(cleanText(element("text").value));
  element("size").textContent = left + " bytes left";
  element("size").className = left < 0 ? "error" : "";
}
element("text").addEventListener("input", showSize);

/* ---------------- start ---------------- */

element("version").textContent = "version " + PAGE_VERSION;
keepPageOffline().catch((error) => log("[page] not saved for offline use: " + error.message));
if (!window.isSecureContext) {
  setStatus("open this page through https:// or http://localhost; USB is blocked on other addresses", "error");
} else if (!method) {
  setStatus("this browser has neither WebUSB nor Web Serial", "error");
} else {
  setStatus("not connected, method: " + methodName(method));
}
showSize();
refresh();
