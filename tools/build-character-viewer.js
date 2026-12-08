// WARNING: this script deletes viewer/ and does not build Fox or Platypus.
// Running it removes them (see generate-character-data.js).
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const VIEWER_DIR = path.join(ROOT, "viewer");
const DATA_DIR = path.join(VIEWER_DIR, "data");
const ANIMAL_DATA_DIR = path.join(DATA_DIR, "animals");
const ATLAS_DIR = path.join(VIEWER_DIR, "assets");

const CHARACTERS = [
  { key: "chicken", label: "Chicken", prefab: "ChickenArtMatcher.prefab", clipPrefix: "WhiteChicken", partKey: "ChickenPart" },
  { key: "horse", label: "Horse", prefab: "HorseArtMatcher.prefab", clipPrefix: "Horse", partKey: "HorsePart" },
  { key: "sheep", label: "Sheep", prefab: "SheepArtMatcher.prefab", clipPrefix: "Sheep", partKey: "SheepPart" },
  { key: "raccoon", label: "Raccoon", prefab: "RaccoonArtmatcher.prefab", clipPrefix: "Raccoon", partKey: "RaccoonPart" },
  { key: "chameleon", label: "Chameleon", prefab: "ChameleonArtmatcher.prefab", clipPrefix: "Chameleon", partKey: "ChameleonPart" },
  { key: "squirrel", label: "Squirrel", prefab: "SquirrelArtmatcher.prefab", clipPrefix: "Squirrel", partKey: "SquirrelPart" },
  { key: "robot", label: "Robot", prefab: "BunnyArtmatcher.prefab", clipPrefix: "RobotBunny", partKey: "BunnyPart" },
  { key: "elephant", label: "Elephant", prefab: "ElephantArtmatcher.prefab", clipPrefix: "Elephant", partKey: "ElephantPart" },
  { key: "monkey", label: "Monkey", prefab: "MonkeyArtmatcher.prefab", clipPrefix: "Monkey", partKey: "MonkeyPart" },
  { key: "snake", label: "Snake", prefab: "SnakeArtmatcher.prefab", clipPrefix: "Snake", partKey: "SnakePart" },
  { key: "hippo", label: "Hippo", prefab: "HippoArtmatcher.prefab", clipPrefix: "Hippo", partKey: "HippoPart" },
  { key: "turtle", label: "Turtle", prefab: "TurtleArtmatcher.prefab", clipPrefix: "Turtle", partKey: "TurtlePart" },
  { key: "panda", label: "Panda", prefab: "PandaArtmatcher.prefab", clipPrefix: "Panda", partKey: "PandaPart" }
];
const EXCLUDED_OUTFIT_TYPES = new Set(["5"]);

function main() {
  const exportDir = findExportedProject(ROOT);
  const assetsDir = path.join(exportDir, "Assets");
  const spriteDir = path.join(assetsDir, "Sprite");
  const textureDir = path.join(assetsDir, "Texture2D");
  const gameObjectDir = path.join(assetsDir, "GameObject");
  const animationDir = path.join(assetsDir, "AnimationClip");

  const spriteAssetPathByGuid = scanMetaDirectory(spriteDir, ".asset.meta");
  const texturePathByGuid = scanMetaDirectory(textureDir, ".png.meta");

  fs.rmSync(VIEWER_DIR, { recursive: true, force: true });
  fs.mkdirSync(ANIMAL_DATA_DIR, { recursive: true });
  fs.mkdirSync(ATLAS_DIR, { recursive: true });

  const index = {
    defaultAnimal: "horse",
    animals: []
  };

  const copiedAtlases = new Set();

  for (const character of CHARACTERS) {
    const prefabPath = path.join(gameObjectDir, character.prefab);
    if (!fs.existsSync(prefabPath)) {
      continue;
    }

    const animal = buildAnimalData(character, {
      prefabPath,
      animationDir,
      spriteAssetPathByGuid,
      texturePathByGuid
    });

    for (const [fileName, sourcePath] of Object.entries(animal.atlasSources)) {
      if (copiedAtlases.has(fileName)) {
        continue;
      }
      copiedAtlases.add(fileName);
      fs.copyFileSync(sourcePath, path.join(ATLAS_DIR, fileName));
    }

    delete animal.atlasSources;
    fs.writeFileSync(
      path.join(ANIMAL_DATA_DIR, `${character.key}.json`),
      JSON.stringify(animal, null, 2),
      "utf8"
    );

    index.animals.push({
      key: character.key,
      label: character.label
    });
  }

  fs.writeFileSync(path.join(DATA_DIR, "index.json"), JSON.stringify(index, null, 2), "utf8");
  console.log(`Built ${index.animals.length} animals into ${path.relative(ROOT, VIEWER_DIR)}`);
}

function findExportedProject(rootDir) {
  const matches = fs.readdirSync(rootDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("AssetRipper_export_"))
    .map((entry) => path.join(rootDir, entry.name, "ExportedProject"))
    .filter((exportedProject) => fs.existsSync(exportedProject));

  if (matches.length === 0) {
    throw new Error("AssetRipper export not found.");
  }

  matches.sort((left, right) => fs.statSync(right).mtimeMs - fs.statSync(left).mtimeMs);
  return matches[0];
}

function scanMetaDirectory(directory, suffix) {
  const result = new Map();

  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith(suffix)) {
      continue;
    }

    const metaPath = path.join(directory, name);
    const guid = readGuid(fs.readFileSync(metaPath, "utf8"));
    if (!guid) {
      continue;
    }

    result.set(guid, path.join(directory, name.slice(0, -".meta".length)));
  }

  return result;
}

function readGuid(text) {
  const match = text.match(/^\s*guid:\s*([0-9a-f]{32})/m);
  return match ? match[1] : null;
}

function buildAnimalData(character, context) {
  const prefabText = fs.readFileSync(context.prefabPath, "utf8");
  const artMatcher = parseArtMatcher(prefabText, character.partKey);
  const clips = loadClips(context.animationDir, character.clipPrefix);
  const fullIndexByGuid = Object.fromEntries(
    artMatcher.inputSprites
      .map((guid, index) => [guid, index])
      .filter(([guid]) => Boolean(guid))
  );
  const usedIndices = new Set();
  const usedGuids = new Set();

  for (const clip of Object.values(clips)) {
    for (const frame of clip.frames) {
      usedGuids.add(frame);
      if (fullIndexByGuid[frame] != null) {
        usedIndices.add(fullIndexByGuid[frame]);
      }
    }
  }

  const outfits = {};
  for (const [type, variants] of Object.entries(artMatcher.outfits)) {
    if (EXCLUDED_OUTFIT_TYPES.has(type)) {
      continue;
    }

    outfits[type] = variants.map((variant) => {
      const outputSprites = {};
      const invertFrontBack = {};

      for (const index of usedIndices) {
        if (variant.outputSprites[index]) {
          outputSprites[index] = variant.outputSprites[index];
          usedGuids.add(variant.outputSprites[index]);
        }
        if (variant.invertFrontBack[index]) {
          invertFrontBack[index] = true;
        }
      }

      return {
        ...variant,
        outputSprites,
        invertFrontBack
      };
    });
  }

  const spriteData = {};
  const atlases = {};
  const atlasSources = {};

  for (const guid of usedGuids) {
    if (!guid) {
      continue;
    }

    const assetPath = context.spriteAssetPathByGuid.get(guid);
    if (!assetPath || !fs.existsSync(assetPath)) {
      continue;
    }

    const parsed = parseSpriteAsset(fs.readFileSync(assetPath, "utf8"));
    const texturePath = context.texturePathByGuid.get(parsed.textureGuid);
    if (!texturePath) {
      continue;
    }

    const atlasFile = path.basename(texturePath);
    spriteData[guid] = {
      a: atlasFile,
      r: parsed.rect,
      d: parsed.drawRect,
      v: parsed.vertices,
      i: parsed.indices,
      b: parsed.bounds
    };
    atlases[atlasFile] = toWebPath(path.join(ATLAS_DIR, atlasFile));
    atlasSources[atlasFile] = texturePath;
  }

  return {
    key: character.key,
    label: character.label,
    defaultClip: `${character.clipPrefix}_Idle.anim`,
    clipNames: Object.keys(clips),
    clips,
    indexByGuid: Object.fromEntries(
      Object.entries(fullIndexByGuid).filter(([guid]) => usedGuids.has(guid))
    ),
    outfits,
    sprites: spriteData,
    atlases,
    atlasSources
  };
}

function parseArtMatcher(prefabText, partKey) {
  const names = parseGameObjectNames(prefabText);
  const blocks = splitBlocks(prefabText, 114);
  const rootBlock = blocks.find((block) => block.includes("inputSprites:"));

  if (!rootBlock) {
    throw new Error("ArtMatcher root block not found.");
  }

  const outfits = {};
  const inputSprites = parseGuidList(rootBlock, "inputSprites", "outfits");

  for (const block of blocks) {
    const partValue = readInt(block, partKey);
    if (!partValue || !block.includes("outputSprites:")) {
      continue;
    }

    const outfitType = String(readInt(block, "outfitType"));
    if (EXCLUDED_OUTFIT_TYPES.has(outfitType)) {
      continue;
    }

    const gameObjectId = readMatch(block, /^\s*m_GameObject:\s*\{fileID:\s*(\d+)\}/m, 1);

    if (!outfits[outfitType]) {
      outfits[outfitType] = [];
    }

    outfits[outfitType].push({
      label: names.get(gameObjectId) || gameObjectId,
      part: partValue,
      behindLayer: readBool(block, "BehindLayer"),
      layerNumber: readInt(block, "LayerNumber"),
      specialLayering: readBool(block, "SpecialLayering"),
      hidesAnimalBody: readBool(block, "hidesAnimalBody"),
      hueShift: readFloat(block, "hueShift"),
      saturationShift: readFloat(block, "saturationShift"),
      valueShift: readFloat(block, "valueShift"),
      contrastShift: readFloat(block, "contrastShift", 1),
      colorize: readBool(block, "colorize"),
      outputSprites: parseGuidList(block, "outputSprites", "InvertFrontBack"),
      invertFrontBack: parseBoolList(block, "InvertFrontBack", "outputSpriteGameObject")
    });
  }

  for (const key of Object.keys(outfits)) {
    outfits[key].sort((left, right) => left.label.localeCompare(right.label));
  }

  return { inputSprites, outfits };
}

function parseGameObjectNames(text) {
  const names = new Map();
  const regex = /--- !u!1 &(\d+)\r?\nGameObject:\r?\n[\s\S]*?\r?\n  m_Name: ([^\r\n]+)/g;
  for (const match of text.matchAll(regex)) {
    names.set(match[1], match[2].trim());
  }
  return names;
}

function splitBlocks(text, typeId) {
  const regex = new RegExp(`(?:^|\\n)--- !u!${typeId} [\\s\\S]*?(?=\\n--- !u!|\\s*$)`, "g");
  return text.match(regex) || [];
}

function parseGuidList(block, key, nextKey) {
  const section = readMatch(
    block,
    new RegExp(`^  ${escapeRegex(key)}:\\r?\\n([\\s\\S]*?)^  ${escapeRegex(nextKey)}:`, "m"),
    1
  );

  if (!section) {
    return [];
  }

  return section
    .split(/\r?\n/)
    .map((line) => {
      const match = line.trim().match(/guid:\s*([0-9a-f]{32})/);
      return match ? match[1] : line.trim().startsWith("- ") ? null : undefined;
    })
    .filter((value) => value !== undefined);
}

function parseBoolList(block, key, nextKey) {
  const section = readMatch(
    block,
    new RegExp(`^  ${escapeRegex(key)}:\\r?\\n([\\s\\S]*?)^  ${escapeRegex(nextKey)}:`, "m"),
    1
  );

  if (!section) {
    return [];
  }

  return section
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith("- "))
    .map((line) => line.trim().endsWith("1"));
}

function loadClips(animationDir, prefix) {
  const clips = {};

  for (const name of fs.readdirSync(animationDir)) {
    if (!name.startsWith(prefix) || !name.endsWith(".anim")) {
      continue;
    }

    const clip = parseAnimationClip(fs.readFileSync(path.join(animationDir, name), "utf8"));
    if (clip.frames.length) {
      clips[name] = clip;
    }
  }

  return Object.fromEntries(Object.entries(clips).sort(([left], [right]) => left.localeCompare(right)));
}

function parseAnimationClip(text) {
  return {
    sampleRate: readFloat(text, "m_SampleRate", 12),
    loop: readBool(text, "m_LoopTime", true),
    frames: [...text.matchAll(/value:\s*\{fileID:\s*21300000,\s*guid:\s*([0-9a-f]{32}),\s*type:\s*2\}/g)].map((match) => match[1])
  };
}

function parseSpriteAsset(text) {
  const rect = [0, 0, 0, 0];
  rect[0] = readMatchNumber(text, /m_Rect:\s*\r?\n(?:.*\r?\n)*?\s*x:\s*([-0-9.]+)/m);
  rect[1] = readMatchNumber(text, /m_Rect:\s*\r?\n(?:.*\r?\n)*?\s*x:\s*[-0-9.]+\s*\r?\n\s*y:\s*([-0-9.]+)/m);
  rect[2] = readMatchNumber(text, /m_Rect:\s*\r?\n(?:.*\r?\n)*?\s*width:\s*([-0-9.]+)/m);
  rect[3] = readMatchNumber(text, /m_Rect:\s*\r?\n(?:.*\r?\n)*?\s*height:\s*([-0-9.]+)/m);

  const pivotX = readMatchNumber(text, /m_Pivot:\s*\{x:\s*([-0-9.]+), y:\s*[-0-9.]+\}/m);
  const pivotY = readMatchNumber(text, /m_Pivot:\s*\{x:\s*[-0-9.]+, y:\s*([-0-9.]+)\}/m);
  const ppu = readFloat(text, "m_PixelsToUnits", 100);
  const textureGuid = readMatch(text, /texture:\s*\{fileID:\s*\d+,\s*guid:\s*([0-9a-f]{32}),\s*type:\s*3\}/m, 1);
  const vertexCount = readInt(text, "m_VertexCount");
  const raw = Buffer.from(readMatch(text, /_typelessdata:\s*([0-9a-f]+)/m, 1), "hex");
  const indexBytes = Buffer.from(readMatch(text, /m_IndexBuffer:\s*([0-9a-f]+)/m, 1), "hex");

  const vertices = [];
  for (let index = 0; index < vertexCount; index += 1) {
    const offset = index * 12;
    vertices.push(Number(raw.readFloatLE(offset).toFixed(6)));
    vertices.push(Number(raw.readFloatLE(offset + 4).toFixed(6)));
  }

  const indices = [];
  for (let offset = 0; offset < indexBytes.length; offset += 2) {
    indices.push(indexBytes.readUInt16LE(offset));
  }

  const bounds = getBounds(vertices);
  return {
    textureGuid,
    rect: rect.map((value) => Number(value.toFixed(6))),
    drawRect: [
      Number(((-pivotX * rect[2]) / ppu).toFixed(6)),
      Number((((1 - pivotX) * rect[2]) / ppu).toFixed(6)),
      Number(((-pivotY * rect[3]) / ppu).toFixed(6)),
      Number((((1 - pivotY) * rect[3]) / ppu).toFixed(6))
    ],
    vertices,
    indices,
    bounds
  };
}

function getBounds(vertices) {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (let index = 0; index < vertices.length; index += 2) {
    minX = Math.min(minX, vertices[index]);
    maxX = Math.max(maxX, vertices[index]);
    minY = Math.min(minY, vertices[index + 1]);
    maxY = Math.max(maxY, vertices[index + 1]);
  }

  return [
    Number(minX.toFixed(6)),
    Number(maxX.toFixed(6)),
    Number(minY.toFixed(6)),
    Number(maxY.toFixed(6))
  ];
}

function readInt(text, field, fallback = 0) {
  const match = text.match(new RegExp(`^\\s*${escapeRegex(field)}:\\s*(\\d+)`, "m"));
  return match ? Number(match[1]) : fallback;
}

function readFloat(text, field, fallback = 0) {
  const match = text.match(new RegExp(`^\\s*${escapeRegex(field)}:\\s*([-0-9.]+)`, "m"));
  return match ? Number(match[1]) : fallback;
}

function readBool(text, field, fallback = false) {
  const match = text.match(new RegExp(`^\\s*${escapeRegex(field)}:\\s*([01])`, "m"));
  return match ? match[1] === "1" : fallback;
}

function readMatch(text, regex, index) {
  const match = text.match(regex);
  return match ? match[index] : "";
}

function readMatchNumber(text, regex) {
  return Number(readMatch(text, regex, 1));
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toWebPath(filePath) {
  return `./${path.relative(ROOT, filePath).replace(/\\/g, "/")}`;
}

main();
