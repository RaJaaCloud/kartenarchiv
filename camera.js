// Eigene Kameraansicht für Kartenfotos: startet direkt die Rückkamera,
// zeigt einen Kartenrahmen als Hilfe und hat ein Mediathek-Symbol,
// um stattdessen ein vorhandenes Foto zu wählen.
// Rückgabe: File, null (abgebrochen) oder "fallback" (Kamera nicht verfügbar).
export async function openCamera(title = "Foto") {
  if (!navigator.mediaDevices?.getUserMedia) return "fallback";
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } },
    });
  } catch (e) {
    console.warn("Kamera nicht verfügbar", e);
    return "fallback";
  }
  return new Promise((resolve) => {
    const el = (tag, attrs = {}, ...kids) => {
      const n = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v);
      }
      n.append(...kids);
      return n;
    };
    const video = el("video", { autoplay: "", playsinline: "", muted: "" });
    video.muted = true;
    video.srcObject = stream;
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      stream.getTracks().forEach((t) => t.stop());
      overlay.remove();
      resolve(result);
    };
    const file = el("input", { type: "file", accept: "image/*", hidden: "" });
    file.addEventListener("change", () => finish(file.files?.[0] || null));
    const shoot = async () => {
      shutter.disabled = true;
      try {
        const track = stream.getVideoTracks()[0];
        let blob = null;
        if ("ImageCapture" in window) {
          try { blob = await new window.ImageCapture(track).takePhoto(); } catch { blob = null; }
        }
        if (!blob) {
          const c = document.createElement("canvas");
          c.width = video.videoWidth; c.height = video.videoHeight;
          c.getContext("2d").drawImage(video, 0, 0);
          blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.95));
        }
        finish(blob ? new File([blob], `foto-${Date.now()}.jpg`, { type: "image/jpeg" }) : null);
      } catch (e) {
        console.error(e);
        shutter.disabled = false;
      }
    };
    const shutter = el("button", { type: "button", class: "cam-shutter", "aria-label": "Foto aufnehmen", onclick: shoot });
    const overlay = el("div", { class: "cam" },
      video,
      el("div", { class: "cam-guide" }),
      el("div", { class: "cam-top" },
        el("span", {}, title),
        el("button", { type: "button", class: "cam-x", "aria-label": "Abbrechen", onclick: () => finish(null) }, "✕")),
      el("div", { class: "cam-bar" },
        el("button", { type: "button", class: "cam-lib", "aria-label": "Aus Mediathek wählen", onclick: () => file.click() }, "🖼️"),
        shutter,
        el("span", { class: "cam-spacer" })),
      file);
    document.body.append(overlay);
  });
}
