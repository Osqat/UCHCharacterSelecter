// Cleans up the sprites of the newer animals, whose loose outlines would
// otherwise show pieces of neighbouring sprites in the atlas.
// ── Tint utilities ────────────────────────────────────────────────────────────
const _cl = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const _wr = (v) => ((v % 1) + 1) % 1;
const _ct = (v, a) => _cl(((v / 255 - 0.5) * a + 0.5) * 255, 0, 255);
function _rgb2hsv(r, g, b) {
    const rn = r / 255, gn = g / 255, bn = b / 255;
    const mx = Math.max(rn, gn, bn), mn = Math.min(rn, gn, bn), d = mx - mn;
    const h = !d ? 0 : mx === rn ? (gn - bn) / d % 6 : mx === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
    return { h: _wr(h / 6), s: mx ? d / mx : 0, v: mx };
}
function _hsv2rgb(h, s, v) {
    const b = Math.floor(h * 6), f = h * 6 - b;
    const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    const cs = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][b % 6];
    return { r: Math.round(_cl(cs[0], 0, 1) * 255), g: Math.round(_cl(cs[1], 0, 1) * 255), b: Math.round(_cl(cs[2], 0, 1) * 255) };
}
export function isIdentity(t) {
    return !t.colorize && t.hueShift === 0 && t.saturationShift === 0 && t.valueShift === 0 && t.contrastShift === 1;
}
// Zero out disconnected neighbor fragments in an isolated sprite buffer.
// The atlases are polygon-packed (sprite rects overlap and interlock), and the
// new-generation meshes triangulate loosely (convex-hull-ish), so the mesh clip
// leaks pixels of *neighboring* sprites that sit inside this sprite's rect. The
// real character is one large connected opaque component; the leaked fragments
// are separate, smaller islands — so keep the largest component plus any that is
// a sizeable fraction of it (covers legitimately symmetric multi-part sprites).
const KEEP_FRACTION = 0.4;
// Only the newer animals (loose/convex meshes that bridge gaps and leak neighbor
// fragments) need this pass. Older animals have tight meshes and never bleed —
// running it on them risks deleting legitimately small, disconnected art details
// (e.g. a nose) as false-positive "bleed".
const LOOSE_MESH_ATLASES = new Set([
    "CharacterAnim_P6.png", "CharacterAnim_P7.png", "CharacterAnim_P8.png",
    "FoxOutfits_P1.png",
    "PlatypusOutfits_P1.png", "PlatypusOutfits_P2.png",
    "PandaOutfits_P1.png",
    "TurtleOutfits_P1.png", "TurtleOutfits_P2.png",
]);
function pruneDisconnected(id) {
    const { width: w, height: h, data } = id;
    const label = new Int32Array(w * h).fill(-1);
    const sizes = [];
    const stack = [];
    for (let s = 0; s < w * h; s++) {
        if (data[s * 4 + 3] <= 20 || label[s] !== -1)
            continue;
        const id2 = sizes.length;
        let count = 0;
        stack.push(s);
        label[s] = id2;
        while (stack.length) {
            const p = stack.pop();
            count++;
            const px = p % w, py = (p / w) | 0;
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    if (!dx && !dy)
                        continue;
                    const nx = px + dx, ny = py + dy;
                    if (nx < 0 || ny < 0 || nx >= w || ny >= h)
                        continue;
                    const q = ny * w + nx;
                    if (data[q * 4 + 3] > 20 && label[q] === -1) {
                        label[q] = id2;
                        stack.push(q);
                    }
                }
        }
        sizes.push(count);
    }
    if (sizes.length <= 1)
        return;
    const max = Math.max(...sizes);
    const minKeep = max * KEEP_FRACTION;
    for (let s = 0; s < w * h; s++) {
        const l = label[s];
        if (l >= 0 && sizes[l] < minKeep) {
            data[s * 4] = data[s * 4 + 1] = data[s * 4 + 2] = data[s * 4 + 3] = 0;
        }
    }
}
// Trace the triangle mesh as a path in buffer space: map local vertex (vx,vy)
// through the dest quad sp.d to UV in the sprite's rect (y inverted to match
// the atlas flip).
function traceMeshPath(c, sp, w, h) {
    const [d0, d1, d2, d3] = sp.d;
    const ux = (vx) => (vx - d0) / (d1 - d0) * w;
    const uy = (vy) => (1 - (vy - d2) / (d3 - d2)) * h;
    c.beginPath();
    for (let i = 0; i < sp.i.length; i += 3) {
        const a = sp.i[i] * 2, b = sp.i[i + 1] * 2, cc = sp.i[i + 2] * 2;
        c.moveTo(ux(sp.v[a]), uy(sp.v[a + 1]));
        c.lineTo(ux(sp.v[b]), uy(sp.v[b + 1]));
        c.lineTo(ux(sp.v[cc]), uy(sp.v[cc + 1]));
        c.closePath();
    }
}
export function spriteRectKey(sp) {
    return `${sp.a}:${sp.r}`;
}
const OWN_ALPHA = 20;
const atlasComponentsCache = new Map();
const ownershipCache = new Map();
export function ensureAtlasOwnership(animal, atlasName, atlas) {
    const key = `${animal.key}|${atlasName}`;
    let hit = ownershipCache.get(key);
    if (!hit) {
        hit = getAtlasComponents(atlasName, atlas).then(components => {
            if (!components)
                return null;
            try {
                return buildAtlasOwnership(animal, atlasName, atlas, components);
            }
            catch (err) {
                console.warn(`[character-renderer] ownership voting failed for ${key}`, err);
                return null;
            }
        });
        ownershipCache.set(key, hit);
    }
    return hit;
}
function getAtlasComponents(atlasName, atlas) {
    let hit = atlasComponentsCache.get(atlasName);
    if (!hit) {
        hit = buildAtlasComponents(atlas).catch(err => {
            console.warn(`[character-renderer] atlas flood-fill failed for ${atlasName}`, err);
            return null;
        });
        atlasComponentsCache.set(atlasName, hit);
    }
    return hit;
}
function spriteWindow(sp, W, H) {
    const [x, y, sw, sh] = sp.r;
    const w = Math.max(1, Math.round(sw)), h = Math.max(1, Math.round(sh));
    return { px: Math.round(x), py: Math.round(H - y - sh), w, h };
}
// Label 8-connected components of the atlas alpha (label 0 = transparent).
// Processed in row bands with a yield between each so a big atlas doesn't
// block the main thread for multiple seconds in one uninterrupted task.
const FLOOD_FILL_ROWS_PER_CHUNK = 256;
async function buildAtlasComponents(atlas) {
    const W = atlas.width, H = atlas.height;
    const ac = document.createElement("canvas");
    ac.width = W;
    ac.height = H;
    const actx = ac.getContext("2d", { willReadFrequently: true });
    actx.drawImage(atlas, 0, 0);
    const data = actx.getImageData(0, 0, W, H).data;
    const labels = new Int32Array(W * H);
    const ccSizes = [0];
    const stack = [];
    for (let rowStart = 0; rowStart < H; rowStart += FLOOD_FILL_ROWS_PER_CHUNK) {
        const rowEnd = Math.min(H, rowStart + FLOOD_FILL_ROWS_PER_CHUNK);
        for (let y = rowStart; y < rowEnd; y++) {
            for (let x = 0; x < W; x++) {
                const s = y * W + x;
                if (data[s * 4 + 3] <= OWN_ALPHA || labels[s] !== 0)
                    continue;
                const cc = ccSizes.length;
                let count = 0;
                stack.push(s);
                labels[s] = cc;
                while (stack.length) {
                    const p = stack.pop();
                    count++;
                    const pxx = p % W, pyy = (p / W) | 0;
                    for (let dy = -1; dy <= 1; dy++)
                        for (let dx = -1; dx <= 1; dx++) {
                            if (!dx && !dy)
                                continue;
                            const nx = pxx + dx, ny = pyy + dy;
                            if (nx < 0 || ny < 0 || nx >= W || ny >= H)
                                continue;
                            const q = ny * W + nx;
                            if (data[q * 4 + 3] > OWN_ALPHA && labels[q] === 0) {
                                labels[q] = cc;
                                stack.push(q);
                            }
                        }
                }
                ccSizes.push(count);
            }
        }
        if (rowEnd < H)
            await new Promise(res => setTimeout(res));
    }
    return { labels, ccSizes };
}
function buildAtlasOwnership(animal, atlasName, atlas, { labels, ccSizes }) {
    const W = atlas.width, H = atlas.height;
    // Each sprite votes for the components its mesh covers. Voter identity is
    // the atlas:rect key so guids sharing a rect reinforce, not compete.
    const sprites = Object.values(animal.sprites).filter(sp => sp.a === atlasName);
    const bestScore = new Float64Array(ccSizes.length);
    const bestOwner = new Array(ccSizes.length).fill(null);
    const mc = document.createElement("canvas");
    const mctx = mc.getContext("2d", { willReadFrequently: true });
    const votedKeys = new Set();
    for (const sp of sprites) {
        const [d0, d1, d2, d3] = sp.d;
        if (d1 === d0 || d3 === d2)
            continue;
        const rectKey = spriteRectKey(sp);
        if (votedKeys.has(rectKey))
            continue;
        votedKeys.add(rectKey);
        const { px, py, w, h } = spriteWindow(sp, W, H);
        mc.width = w;
        mc.height = h;
        mctx.clearRect(0, 0, w, h);
        traceMeshPath(mctx, sp, w, h);
        mctx.fill();
        const mesh = mctx.getImageData(0, 0, w, h).data;
        let meshArea = 0;
        const counts = new Map();
        for (let yy = 0; yy < h; yy++) {
            const ay = py + yy;
            if (ay < 0 || ay >= H)
                continue;
            for (let xx = 0; xx < w; xx++) {
                if (!mesh[(yy * w + xx) * 4 + 3])
                    continue;
                meshArea++;
                const ax = px + xx;
                if (ax < 0 || ax >= W)
                    continue;
                const cc = labels[ay * W + ax];
                if (cc > 0)
                    counts.set(cc, (counts.get(cc) ?? 0) + 1);
            }
        }
        if (!meshArea)
            continue;
        for (const [cc, cnt] of counts) {
            const frac = cnt / ccSizes[cc];
            if (frac < 0.5)
                continue;
            const score = frac * (cnt / meshArea);
            if (score > bestScore[cc]) {
                bestScore[cc] = score;
                bestOwner[cc] = rectKey;
            }
        }
    }
    // Per-rect keep masks: entire owned components within the sprite's rect.
    const masks = new Map();
    for (const sp of sprites) {
        const rectKey = spriteRectKey(sp);
        if (masks.has(rectKey))
            continue;
        const { px, py, w, h } = spriteWindow(sp, W, H);
        const mask = new Uint8Array(w * h);
        let any = false;
        for (let yy = 0; yy < h; yy++) {
            const ay = py + yy;
            if (ay < 0 || ay >= H)
                continue;
            for (let xx = 0; xx < w; xx++) {
                const ax = px + xx;
                if (ax < 0 || ax >= W)
                    continue;
                const cc = labels[ay * W + ax];
                if (cc > 0 && bestOwner[cc] === rectKey) {
                    mask[yy * w + xx] = 1;
                    any = true;
                }
            }
        }
        if (any)
            masks.set(rectKey, mask);
    }
    return masks;
}
// Build a clean, SOURCE-resolution canvas holding only this sprite's silhouette.
// 1) copy the sprite's atlas rect 1:1 (0.5px / -1 inset, bottom-left → top-left
//    vertical flip); 2) mask to the owned atlas components (keepMask) when
//    available, else clip to the triangle mesh and prune leaked fragments;
//    3) optionally apply the variant tint. The result is isolated (transparent
//    outside the silhouette), so the caller can downscale it to dest without
//    any chance of sampling neighboring atlas sprites.
export function buildSpriteBuffer(atlas, sp, variant, keepMask) {
    const [x, y, sw, sh] = sp.r;
    const w = Math.max(1, Math.round(sw)), h = Math.max(1, Math.round(sh));
    const tc = document.createElement("canvas");
    tc.width = w;
    tc.height = h;
    const c = tc.getContext("2d", { willReadFrequently: true });
    c.drawImage(atlas, Math.round(x), Math.round(atlas.height - y - sh), w, h, 0, 0, w, h);
    const useKeepMask = keepMask != null && keepMask.length === w * h;
    if (!useKeepMask) {
        traceMeshPath(c, sp, w, h);
        c.save();
        c.globalCompositeOperation = "destination-in";
        c.fill();
        c.restore();
    }
    const id = c.getImageData(0, 0, w, h);
    if (useKeepMask) {
        for (let p = 0; p < w * h; p++) {
            if (!keepMask[p]) {
                id.data[p * 4] = id.data[p * 4 + 1] = id.data[p * 4 + 2] = id.data[p * 4 + 3] = 0;
            }
        }
    }
    else if (LOOSE_MESH_ATLASES.has(sp.a)) {
        pruneDisconnected(id);
    }
    if (variant && !isIdentity(variant)) {
        for (let i = 0; i < id.data.length; i += 4) {
            if (!id.data[i + 3])
                continue;
            const hsv = _rgb2hsv(id.data[i], id.data[i + 1], id.data[i + 2]);
            hsv.h = _wr((variant.colorize ? 0 : hsv.h) + variant.hueShift);
            hsv.s = _cl((variant.colorize ? 1 : hsv.s) + variant.saturationShift, 0, 1);
            hsv.v = _cl(hsv.v + variant.valueShift, 0, 1);
            const rgb = _hsv2rgb(hsv.h, hsv.s, hsv.v);
            id.data[i] = _ct(rgb.r, variant.contrastShift);
            id.data[i + 1] = _ct(rgb.g, variant.contrastShift);
            id.data[i + 2] = _ct(rgb.b, variant.contrastShift);
        }
    }
    c.putImageData(id, 0, 0);
    return tc;
}

export { LOOSE_MESH_ATLASES };
