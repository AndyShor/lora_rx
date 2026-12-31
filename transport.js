/*
 * transport.js - the USB connection to the board: bytes in, bytes out.
 *
 * Opening, reading and closing follow the tested LoRa RX v6 app step by step.
 * New here: write().
 *
 *   Desktop  Web Serial: opens the serial port of the operating system.
 *   Android  WebUSB: claims the board's two serial (CDC) interfaces itself.
 *
 * openSerial() and openUsb() both return a connection:
 *   { kind, write(bytes), close() }
 * and report through the handlers:
 *   onBytes(Uint8Array)   data from the board
 *   onLost(reason)        connection ended without close()
 */

const MAX_READ_ERRORS = 5;
const BOARD_VENDOR_ID = 0x303a;    // Espressif

const IS_ANDROID = navigator.userAgentData
  ? navigator.userAgentData.platform === "Android"
  : /Android/i.test(navigator.userAgent);

export const HAS_SERIAL = "serial" in navigator;
export const HAS_USB = "usb" in navigator;

/** "usb", "serial" or null if the browser supports neither. */
export function defaultMethod() {
  if (IS_ANDROID && HAS_USB) return "usb";
  if (HAS_SERIAL) return "serial";
  return HAS_USB ? "usb" : null;
}

/** Shows the browser's device list. Must be called from a click. */
export function chooseBoard(method) {
  return method === "usb"
    ? navigator.usb.requestDevice({ filters: [{ vendorId: BOARD_VENDOR_ID }] })
    : navigator.serial.requestPort();   // no filter: every serial port is listed
}

/** A board that the user has already allowed for this page, or undefined. */
export async function knownBoard(method) {
  if (method === "usb") {
    const devices = await navigator.usb.getDevices();
    return devices.find((d) => d.vendorId === BOARD_VENDOR_ID);
  }
  const ports = await navigator.serial.getPorts();
  return ports.find((p) => p.getInfo().usbVendorId === BOARD_VENDOR_ID);
}

/** Calls action whenever an allowed board is plugged in. */
export function onBoardPluggedIn(action) {
  if (HAS_USB) navigator.usb.addEventListener("connect", action);
  if (HAS_SERIAL) navigator.serial.addEventListener("connect", action);
}

export function openBoard(method, board, handlers) {
  return method === "usb" ? openUsb(board, handlers) : openSerial(board, handlers);
}

export function methodName(method) {
  return method === "usb" ? "WebUSB" : "Web Serial";
}

/** Runs writes one after another, in the order they were requested. */
function inOrder(writeOnce) {
  let previous = Promise.resolve();
  return (bytes) => {
    const current = previous.then(() => writeOnce(bytes));
    previous = current.catch(() => {});   // a failed write must not block the next
    return current;
  };
}

/* ---------------- Web Serial (desktop) ---------------- */

async function openSerial(port, handlers) {
  // The baud rate has no effect on this USB port, but the API requires one.
  await port.open({ baudRate: 115200 });

  let alive = true;
  let reader = null;
  let errorsInARow = 0;

  async function readLoop() {
    while (alive && port.readable && errorsInARow < MAX_READ_ERRORS) {
      try {
        reader = port.readable.getReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) handlers.onBytes(value);
          errorsInARow = 0;
        }
      } catch {
        // After a non-fatal error port.readable gives a fresh stream; after a
        // fatal one it is null and the loop ends. The limit and the pause keep
        // the page alive if a browser hands out a broken stream again and again.
        errorsInARow++;
        await new Promise((resolve) => setTimeout(resolve, 50));
      } finally {
        try { reader.releaseLock(); } catch {}
      }
    }
    if (alive) {
      alive = false;
      handlers.onLost("serial port closed (board unplugged or reset)");
    }
  }
  readLoop();

  return {
    kind: "Web Serial",
    write: inOrder(async (bytes) => {
      const writer = port.writable.getWriter();
      try { await writer.write(bytes); } finally { writer.releaseLock(); }
    }),
    async close() {
      alive = false;
      try { await reader?.cancel(); } catch {}
      try { await port.close(); } catch {}
    },
  };
}

/* ---------------- WebUSB (Android) ---------------- */

/** Finds the serial control interface and the data interface with its two
 *  endpoints: "in" = board to phone, "out" = phone to board. */
function findSerialInterfaces(device) {
  const found = { control: null, data: null, alternate: null, input: null, output: null };
  for (const usbInterface of device.configuration.interfaces) {
    for (const alternate of usbInterface.alternates) {
      if (!found.control && alternate.interfaceClass === 0x02 && alternate.interfaceSubclass === 0x02) {
        found.control = usbInterface;
      }
      if (!found.data && alternate.interfaceClass === 0x0a) {
        const bulk = (direction) =>
          alternate.endpoints.find((e) => e.type === "bulk" && e.direction === direction);
        if (bulk("in") && bulk("out")) {
          Object.assign(found, {
            data: usbInterface, alternate, input: bulk("in"), output: bulk("out"),
          });
        }
      }
    }
  }
  return found;
}

async function openUsb(device, handlers) {
  await device.open();
  let usb;
  try {
    if (device.configuration === null) await device.selectConfiguration(1);
    usb = findSerialInterfaces(device);
    if (!usb.data) throw new Error("no serial data interface found on this device");

    // Control interface first: on Android this makes Chrome detach the system's
    // serial driver, which also frees the data interface.
    if (usb.control) await device.claimInterface(usb.control.interfaceNumber);
    await device.claimInterface(usb.data.interfaceNumber);
    if (usb.alternate.alternateSetting !== 0) {
      await device.selectAlternateInterface(usb.data.interfaceNumber, usb.alternate.alternateSetting);
    }
  } catch (error) {
    await device.close().catch(() => {});
    throw error;
  }

  // Signals DTR and RTS together, as Linux does when it opens a serial port.
  async function setLineState(value) {
    if (!usb.control) return;
    await device.controlTransferOut({
      requestType: "class", recipient: "interface",
      request: 0x22, value, index: usb.control.interfaceNumber,
    });
  }
  // The tested app also continued when this request failed.
  await setLineState(0x03).catch(() => {});

  let alive = true;

  async function readLoop() {
    while (alive) {
      try {
        const result = await device.transferIn(usb.input.endpointNumber, usb.input.packetSize || 64);
        if (result.status === "stall") {
          await device.clearHalt("in", usb.input.endpointNumber);
        } else if (result.data && result.data.byteLength) {
          handlers.onBytes(new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength));
        }
      } catch (error) {
        if (alive) {
          alive = false;
          handlers.onLost("USB read stopped (" + error.message + ")");
        }
      }
    }
  }
  readLoop();

  return {
    kind: "WebUSB",
    write: inOrder(async (bytes) => {
      const result = await device.transferOut(usb.output.endpointNumber, bytes);
      if (result.status === "stall") await device.clearHalt("out", usb.output.endpointNumber);
      if (result.status !== "ok" || result.bytesWritten !== bytes.length) {
        throw new Error("USB write failed: " + result.status + ", " + result.bytesWritten + " of " + bytes.length + " bytes");
      }
    }),
    async close() {
      alive = false;
      try { await setLineState(0x00); } catch {}
      try { await device.close(); } catch {}
    },
  };
}
