import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const REPO_RAW_BASE = 'https://raw.githubusercontent.com/Sjnn/resonance-data/main';
const ROOT = process.cwd();
const GAME_DIR = path.join(ROOT, 'wuwa');
const IMAGE_NAMES = ['icon.png', 'icon.webp', 'icon.jpg', 'avatar.png'];
const SPLASH_NAMES = ['splash.png', 'splash.webp', 'splash.jpg', 'portrait.png', 'portrait.webp'];

const VALID_ELEMENTS = new Set(['Aero', 'Electro', 'Fusion', 'Glacio', 'Havoc', 'Spectro']);
const VALID_WEAPONS = new Set(['Broadblade', 'Gauntlets', 'Pistols', 'Rectifier', 'Sword']);
const VALID_ROLES = new Set(['main-dps', 'sub-dps', 'buffer', 'sustain', 'debuffer']);
const VALID_ROTATIONS = new Set(['sustained', 'quickswap']);

function isAllowedDuplicateIcon(category, id) {
  return category === 'characters' && id.startsWith('rover-');
}

function findEntityImage(entityDir, relativeUrlBase, candidateNames = IMAGE_NAMES) {
  for (const fileName of candidateNames) {
    if (fs.existsSync(path.join(entityDir, fileName))) {
      return `${REPO_RAW_BASE}/${relativeUrlBase}/${fileName}`;
    }
  }
  return undefined;
}

function resolveLocalRepoPath(url) {
  const prefix = `${REPO_RAW_BASE}/`;
  if (!url || !url.startsWith(prefix)) return undefined;
  return path.join(ROOT, url.slice(prefix.length));
}

function verifyReferencedImage(category, dirName, url, fieldName) {
  const localPath = resolveLocalRepoPath(url);
  if (localPath && !fs.existsSync(localPath)) {
    throw new Error(
      `wuwa/${category}/${dirName}/data.json ${fieldName} references missing file: ${path.relative(ROOT, localPath)}`
    );
  }
  return localPath;
}

function loadCategoryFolders(category, seenIconHashes) {
  const categoryDir = path.join(GAME_DIR, category);
  if (!fs.existsSync(categoryDir)) return [];

  const entries = fs.readdirSync(categoryDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  const seenIds = new Set();
  const items = [];

  for (const dir of entries) {
    const entityDir = path.join(categoryDir, dir.name);
    const dataPath = path.join(entityDir, 'data.json');
    if (!fs.existsSync(dataPath)) {
      throw new Error(`Missing data.json inside wuwa/${category}/${dir.name}`);
    }

    const record = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
    if (record.id !== dir.name) {
      throw new Error(`Folder name "${dir.name}" does not match id "${record.id}" in wuwa/${category}`);
    }
    if (!record.name || typeof record.name !== 'string') {
      throw new Error(`Missing valid "name" in wuwa/${category}/${dir.name}/data.json`);
    }
    if (seenIds.has(record.id)) {
      throw new Error(`Duplicate id "${record.id}" in ${category}`);
    }
    seenIds.add(record.id);

    const remoteImageUrl = findEntityImage(entityDir, `wuwa/${category}/${dir.name}`, IMAGE_NAMES);
    if (!remoteImageUrl && !record.remoteImageUrl) {
      throw new Error(`Missing icon image (${IMAGE_NAMES.join(', ')}) in wuwa/${category}/${dir.name}`);
    }
    if (remoteImageUrl && !record.remoteImageUrl) {
      record.remoteImageUrl = remoteImageUrl;
    }

    const localIconPath = verifyReferencedImage(category, dir.name, record.remoteImageUrl, 'remoteImageUrl');
    if (localIconPath) {
      const iconHash = crypto.createHash('sha256').update(fs.readFileSync(localIconPath)).digest('hex');
      if (seenIconHashes.has(iconHash)) {
        const prev = seenIconHashes.get(iconHash);
        const bothRover =
          isAllowedDuplicateIcon(category, dir.name) &&
          isAllowedDuplicateIcon(prev.category, prev.id);
        if (!bothRover) {
          throw new Error(
            `Duplicate icon hash (${iconHash.slice(0, 12)}) between wuwa/${prev.category}/${prev.id} and wuwa/${category}/${dir.name}`
          );
        }
      } else {
        seenIconHashes.set(iconHash, { category, id: dir.name });
      }
    }

    if (record.remoteSplashUrl) {
      verifyReferencedImage(category, dir.name, record.remoteSplashUrl, 'remoteSplashUrl');
    } else {
      findEntityImage(entityDir, `wuwa/${category}/${dir.name}`, SPLASH_NAMES);
    }

    items.push(record);
  }

  return items;
}

const seenIconHashes = new Map();
const rawCharacters = loadCategoryFolders('characters', seenIconHashes);
const weapons = loadCategoryFolders('weapons', seenIconHashes);
const bosses = loadCategoryFolders('bosses', seenIconHashes);
const echoes = loadCategoryFolders('echoes', seenIconHashes);

const weaponIds = new Set(weapons.map((w) => w.id));
const echoIds = new Set(echoes.map((e) => e.id));

for (const w of weapons) {
  if (!VALID_WEAPONS.has(w.weaponType)) {
    throw new Error(`Weapon "${w.id}" has invalid weaponType: ${w.weaponType}`);
  }
  if (w.rarity !== 4 && w.rarity !== 5) {
    throw new Error(`Weapon "${w.id}" has invalid rarity: ${w.rarity}`);
  }
}

for (const b of bosses) {
  if (b.element && !VALID_ELEMENTS.has(b.element)) {
    throw new Error(`Boss "${b.id}" has invalid element: ${b.element}`);
  }
  if (b.echoSetId && !echoIds.has(b.echoSetId)) {
    throw new Error(`Boss "${b.id}" references unknown echoSetId: "${b.echoSetId}"`);
  }
  if (Array.isArray(b.echoSetIds)) {
    for (const eid of b.echoSetIds) {
      if (!echoIds.has(eid)) {
        throw new Error(`Boss "${b.id}" references unknown echoSetIds entry: "${eid}"`);
      }
    }
  }
}

const builds = [];

const characters = rawCharacters.map(({ build, ...charData }) => {
  if (typeof charData.dataComplete !== 'boolean') {
    throw new Error(`Character "${charData.id}" must explicitly set boolean "dataComplete"`);
  }

  if (charData.dataComplete) {
    if (!VALID_ELEMENTS.has(charData.element)) {
      throw new Error(`Character "${charData.id}" has invalid element: ${charData.element}`);
    }
    if (!VALID_WEAPONS.has(charData.weaponType)) {
      throw new Error(`Character "${charData.id}" has invalid weaponType: ${charData.weaponType}`);
    }
    if (charData.rarity !== 4 && charData.rarity !== 5) {
      throw new Error(`Character "${charData.id}" has invalid rarity: ${charData.rarity}`);
    }
    if (Array.isArray(charData.roles)) {
      for (const r of charData.roles) {
        if (!VALID_ROLES.has(r)) {
          throw new Error(`Character "${charData.id}" has invalid role: ${r}`);
        }
      }
    }
    if (charData.rotationType && !VALID_ROTATIONS.has(charData.rotationType)) {
      throw new Error(`Character "${charData.id}" has invalid rotationType: ${charData.rotationType}`);
    }
    if (!charData.ascensionMaterials || typeof charData.ascensionMaterials !== 'object') {
      throw new Error(`Character "${charData.id}" is missing ascensionMaterials`);
    }
  }

  if (build && typeof build === 'object') {
    if (Array.isArray(build.weapons)) {
      for (const wid of build.weapons) {
        if (!weaponIds.has(wid)) {
          throw new Error(`Character "${charData.id}" build references unknown weapon: "${wid}"`);
        }
      }
    }
    if (Array.isArray(build.echoSets)) {
      for (const eid of build.echoSets) {
        if (!echoIds.has(eid)) {
          throw new Error(`Character "${charData.id}" build references unknown echoSet: "${eid}"`);
        }
      }
    }

    builds.push({
      characterId: charData.id,
      role: Array.isArray(charData.roles) && charData.roles[0] ? charData.roles[0] : 'main-dps',
      ...build,
    });
  }

  return charData;
});

function computeContentHash(payload) {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        schemaVersion: payload.schemaVersion,
        characters: payload.characters,
        weapons: payload.weapons,
        bosses: payload.bosses,
        echoes: payload.echoes,
        builds: payload.builds,
      })
    )
    .digest('hex');
}

const datasetPath = path.join(GAME_DIR, 'dataset.json');
const manifestPath = path.join(ROOT, 'manifest.json');

const existingDataset = fs.existsSync(datasetPath)
  ? JSON.parse(fs.readFileSync(datasetPath, 'utf8'))
  : null;
const existingManifest = fs.existsSync(manifestPath)
  ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  : null;

const newContentHash = computeContentHash({
  schemaVersion: 1,
  characters,
  weapons,
  bosses,
  echoes,
  builds,
});

const contentUnchanged =
  existingDataset &&
  typeof existingDataset.updatedAt === 'string' &&
  typeof existingDataset.version === 'string' &&
  computeContentHash(existingDataset) === newContentHash;

const now = contentUnchanged ? existingDataset.updatedAt : new Date().toISOString();
const datasetVersion = contentUnchanged ? existingDataset.version : `synced-${now}`;
const manifestVersion =
  contentUnchanged && existingManifest?.games?.wuwa?.version
    ? existingManifest.games.wuwa.version
    : now.slice(0, 10).replace(/-/g, '.');

const dataset = {
  schemaVersion: 1,
  version: datasetVersion,
  updatedAt: now,
  characters,
  weapons,
  bosses,
  echoes,
  builds,
};

const datasetJson = JSON.stringify(dataset, null, 2) + '\n';
fs.writeFileSync(datasetPath, datasetJson, 'utf8');

const sha256 = crypto.createHash('sha256').update(datasetJson).digest('hex');

const appReleasePath = path.join(ROOT, 'app-release.json');
const appInfo = fs.existsSync(appReleasePath)
  ? JSON.parse(fs.readFileSync(appReleasePath, 'utf8'))
  : {
      latestVersion: '1.0.0',
      minSupportedVersion: '1.0.0',
      releaseUrl: 'https://github.com/Sjnn/Resonance/releases/latest',
      changelog: [],
    };

const manifest = {
  schemaVersion: 1,
  updatedAt: now,
  app: appInfo,
  games: {
    wuwa: {
      version: manifestVersion,
      path: 'wuwa/dataset.json',
      sha256,
      counts: {
        characters: characters.length,
        weapons: weapons.length,
        bosses: bosses.length,
        echoes: echoes.length,
        builds: builds.length,
      },
    },
  },
};

fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(
  `Built wuwa/dataset.json (${characters.length} chars, ${weapons.length} weapons, ${bosses.length} bosses, ${echoes.length} echoes, ${builds.length} builds) [${contentUnchanged ? 'unchanged' : 'updated'}]`
);
console.log(`SHA-256: ${sha256}`);
