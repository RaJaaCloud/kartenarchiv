// Karte per Foto suchen: Texterkennung (Tesseract.js, lokal auf dem Handy)
// und Abgleich des erkannten Texts mit Name und Nummer der Karten im Archiv.
const BASE = new URL("./vendor/ocr/", import.meta.url).href;
let workerPromise = null;

function loadScript(src) {
  return new Promise((res, rej) => {
    if (window.Tesseract) return res();
    const s = document.createElement("script");
    s.src = src; s.onload = res; s.onerror = () => rej(new Error("Texterkennung konnte nicht geladen werden."));
    document.head.append(s);
  });
}

async function getWorker() {
  if (!workerPromise) workerPromise = (async () => {
    await loadScript(BASE + "tesseract.min.js");
    return window.Tesseract.createWorker(["eng", "deu"], 1, {
      workerPath: BASE + "worker.min.js", corePath: BASE, langPath: BASE, gzip: true,
    });
  })().catch((e) => { workerPromise = null; throw e; });
  return workerPromise;
}

// Bild verkleinern und drehen (Namen stehen bei manchen Karten senkrecht)
async function toCanvases(file, maxSide = 1600) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s), hgt = Math.round(bmp.height * s);
  return [0, 90, -90].map((deg) => {
    const c = document.createElement("canvas");
    const side = deg !== 0;
    c.width = side ? hgt : w; c.height = side ? w : hgt;
    const ctx = c.getContext("2d");
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate((deg * Math.PI) / 180);
    ctx.drawImage(bmp, -w / 2, -hgt / 2, w, hgt);
    return c;
  });
}

export const norm = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .toLowerCase().replace(/ß/g, "ss").replace(/[^a-z0-9]+/g, " ").trim();

function lev(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

// Bewertet, wie gut ein erkannter Text zu einer Karte passt.
export function matchCards(text, cards) {
  const words = new Set(norm(text).split(" ").filter(Boolean));
  const wordList = [...words];
  const hit = (tok) => words.has(tok) || (tok.length >= 5 && wordList.some((w) => lev(w, tok) <= 1));
  const scored = cards.map((c) => {
    const nameToks = [...new Set(norm(String(c.name ?? "").replace(/\(.*?\)/g, "")).split(" ").filter((t) => t.length >= 3))];
    let score = 0;
    for (const t of nameToks) if (hit(t)) score += t.length >= 5 ? 3 : 2;
    const num = norm(c.card_number).split(" ")[0];
    if (num && words.has(num)) score += 2;
    return { c, score };
  }).filter((x) => x.score >= 3).sort((a, b) => b.score - a.score);
  return scored.map((x) => x.c);
}

export async function recognize(file, onStatus) {
  onStatus?.("Texterkennung wird geladen … (beim ersten Mal einige Sekunden)");
  const worker = await getWorker();
  onStatus?.("Karte wird gelesen …");
  await worker.setParameters({ tessedit_pageseg_mode: "11" }); // verstreuter Text
  const texts = [];
  const canvases = await toCanvases(file);
  for (const [i, c] of canvases.entries()) {
    onStatus?.(`Karte wird gelesen … (${i + 1}/${canvases.length})`);
    texts.push((await worker.recognize(c)).data.text || "");
  }
  return texts.join("\n");
}
