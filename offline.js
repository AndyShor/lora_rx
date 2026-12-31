/*
 * offline.js - starts the service worker (sw.js) and notices new versions.
 */

/** onUpdate(useIt): a new version is ready. useIt() switches to it and loads the
 *  page again. */
export async function keepPageOffline(onUpdate = () => {}) {
  if (!("serviceWorker" in navigator)) return;
  // "none": the browser always asks the server for sw.js itself
  const registration = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });

  const useIt = () => {
    navigator.serviceWorker.addEventListener("controllerchange", () => location.reload());
    if (registration.waiting) registration.waiting.postMessage("use new version");
    else location.reload();
  };
  // Without a controller this is the first installation, not an update.
  const isUpdate = () => registration.waiting && navigator.serviceWorker.controller;

  if (isUpdate()) onUpdate(useIt);
  registration.addEventListener("updatefound", () => {
    const worker = registration.installing;
    worker.addEventListener("statechange", () => {
      if (worker.state === "installed" && isUpdate()) onUpdate(useIt);
    });
  });
}
