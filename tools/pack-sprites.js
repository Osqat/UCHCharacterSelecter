#!/usr/bin/env node
// Builds viewer/pack/ (what the site loads) from viewer/data + viewer/assets.
// Each animal gets one small WebP sheet for its body and one per outfit, holding
// only the sprites it uses, already cut out of the big game atlases.
// Needs Playwright with Chromium, and Python with Pillow to shrink the files further
// (same pixels, about 40% smaller; skipped if missing). Run after changing viewer/data or viewer/assets:
//   node tools/pack-sprites.js
const fs = require("fs");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "viewer", "data");
const PACK_DIR = path.join(ROOT, "viewer", "pack");

// In these clips the game's outfit art faces the opposite way to the body art.
const MIRRORED_OUTFIT_CLIPS = {
  chicken: "WhiteChicken_Sit.anim",
  elephant: "Elephant_Sit.anim",
  horse: "Horse_Sit.anim",
  raccoon: "Raccoon_Sit.anim",
  snake: "Snake_Couch.anim"
};

// These clips were added with frame indices already used by the Walk clip, so they
// wore Walk's outfits. Each frame borrows the outfit of a frame with the same pose,
// or wears none (null) where the export has no outfit art for the pose.
const OUTFIT_FRAME_SOURCES = {
  panda: {
    Panda_TransCrouch: [null, null, null],
    Panda_TransLookUp: [["Panda_Idle.anim", 0], ["Panda_LookUp.anim", 1], ["Panda_LookUp.anim", 2]]
  },
  turtle: { Turtle_TransCrouch: [null, null, null] }
};

const hash = (data) => crypto.createHash("sha256").update(data).digest("hex").slice(0, 10);

const SHRINK = `import io, sys
from PIL import Image
out = io.BytesIO()
Image.open(io.BytesIO(sys.stdin.buffer.read())).save(out, "WEBP", lossless=True, quality=75, method=4)
sys.stdout.buffer.write(out.getvalue())`;

function shrink(image) {
  return new Promise((resolve) => {
    const child = execFile("python3", ["-c", SHRINK], { encoding: "buffer", maxBuffer: 1 << 28 }, (error, stdout) => {
      if (error) {
        console.warn("Pillow not available, keeping Chromium's larger file");
      }
      resolve(!error && stdout.length < image.length ? stdout : image);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(image);
  });
}

function fixAnimal(animal) {
  const variants = Object.values(animal.outfits).flat();
  let next = Math.max(...Object.values(animal.indexByGuid)) + 1;
  for (const [clipName, sources] of Object.entries(OUTFIT_FRAME_SOURCES[animal.key] || {})) {
    sources.forEach((source, frame) => {
      const from = source && animal.indexByGuid[animal.clips[source[0]].frames[source[1]]];
      const index = next++;
      animal.indexByGuid[animal.clips[clipName].frames[frame]] = index;
      for (const variant of source ? variants : []) {
        variant.outputSprites[index] = variant.outputSprites[from];
        if (variant.invertFrontBack?.[from]) {
          variant.invertFrontBack[index] = true;
        }
      }
    });
  }

  // The dire wolf is a whole-body skin, like the other animals' skins.
  if (animal.key === "fox") {
    for (const variant of animal.outfits["1"].filter(({ label }) => label.startsWith("direwolf"))) {
      Object.assign(variant, { hidesAnimalBody: true, layerNumber: 0 });
    }
  }

  const mirrored = new Set();
  for (const guid of animal.clips[MIRRORED_OUTFIT_CLIPS[animal.key]]?.frames || []) {
    variants.forEach((variant) => mirrored.add(variant.outputSprites[animal.indexByGuid[guid]]));
  }
  mirrored.delete(undefined);
  mirrored.delete(null);
  return mirrored;
}

// Sprites grouped by the sheet they go in: the body, then one group per outfit.
// Colour variants share the same sprites, so they share a sheet.
function groupSprites(animal) {
  const seen = new Set();
  const take = (guids) => [...new Set(guids)].filter((guid) => {
    const fresh = guid && animal.sprites[guid] && !seen.has(guid);
    seen.add(guid);
    return fresh;
  });
  const groups = [["body", take(Object.values(animal.clips).flatMap(({ frames }) => frames))]];
  for (const [type, variants] of Object.entries(animal.outfits)) {
    variants.forEach((variant, i) => groups.push([`outfit-${type}-${i}`, take(Object.values(variant.outputSprites))]));
  }
  return groups.filter(([, guids]) => guids.length);
}

// Runs in the page: cuts out, trims, mirrors and packs one group into a sheet.
async function packGroup({ animal, guids, mirrored }) {
  const { LOOSE_MESH_ATLASES, buildSpriteBuffer, ensureAtlasOwnership, spriteRectKey } = await import("/tools/loose-sprites.js");
  const PAD = 2;
  const images = window.images ||= {};
  const cut = [];
  for (const guid of guids) {
    const sp = animal.sprites[guid];
    images[sp.a] ||= await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = `/viewer/assets/${sp.a}`;
    });
    const atlas = images[sp.a];
    const masks = LOOSE_MESH_ATLASES.has(sp.a) ? await ensureAtlasOwnership(animal, sp.a, atlas) : null;
    const buffer = buildSpriteBuffer(atlas, sp, null, masks?.get(spriteRectKey(sp)));
    const { width, height } = buffer;
    const { data } = buffer.getContext("2d").getImageData(0, 0, width, height);
    let [x0, y0, x1, y1] = [width, height, 0, 0];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (data[(y * width + x) * 4 + 3]) {
          x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1);
          y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
        }
      }
    }
    if (x1 <= x0) {
      continue;
    }
    const [left, right, bottom, top] = sp.d;
    const ux = (right - left) / width;
    const uy = (top - bottom) / height;
    const flip = mirrored.includes(guid);
    const mirror = ([a, b, c, d]) => (flip ? [-b, -a, c, d] : [a, b, c, d]);
    cut.push({
      guid, buffer, x0, y0, flip, w: x1 - x0, h: y1 - y0,
      d: mirror([left + x0 * ux, left + x1 * ux, top - y1 * uy, top - y0 * uy]),
      b: mirror(sp.b)
    });
  }

  cut.sort((a, b) => b.h - a.h);
  const area = cut.reduce((sum, { w, h }) => sum + (w + PAD) * (h + PAD), 0);
  const sheetWidth = Math.max(Math.ceil(Math.sqrt(area) * 1.05), ...cut.map(({ w }) => w + PAD * 2));
  let [x, y, row] = [PAD, PAD, 0];
  for (const c of cut) {
    if (x + c.w + PAD > sheetWidth) {
      [x, y, row] = [PAD, y + row + PAD, 0];
    }
    Object.assign(c, { x, y });
    x += c.w + PAD;
    row = Math.max(row, c.h);
  }
  const sheet = Object.assign(document.createElement("canvas"), { width: sheetWidth, height: y + row + PAD });
  const ctx = sheet.getContext("2d");
  for (const c of cut) {
    ctx.setTransform(c.flip ? -1 : 1, 0, 0, 1, c.flip ? c.x + c.w : c.x, c.y);
    ctx.drawImage(c.buffer, c.x0, c.y0, c.w, c.h, 0, 0, c.w, c.h);
  }
  // Quality 1 makes Chromium write lossless WebP.
  const url = sheet.toDataURL("image/webp", 1);
  const round = (values) => values.map((value) => Number(value.toFixed(5)));
  return {
    base64: url.slice(url.indexOf(",") + 1),
    sprites: cut.map((c) => [c.guid, { r: [c.x, c.y, c.w, c.h], d: round(c.d), b: round(c.b) }])
  };
}

function serve() {
  const types = { ".js": "text/javascript", ".png": "image/png", ".html": "text/html" };
  const server = http.createServer((req, res) => {
    const file = path.join(ROOT, path.normalize(new URL(req.url, "http://x").pathname));
    if (req.url === "/blank") {
      res.writeHead(200, { "content-type": "text/html" }).end();
      return;
    }
    fs.readFile(file, (error, body) => {
      res.writeHead(error ? 404 : 200, { "content-type": types[path.extname(file)] || "text/plain" }).end(body);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function main() {
  const index = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "index.json"), "utf8"));
  fs.rmSync(PACK_DIR, { recursive: true, force: true });
  fs.mkdirSync(PACK_DIR, { recursive: true });
  const server = await serve();
  const browser = await chromium.launch();

  const packAnimal = async (entry) => {
    const animal = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "animals", `${entry.key}.json`), "utf8"));
    const mirrored = [...fixAnimal(animal)];
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/blank`);

    const ids = new Map();
    const sprites = [null];
    const sheets = [];
    for (const [name, guids] of groupSprites(animal)) {
      const packed = await page.evaluate(packGroup, { animal, guids, mirrored });
      const image = await shrink(Buffer.from(packed.base64, "base64"));
      const file = `${entry.key}-${name}.${hash(image)}.webp`;
      fs.writeFileSync(path.join(PACK_DIR, file), image);
      for (const [guid, sprite] of packed.sprites) {
        ids.set(guid, sprites.length);
        sprites.push({ a: sheets.length, ...sprite });
      }
      sheets.push(file);
    }
    await page.close();

    const clips = Object.fromEntries(Object.entries(animal.clips).map(([name, clip]) => [name, {
      ...clip,
      // [body sprite id, index into each outfit's outputSprites]
      frames: clip.frames.map((guid) => [ids.get(guid) || 0, animal.indexByGuid[guid] ?? -1])
    }]));
    const outfits = Object.fromEntries(Object.entries(animal.outfits).map(([type, variants]) => [type, variants.map((variant) => ({
      ...variant,
      outputSprites: Object.fromEntries(Object.entries(variant.outputSprites).filter(([, guid]) => ids.has(guid)).map(([i, guid]) => [i, ids.get(guid)]))
    }))]));
    const json = JSON.stringify({
      key: animal.key, label: animal.label, defaultClip: animal.defaultClip, clipNames: animal.clipNames, clips, outfits, sprites, sheets
    });
    entry.data = `${entry.key}.${hash(json)}.json`;
    entry.body = sheets[0];
    fs.writeFileSync(path.join(PACK_DIR, entry.data), json);
    console.log(`${entry.key}: ${sprites.length - 1} sprites, ${sheets.length} sheets`);
  };
  const queue = [...index.animals];
  await Promise.all([1, 2, 3].map(async () => {
    while (queue.length) {
      await packAnimal(queue.shift());
    }
  }));

  fs.writeFileSync(path.join(PACK_DIR, "index.json"), JSON.stringify(index));
  await browser.close();
  server.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
