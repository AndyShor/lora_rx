/*
 * sw.js - service worker: the page opens without internet.
 *
 * The browser keeps one complete set of files and always answers from it. A new
 * version is first loaded completely in the background; it is used only after
 * the user has pressed "Update now" or all tabs with the page were closed. So
 * files of two versions are never mixed.
 *
 * Each file is accepted only if its SHA-256 value is the one listed here. After
 * an upload, GitHub Pages can deliver old files for some minutes. Then nothing
 * is installed, the old version stays, and the browser tries again later.
 */

/* ---- written by tools/make_sw.py, do not change by hand ---- */
const BUILD = "7.1-fff131ed";
const FILES = {
  "app.js": "sha256-oQV1vWOy3KyGDcABm36YESUdr3Emn48RHQCwILCU9qo=",
  "board.js": "sha256-rKd28i1nhNcU/aQ7EsKHxH/dtgrxFyQ6WtCT2W0POqk=",
  "chat.js": "sha256-hY2SwRrqIy0AMNSTE00tILYxyBCDr/r0cP4poLpZnRk=",
  "contact-tests.js": "sha256-4fa6Ci3oZgbluy61eUJbCDO2xCyarY+OeIXKVoWyKZw=",
  "echo-tests.js": "sha256-kjijDCLgH4OAodD06qVRL/I4J6GrncNbh8Z6B6YHlFY=",
  "icon-192.png": "sha256-wtQD4XP4oFV/J92oeB724BbjzPvbSMXLtBWV9aXiwdc=",
  "icon-512.png": "sha256-tD22AtFFvW1UgjggFPBiaraqEKxLAniuA8LDFCeyRZ0=",
  "icon-maskable-512.png": "sha256-xS+NcstPiAMl02SsAnaJKCM8L/A7GorJKD7bMimde6s=",
  "index.html": "sha256-TGRQNqzipCuEv8ner9fGC8RTvWa0YN6hACtLB4MBtic=",
  "manifest.json": "sha256-FNVJxhV1sUKL6D3Jyg/T8fyblaQGzu3tcA4u/PP36Q8=",
  "message-tests.js": "sha256-+ASaefSkYIvhIq8LI6Iaxat/sThhYsRjCNVt6mbCOOw=",
  "messenger.js": "sha256-wghi4WvT6EmQQdcfTPie0T7fhveSCMPsfH9lb3wsG+4=",
  "offline.js": "sha256-HAWbQJKlAunBEr4yleYzf0qtQthSzZCFkBnej4C1Tl8=",
  "protocol.js": "sha256-KyUsRDB+Hjoh4PAnnxls17XsDVj9anVSRN/f8sF/Deo=",
  "split.js": "sha256-D4gMEhHj8CSPdAUgOCVV3+6/QxDE6tQ3fZ32n8g1Bxk=",
  "store.js": "sha256-WyVp4Af8UnlZOAYoCMNHMeFh6UbV78+gtWxwolXB/Is=",
  "style.css": "sha256-Ndf1OEt1xJYtrnQiQ24a1iZ8chYTs/pbR5FTmlgxoO4=",
  "tests.html": "sha256-XwifOabDLn1ao2h7sjgHNeLuR7J4c73MxtfjwViLTE4=",
  "tests.js": "sha256-sL53VVYTuDdwoeru/9CMEo2Z1MS14bIBcycE0STvlQo=",
  "token-format.js": "sha256-cRO3ygUKq26hwi2fFkhqp4aGDcHPbjS/H27MvfN2YsI=",
  "tokens.js": "sha256-f7DKUtMakLST7kD2ZdeQiwQuW07Uop6eLZU4YY3L3GQ=",
  "transport.js": "sha256-EQvd8qgb6D0+NlUoP1uuL4oyB9Vt0ONLh1YciGAoz90=",
  "version.js": "sha256-pRFHrnTVntdMm4ILZ0xI5g61eFuTpfpkX1blYNfjngg=",
};
/* ---- end ---- */

const CACHE = "lora-messenger-" + BUILD;
const FOLDER = new URL("./", self.location);

async function install() {
  const cache = await caches.open(CACHE);
  await Promise.all(Object.entries(FILES).map(async ([name, integrity]) => {
    // "reload": not from the browser's own short-term storage
    const response = await fetch(name, { cache: "reload", integrity });
    if (!response.ok) throw new Error(name + ": " + response.status);
    await cache.put(name, response);
  }));
  // The old LoRa RX app at the same address is replaced without asking.
  if ((await caches.keys()).some((name) => name.startsWith("lora-rx-"))) await self.skipWaiting();
}

/** Deletes the files of older versions. Other pages at the same address may have
 *  files of their own; those stay. */
async function removeOldVersions() {
  for (const name of await caches.keys()) {
    const isOurs = name.startsWith("lora-messenger-") || name.startsWith("lora-rx-");
    if (isOurs && name !== CACHE) await caches.delete(name);
  }
}

async function answer(name, request) {
  const cache = await caches.open(CACHE);
  return (await cache.match(name)) ?? fetch(request);
}

self.addEventListener("install", (event) => event.waitUntil(install()));
self.addEventListener("activate", (event) => event.waitUntil(removeOldVersions()));

self.addEventListener("message", (event) => {
  if (event.data === "use new version") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== FOLDER.origin ||
      !url.pathname.startsWith(FOLDER.pathname)) return;
  const name = url.pathname.slice(FOLDER.pathname.length) || "index.html";
  if (Object.hasOwn(FILES, name)) event.respondWith(answer(name, event.request));
});
