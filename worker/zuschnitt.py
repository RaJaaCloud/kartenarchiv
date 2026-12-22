"""Karte im Foto finden, gerade ziehen und auf die Karte zuschneiden.

Ergebnis füllt das Bild komplett aus (Seitenverhältnis 63:88 bzw. 88:63).
Gibt None zurück, wenn keine Karte sicher gefunden wurde.
"""
import cv2
import numpy as np

RATIO = 88 / 63  # Höhe / Breite einer Standardkarte


def _order(pts):
    pts = pts.reshape(4, 2).astype("float32")
    s = pts.sum(axis=1)
    d = np.diff(pts, axis=1).ravel()
    return np.array([pts[np.argmin(s)], pts[np.argmin(d)], pts[np.argmax(s)], pts[np.argmax(d)]], dtype="float32")


def _quad_candidates(small):
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    gray = cv2.GaussianBlur(gray, (5, 5), 0)
    edges_list = []
    for lo, hi in ((10, 40), (20, 60), (30, 90), (50, 150), (75, 200)):
        e = cv2.Canny(gray, lo, hi)
        edges_list.append(cv2.dilate(e, np.ones((3, 3), np.uint8), iterations=2))
    # zusätzlich: Farbabstand zum Rand (Hintergrund) als Maske
    lab = cv2.cvtColor(cv2.GaussianBlur(small, (7, 7), 0), cv2.COLOR_BGR2LAB).astype("float32")
    h, w = lab.shape[:2]
    border = np.concatenate([lab[:8].reshape(-1, 3), lab[-8:].reshape(-1, 3), lab[:, :8].reshape(-1, 3), lab[:, -8:].reshape(-1, 3)])
    bg = np.median(border, axis=0)
    dist = np.linalg.norm(lab - bg, axis=2)
    _, mask = cv2.threshold(dist.astype("uint8"), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    edges_list.append(mask)
    for e in edges_list:
        cnts, _ = cv2.findContours(e, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        for c in sorted(cnts, key=cv2.contourArea, reverse=True)[:8]:
            area = cv2.contourArea(c)
            if area < 0.15 * h * w or area > 0.98 * h * w:
                continue
            peri = cv2.arcLength(c, True)
            quad = None
            for eps in (0.02, 0.03, 0.04, 0.05):
                a = cv2.approxPolyDP(c, eps * peri, True)
                if len(a) == 4 and cv2.isContourConvex(a):
                    quad = a
                    break
            if quad is None:
                quad = cv2.boxPoints(cv2.minAreaRect(c)).astype("int32")
            oq = _order(quad)
            if (oq[:, 0].min() <= 3 or oq[:, 1].min() <= 3 or oq[:, 0].max() >= w - 4 or oq[:, 1].max() >= h - 4):
                continue
            yield oq, area


def _score(q):
    tl, tr, br, bl = q
    wdt = (np.linalg.norm(tr - tl) + np.linalg.norm(br - bl)) / 2
    hgt = (np.linalg.norm(bl - tl) + np.linalg.norm(br - tr)) / 2
    r = max(wdt, hgt) / max(1, min(wdt, hgt))
    return abs(r - RATIO), wdt, hgt


def enhance(img):  # derzeit nicht benutzt (wirkte zu künstlich)
    """Dezent nachbessern: Schatten aufhellen, Kontrast lokal angleichen, leichter Weißabgleich."""
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB)
    l, a, b = cv2.split(lab)
    l = cv2.createCLAHE(clipLimit=1.6, tileGridSize=(8, 8)).apply(l)
    # Mitteltöne leicht anheben (Gamma 0.92), Lichter bleiben erhalten
    lut = np.array([min(255, int(((i / 255.0) ** 0.92) * 255 + 0.5)) for i in range(256)], dtype=np.uint8)
    l = cv2.LUT(l, lut)
    # halber Grauwelt-Weißabgleich gegen Gelbstich von Zimmerlicht
    a = cv2.addWeighted(a, 1, np.full_like(a, 128), 0, (128 - float(a.mean())) * 0.15)
    b = cv2.addWeighted(b, 1, np.full_like(b, 128), 0, (128 - float(b.mean())) * 0.15)
    return cv2.cvtColor(cv2.merge([l, a, b]), cv2.COLOR_LAB2BGR)


def warp(img, q, out_w=1100):
    tl, tr, br, bl = q
    wdt = (np.linalg.norm(tr - tl) + np.linalg.norm(br - bl)) / 2
    hgt = (np.linalg.norm(bl - tl) + np.linalg.norm(br - tr)) / 2
    portrait = hgt >= wdt
    W = out_w if portrait else int(out_w * RATIO)
    H = int(out_w * RATIO) if portrait else out_w
    M = cv2.getPerspectiveTransform(q.astype('float32'), np.array([[0, 0], [W - 1, 0], [W - 1, H - 1], [0, H - 1]], dtype='float32'))
    out = cv2.warpPerspective(img, M, (W, H), flags=cv2.INTER_CUBIC)  # bewusst ohne Nachbesserung: natürlicher Look
    ok, buf = cv2.imencode('.jpg', out, [cv2.IMWRITE_JPEG_QUALITY, 92])
    return buf.tobytes() if ok else None


def crop_with_corners(img_bytes, pct):
    """pct: 8 Zahlen in Prozent: oben-links x,y, oben-rechts, unten-rechts, unten-links."""
    img = cv2.imdecode(np.frombuffer(img_bytes, np.uint8), cv2.IMREAD_COLOR)
    h, w = img.shape[:2]
    q = np.array(pct, dtype='float32').reshape(4, 2) / 100 * np.array([w, h], dtype='float32')
    return warp(img, q)


def grid_preview(img_bytes, path):
    """Foto mit 5-%-Raster speichern, damit man Ecken in Prozent ablesen kann."""
    img = cv2.imdecode(np.frombuffer(img_bytes, np.uint8), cv2.IMREAD_COLOR)
    s = 1000 / max(img.shape[:2]); img = cv2.resize(img, None, fx=s, fy=s)
    h, w = img.shape[:2]
    for p in range(0, 101, 5):
        col = (0, 255, 255) if p % 10 == 0 else (0, 140, 255)
        x = int(w * p / 100); y = int(h * p / 100)
        cv2.line(img, (x, 0), (x, h), col, 1); cv2.line(img, (0, y), (w, y), col, 1)
        if p % 10 == 0:
            cv2.putText(img, str(p), (x + 2, 14), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 255, 255), 1)
            cv2.putText(img, str(p), (2, y - 3), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 255, 255), 1)
    cv2.imwrite(path, img)


def crop_card(img_bytes, out_w=1100):
    arr = np.frombuffer(img_bytes, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        return None
    scale = 800 / max(img.shape[:2])
    small = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    best = None
    for q, area in _quad_candidates(small):
        err, wdt, hgt = _score(q)
        if err > 0.12:  # passt nicht zum Kartenformat
            continue
        key = (-area, err)
        if best is None or key < best[0]:
            best = (key, q, wdt, hgt)
    if best is None:
        return None
    _, q, wdt, hgt = best
    return warp(img, q / scale, out_w)


if __name__ == "__main__":
    import sys
    data = open(sys.argv[1], "rb").read()
    out = crop_card(data)
    if out is None:
        sys.exit("keine Karte gefunden")
    open(sys.argv[2], "wb").write(out)
    print("ok")
