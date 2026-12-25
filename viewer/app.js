import { isIdentityTint, tintCanvasRegion } from "./tint.js";

// Built by tools/pack-sprites.js
const ROOT = "./viewer/pack";
const NATIVE_PX_PER_UNIT = 210;
const LABELS = { 0: "Accessory", 1: "Body", 2: "Head", 3: "Skin" };
const $ = (id) => document.getElementById(id);
const els = {
  animal: $("animal"),
  clip: $("clip"),
  play: $("play"),
  frame: $("frame"),
  frameLabel: $("frame-label"),
  hideBody: $("hide-body"),
  outfits: $("outfits"),
  canvas: $("viewer"),
  status: $("status")
};
const ctx = els.canvas.getContext("2d");

const state = {
  index: null,
  animal: null,
  key: "",
  clipName: "",
  frame: 0,
  playing: false,
  timer: 0,
  loadId: 0,
  renderId: 0,
  sheets: new Map(),
  loading: new Map(),
  layouts: new Map(),
  tinted: new Map(),
  picks: new Map(),
  hideBody: false
};

const clip = () => state.animal?.clips[state.clipName];
const sprite = (id) => state.animal.sprites[id] || null;
const autoType = (type) => state.key === "robot" && type === "4";
const requiredDefault = (type) => {
  if (state.key !== "snake" || type !== "0") {
    return -1;
  }

  const index = state.animal?.outfits?.[type]?.findIndex(({ label }) => label === "skateBoard");
  return index >= 0 ? index : 0;
};
const pickValue = (type) => {
  const value = state.picks.get(type);
  return value == null || value < 0 ? requiredDefault(type) : value;
};
const setStatus = (text = "", error = false) => {
  els.status.textContent = text;
  els.status.classList.toggle("error", error);
};
const fail = (error) => {
  console.error(error);
  setStatus(error.message || String(error), true);
};

init();

async function init() {
  try {
    state.index = await getJson(`${ROOT}/index.json`);
    bindEvents();
    els.animal.innerHTML = state.index.animals.map(({ key, label }) => `<option value="${key}">${label}</option>`).join("");
    els.hideBody.checked = false;
    const requested = new URLSearchParams(location.search).get("animal");
    const initial = state.index.animals.some(({ key }) => key === requested) ? requested : state.index.defaultAnimal;
    await loadAnimal(initial);
  } catch (error) {
    fail(error);
  }
}

function bindEvents() {
  els.animal.onchange = () => loadAnimal(els.animal.value);
  els.clip.onchange = () => loadClip(els.clip.value);
  els.play.onclick = () => setPlaying(!state.playing);
  els.frame.oninput = () => {
    state.frame = Number(els.frame.value);
    syncFrame();
    requestRender();
  };
  els.hideBody.onchange = () => {
    state.hideBody = els.hideBody.checked;
    requestRender();
  };
  addEventListener("resize", requestRender);
}

async function loadAnimal(key) {
  if (!key) {
    return;
  }

  const id = ++state.loadId;
  const resume = state.playing;
  setPlaying(false);
  setStatus(`Loading ${key} export...`);

  try {
    const entry = state.index.animals.find((item) => item.key === key);
    // Start on the body image now rather than after the data arrives.
    getImage(`${ROOT}/${entry.body}`).catch(() => {});
    const animal = await getJson(`${ROOT}/${entry.data}`);
    if (id !== state.loadId) {
      return;
    }

    Object.assign(state, { animal, key, clipName: "", frame: 0 });
    state.sheets.clear();
    state.loading.clear();
    state.layouts.clear();
    state.tinted.clear();
    state.picks.clear();

    els.animal.value = key;
    document.title = `UCH ${animal.label} Viewer`;
    syncUrl(key);
    els.clip.innerHTML = animal.clipNames.map((name) => `<option value="${name}">${name}</option>`).join("");
    renderOutfitControls();
    await loadClip(animal.defaultClip || animal.clipNames[0]);
    if (id === state.loadId && resume) {
      setPlaying(true);
    }
  } catch (error) {
    if (id === state.loadId) {
      fail(error);
    }
  }
}

async function loadClip(name) {
  if (!state.animal?.clips[name]) {
    return;
  }

  state.clipName = name;
  state.frame = 0;
  els.clip.value = name;
  syncFrame();
  refreshTimer();
  setStatus(`Loading ${name}...`);
  await requestRender();
}

function renderOutfitControls() {
  els.outfits.replaceChildren();
  state.picks.clear();

  for (const [type, variants] of visibleOutfits()) {
    const wrap = document.createElement("label");
    const select = document.createElement("select");
    const fallback = requiredDefault(type);

    wrap.className = "outfit-control";
    wrap.innerHTML = `<span>${LABELS[type] || `Type ${type}`}</span>`;
    select.innerHTML = `${fallback < 0 ? '<option value="-1">None</option>' : ""}${variants.map((variant, index) => `<option value="${index}">${variant.label}</option>`).join("")}`;
    select.onchange = () => {
      state.picks.set(type, Number(select.value));
      requestRender();
    };

    state.picks.set(type, fallback);
    select.value = String(fallback);
    wrap.append(select);
    els.outfits.append(wrap);
  }
}

function visibleOutfits() {
  return Object.entries(state.animal?.outfits || {}).filter(([type]) => !autoType(type)).sort((a, b) => +a[0] - +b[0]);
}

function selectedVariants() {
  const variants = visibleOutfits().map(([type, list]) => list[pickValue(type)]).filter(Boolean);
  const chairs = state.key === "robot" ? state.animal.outfits["4"] : null;
  const skin = pickValue("3");
  if (chairs?.[skin]) {
    variants.push(chairs[skin]);
  }
  return variants;
}

function setPlaying(playing) {
  state.playing = playing;
  els.play.textContent = playing ? "Pause" : "Play";
  refreshTimer();
}

function refreshTimer() {
  clearInterval(state.timer);
  state.timer = 0;
  if (!state.playing || !clip()) {
    return;
  }

  state.timer = setInterval(() => {
    const frames = clip().frames;
    if (state.frame < frames.length - 1) {
      state.frame += 1;
    } else if (clip().loop) {
      state.frame = 0;
    } else {
      setPlaying(false);
      return;
    }
    syncFrame();
    requestRender();
  }, 1000 / Math.max(1, clip().sampleRate || 12));
}

function syncFrame() {
  const total = clip()?.frames.length || 0;
  const frame = Math.min(state.frame, Math.max(total - 1, 0));
  state.frame = frame;
  els.frame.max = String(Math.max(total - 1, 0));
  els.frame.value = String(frame);
  els.frameLabel.textContent = `${frame + 1} / ${Math.max(total, 1)}`;
}

async function requestRender() {
  const id = ++state.renderId;
  try {
    await render();
    if (id === state.renderId) {
      setStatus();
    }
  } catch (error) {
    if (id === state.renderId) {
      fail(error);
    }
  }
}

async function render() {
  const renderId = state.renderId;
  if (!clip()) {
    return;
  }

  const [bodyId, spriteIndex] = clip().frames[state.frame];
  const variants = selectedVariants();
  const layers = buildLayers(bodyId, spriteIndex, variants);
  await Promise.all(layers.map(({ sprite: layerSprite }) => ensureSheet(layerSprite.a)));
  if (renderId !== state.renderId) {
    return;
  }

  const size = resizeCanvas();
  ctx.clearRect(0, 0, size, size);
  const bounds = getLayoutBounds(variants);
  const margin = 40 * (devicePixelRatio || 1);
  const width = Math.max(bounds.maxX - bounds.minX, 0.01);
  const height = Math.max(bounds.maxY - bounds.minY, 0.01);
  const fit = Math.min((els.canvas.width - margin * 2) / width, (els.canvas.height - margin * 2) / height);
  // Enlarge the game's art (210 px per unit) by at most 1.25x so it stays sharp.
  const scale = Math.min(fit * 0.8, NATIVE_PX_PER_UNIT * 1.25 * (devicePixelRatio || 1));
  const originX = els.canvas.width / 2 - (bounds.minX + bounds.maxX) * scale / 2;
  const originY = els.canvas.height / 2 + (bounds.minY + bounds.maxY) * scale / 2;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  layers.sort((a, b) => a.order - b.order).forEach((layer) => drawLayer(layer, originX, originY, scale));
}

function buildLayers(bodyId, spriteIndex, variants) {
  const layers = [];
  // A skin stands in for the body, except in frames it has no art for.
  const skinned = variants.some((variant) => variant.hidesAnimalBody && variant.outputSprites[spriteIndex]);
  if (!state.hideBody && !skinned) {
    layers.push({ order: 0, sprite: sprite(bodyId) });
  }

  for (const variant of variants) {
    // The wheelchair belongs to the robot's skins, so it hides with them.
    if (state.hideBody && (variant.hidesAnimalBody || state.animal.outfits["4"]?.includes(variant))) {
      continue;
    }
    const outfitId = variant.outputSprites[spriteIndex];
    if (outfitId) {
      layers.push({ order: layerOrder(variant, spriteIndex), sprite: sprite(outfitId), variant });
    }
  }

  return layers.filter(({ sprite: layerSprite }) => layerSprite);
}

// Ignores "Hide character", so accessories keep their place and size.
function getLayoutBounds(variants) {
  const key = `${state.key}|${state.clipName}|${[...state.picks].sort((a, b) => +a[0] - +b[0]).map(([type, value]) => `${type}:${value}`).join(",")}`;
  if (state.layouts.has(key)) {
    return state.layouts.get(key);
  }

  const bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  const hideBody = variants.some((variant) => variant.hidesAnimalBody);

  for (const [bodyId, spriteIndex] of clip().frames) {
    if (!hideBody) {
      expand(bounds, sprite(bodyId));
    }
    for (const variant of variants) {
      expand(bounds, sprite(variant.outputSprites[spriteIndex]));
    }
  }

  const safe = Number.isFinite(bounds.minX) ? bounds : { minX: -0.5, maxX: 0.5, minY: -0.5, maxY: 0.5 };
  state.layouts.set(key, safe);
  return safe;
}

function expand(bounds, spriteDef) {
  if (!spriteDef) {
    return;
  }
  bounds.minX = Math.min(bounds.minX, spriteDef.b[0]);
  bounds.maxX = Math.max(bounds.maxX, spriteDef.b[1]);
  bounds.minY = Math.min(bounds.minY, spriteDef.b[2]);
  bounds.maxY = Math.max(bounds.maxY, spriteDef.b[3]);
}

function layerOrder(variant, spriteIndex) {
  const front = variant.specialLayering
    ? (!variant.behindLayer) !== Boolean(variant.invertFrontBack[spriteIndex])
    : !variant.behindLayer;
  return front ? variant.layerNumber : -variant.layerNumber;
}

function drawLayer({ sprite: layerSprite, variant }, originX, originY, scale) {
  const sheet = state.sheets.get(layerSprite.a);
  const tinted = variant && !isIdentityTint(variant) ? getTinted(layerSprite, variant, sheet) : null;
  const [x, y, width, height] = layerSprite.r;
  const [left, right, bottom, top] = layerSprite.d;
  ctx.drawImage(
    tinted || sheet,
    tinted ? 0 : x,
    tinted ? 0 : y,
    width,
    height,
    originX + left * scale,
    originY - top * scale,
    (right - left) * scale,
    (top - bottom) * scale
  );
}

function getTinted(spriteDef, variant, sheet) {
  const key = `${spriteDef.a}:${spriteDef.r}|${variant.hueShift}|${variant.saturationShift}|${variant.valueShift}|${variant.contrastShift}|${variant.colorize ? 1 : 0}`;
  if (!state.tinted.has(key)) {
    const [sourceX, sourceY, sourceWidth, sourceHeight] = spriteDef.r;
    state.tinted.set(key, tintCanvasRegion({ source: sheet, sourceX, sourceY, sourceWidth, sourceHeight, tint: variant }));
  }
  return state.tinted.get(key);
}

function resizeCanvas() {
  const css = Math.max(320, Math.min(720, innerWidth - 24));
  const size = Math.round(css * Math.max(1, devicePixelRatio || 1));
  els.canvas.style.width = `${css}px`;
  els.canvas.style.height = `${css}px`;
  if (els.canvas.width !== size || els.canvas.height !== size) {
    els.canvas.width = size;
    els.canvas.height = size;
  }
  return size;
}

async function ensureSheet(id) {
  const { sheets, loading, animal } = state;
  if (!sheets.has(id) && !loading.has(id)) {
    loading.set(id, getImage(`${ROOT}/${animal.sheets[id]}`).then((img) => {
      // Skip if another animal was picked meanwhile.
      if (state.animal === animal) {
        sheets.set(id, img);
      }
    }).finally(() => {
      if (state.animal === animal) {
        loading.delete(id);
      }
    }));
  }
  return loading.get(id);
}

function syncUrl(key) {
  const url = new URL(location.href);
  url.searchParams.set("animal", key);
  history.replaceState(null, "", url);
}

async function getJson(path) {
  const response = await fetch(path);
  if (!response.ok) {
    throw new Error(`Failed to load ${path} (${response.status})`);
  }
  return response.json();
}

function getImage(path) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${path}`));
    img.src = path;
  });
}
