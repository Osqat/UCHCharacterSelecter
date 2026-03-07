export const IDENTITY_TINT = { hueShift: 0, saturationShift: 0, valueShift: 0, contrastShift: 1, colorize: false };
const COLORIZE_SATURATION_CURVE = 0.5;

export const isIdentityTint = (tint = IDENTITY_TINT) => !tint.colorize &&
  tint.hueShift === 0 &&
  tint.saturationShift === 0 &&
  tint.valueShift === 0 &&
  tint.contrastShift === 1;

export function tintCanvasRegion({
  source,
  sourceX = 0,
  sourceY = 0,
  sourceWidth = source.width,
  sourceHeight = source.height,
  destWidth = sourceWidth,
  destHeight = sourceHeight,
  tint,
  targetCanvas = document.createElement("canvas")
}) {
  const width = Math.max(1, Math.round(destWidth));
  const height = Math.max(1, Math.round(destHeight));
  const ctx = Object.assign(targetCanvas, { width, height }).getContext("2d", { willReadFrequently: true });

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(source, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height);

  return ctx.putImageData(applyTintToImageData(ctx.getImageData(0, 0, width, height), tint), 0, 0), targetCanvas;
}

export function applyTintToImageData(imageData, tint) {
  for (let i = 0; i < imageData.data.length; i += 4) {
    if (!imageData.data[i + 3]) {
      continue;
    }

    const hsv = rgbToHsv(imageData.data[i], imageData.data[i + 1], imageData.data[i + 2]);
    hsv.h = wrap((tint.colorize ? 0 : hsv.h) + tint.hueShift);
    hsv.s = clamp((tint.colorize ? hsv.s * (1 - COLORIZE_SATURATION_CURVE * hsv.s) : hsv.s) + tint.saturationShift, 0, 1);
    hsv.v = clamp(hsv.v + tint.valueShift, 0, 1);

    const rgb = hsvToRgb(hsv.h, hsv.s, hsv.v);
    imageData.data[i] = contrast(rgb.r, tint.contrastShift);
    imageData.data[i + 1] = contrast(rgb.g, tint.contrastShift);
    imageData.data[i + 2] = contrast(rgb.b, tint.contrastShift);
  }
  return imageData;
}

function rgbToHsv(r, g, b) {
  const [rn, gn, bn] = [r, g, b].map((v) => v / 255);
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const hue = !delta ? 0 : max === rn ? (gn - bn) / delta % 6 : max === gn ? (bn - rn) / delta + 2 : (rn - gn) / delta + 4;
  return { h: wrap(hue / 6), s: max ? delta / max : 0, v: max };
}

function hsvToRgb(h, s, v) {
  const bucket = Math.floor(h * 6);
  const f = h * 6 - bucket;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  const [r, g, b] = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][bucket % 6];
  return { r: Math.round(clamp(r, 0, 1) * 255), g: Math.round(clamp(g, 0, 1) * 255), b: Math.round(clamp(b, 0, 1) * 255) };
}

const contrast = (value, amount) => clamp(((value / 255 - 0.5) * amount + 0.5) * 255, 0, 255);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const wrap = (value) => ((value % 1) + 1) % 1;
