import type { Pack, PackMod } from './modpack';
import type { ModrinthVersion, ModrinthVersionDependency } from './modrinthApi';

interface RawDependency {
  version_id: string | null;
  project_id: string | null;
  dependency_type: 'required' | 'optional' | 'incompatible' | 'embedded';
}
interface RawVersion {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  game_versions: string[];
  loaders: string[];
  dependencies: RawDependency[];
  files: { url: string; filename: string; primary: boolean; hashes: { sha512?: string } }[];
}
interface RawProject {
  id: string;
  title: string;
  icon_url: string | null;
  client_side?: 'required' | 'optional' | 'unsupported' | 'unknown';
  server_side?: 'required' | 'optional' | 'unsupported' | 'unknown';
}

function normalizeVersion(raw: RawVersion): ModrinthVersion {
  const file = raw.files.find((item) => item.primary) ?? raw.files[0];
  return {
    id: raw.id,
    projectId: raw.project_id,
    name: raw.name,
    versionNumber: raw.version_number,
    gameVersions: raw.game_versions,
    loaders: raw.loaders,
    dependencies: raw.dependencies.map((dependency): ModrinthVersionDependency => ({
      versionId: dependency.version_id,
      projectId: dependency.project_id,
      dependencyType: dependency.dependency_type,
    })),
    downloadUrl: file?.url ?? '',
    filename: file?.filename ?? '',
    sha512: file?.hashes.sha512 ?? '',
  };
}

async function api<T>(path: string): Promise<T> {
  const response = await fetch(`https://api.modrinth.com/v2${path}`);
  if (!response.ok) throw new Error(`Modrinth API error ${response.status} for ${path}`);
  return response.json() as Promise<T>;
}

async function versionById(id: string): Promise<ModrinthVersion> {
  return normalizeVersion(await api<RawVersion>(`/version/${encodeURIComponent(id)}`));
}

async function compatibleVersion(
  projectId: string,
  gameVersion: string,
  loader: string,
  requiredBy: string,
): Promise<ModrinthVersion> {
  const params = new URLSearchParams({
    loaders: JSON.stringify([loader]),
    game_versions: JSON.stringify([gameVersion]),
  });
  const versions = await api<RawVersion[]>(`/project/${encodeURIComponent(projectId)}/version?${params}`);
  if (versions.length > 0) return normalizeVersion(versions[0]);

  // Fetch releases for this Minecraft version without a loader filter so the
  // error can explain whether the dependency exists for another loader.
  const gameVersionParams = new URLSearchParams({
    game_versions: JSON.stringify([gameVersion]),
  });
  const alternatives = await api<RawVersion[]>(
    `/project/${encodeURIComponent(projectId)}/version?${gameVersionParams}`,
  );
  const availableLoaders = Array.from(new Set(alternatives.flatMap((version) => version.loaders))).sort();
  const details = await projectDetails(projectId);
  const loaderHint = availableLoaders.length > 0
    ? ` Available loader(s) for Minecraft ${gameVersion}: ${availableLoaders.join(', ')}.`
    : ` Modrinth lists no releases for Minecraft ${gameVersion}.`;

  throw new Error(
    `Required dependency "${details.title}" (${projectId}), required by "${requiredBy}", has no ${loader} version for Minecraft ${gameVersion}.${loaderHint} Remove or replace "${requiredBy}", or choose a pack loader supported by both mods.`,
  );
}

async function projectDetails(projectId: string): Promise<RawProject> {
  return api<RawProject>(`/project/${encodeURIComponent(projectId)}`);
}

function assertCompatible(version: ModrinthVersion, gameVersion: string, loader: string, title: string): void {
  if (!version.gameVersions.includes(gameVersion)) {
    throw new Error(`${title} (${version.versionNumber}) does not support Minecraft ${gameVersion}`);
  }
  if (!version.loaders.includes(loader)) {
    throw new Error(`${title} does not support loader ${loader}`);
  }
  if (!version.downloadUrl || !version.filename || !version.sha512) {
    throw new Error(`${title} is missing a download URL, filename, or SHA-512 hash on Modrinth`);
  }
}

function checkConflicts(mods: PackMod[]): void {
  for (let i = 0; i < mods.length; i += 1) {
    const current = mods[i];
    const incompatible = new Set(
      current.version.dependencies
        .filter((dependency) => dependency.dependencyType === 'incompatible' && dependency.projectId)
        .map((dependency) => dependency.projectId as string),
    );
    const conflict = mods.find((other, index) =>
      index !== i && (incompatible.has(other.projectId) ||
        other.version.dependencies.some((dependency) =>
          dependency.dependencyType === 'incompatible' && dependency.projectId === current.projectId)),
    );
    if (conflict) throw new Error(`${current.title} conflicts with ${conflict.title}`);
  }
}

/** Recursively adds every required Modrinth dependency and rejects incompatibilities. */
export async function resolvePackDependencies(pack: Pack): Promise<Pack> {
  const resolved = new Map<string, PackMod>(pack.mods.map((mod) => [mod.projectId, mod]));
  const visiting = new Set<string>();

  async function visit(mod: PackMod): Promise<void> {
    if (visiting.has(mod.projectId)) return;
    visiting.add(mod.projectId);
    assertCompatible(mod.version, pack.target.gameVersion, pack.target.loader, mod.title);

    for (const dependency of mod.version.dependencies.filter((item) => item.dependencyType === 'required')) {
      let version: ModrinthVersion;
      if (dependency.versionId) {
        version = await versionById(dependency.versionId);
      } else if (dependency.projectId) {
        version = await compatibleVersion(dependency.projectId, pack.target.gameVersion, pack.target.loader, mod.title);
      } else {
        throw new Error(`A required dependency of ${mod.title} has no project or version ID`);
      }

      const projectId = dependency.projectId ?? version.projectId;
      if (version.projectId !== projectId) {
        throw new Error(`Modrinth returned a mismatched version for required dependency ${projectId}`);
      }
      const existing = resolved.get(projectId);
      if (existing) {
        if (dependency.versionId && existing.version.id !== dependency.versionId) {
          throw new Error(`${existing.title} is already in the pack, but ${mod.title} requires a different version`);
        }
        continue;
      }

      const details = await projectDetails(projectId);
      const dependencyMod: PackMod = {
        projectId,
        title: details.title,
        iconUrl: details.icon_url,
        version,
      };
      assertCompatible(version, pack.target.gameVersion, pack.target.loader, details.title);
      resolved.set(projectId, dependencyMod);
      await visit(dependencyMod);
    }
  }

  for (const mod of pack.mods) await visit(mod);
  const result: Pack = { ...pack, mods: Array.from(resolved.values()) };
  checkConflicts(result.mods);
  return result;
}

function bytesToHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function downloadAndVerify(mod: PackMod): Promise<{ sha1: string; sha512: string; fileSize: number }> {
  const response = await fetch(mod.version.downloadUrl);
  if (!response.ok) throw new Error(`Download failed for ${mod.title}: HTTP ${response.status}`);
  const data = await response.arrayBuffer();
  const [sha1Digest, sha512Digest] = await Promise.all([
    crypto.subtle.digest('SHA-1', data),
    crypto.subtle.digest('SHA-512', data),
  ]);
  const sha1 = bytesToHex(sha1Digest);
  const sha512 = bytesToHex(sha512Digest);
  const expected = mod.version.sha512.toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(expected)) throw new Error(`Modrinth returned an invalid SHA-512 hash for ${mod.title}`);
  if (sha512 !== expected) throw new Error(`SHA-512 verification failed for ${mod.title}. The file was not added to the pack.`);
  return { sha1, sha512, fileSize: data.byteLength };
}


const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry { name: string; data: Uint8Array; }
function makeZip(entries: ZipEntry[]): Blob {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const checksum = crc32(entry.data);
    const local = new Uint8Array(30 + name.length);
    const lv = viewOf(local);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(12, 0x0021, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, entry.data.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    localParts.push(local, entry.data);

    const central = new Uint8Array(46 + name.length);
    const cv = viewOf(central);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(14, 0x0021, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, entry.data.length, true);
    cv.setUint32(24, entry.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    centralParts.push(central);
    offset += local.length + entry.data.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = viewOf(end);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return new Blob([...localParts, ...centralParts, end], { type: 'application/zip' });
}

async function getLoaderVersion(loader: string, gameVersion: string): Promise<string> {
  if (loader === 'fabric' || loader === 'quilt') {
    const base = loader === 'fabric' ? 'https://meta.fabricmc.net/v2' : 'https://meta.quiltmc.org/v3';
    const response = await fetch(`${base}/versions/loader/${encodeURIComponent(gameVersion)}`);
    if (!response.ok) throw new Error(`Could not load ${loader} versions for Minecraft ${gameVersion}`);
    const versions = await response.json() as { loader?: { version?: string; stable?: boolean } }[];
    const selected = versions.find((item) => item.loader?.stable) ?? versions[0];
    if (!selected?.loader?.version) throw new Error(`No compatible ${loader} loader version exists for Minecraft ${gameVersion}`);
    return selected.loader.version;
  }

  if (loader === 'forge') {
    const response = await fetch('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json');
    if (!response.ok) throw new Error('Could not load Forge version metadata');
    const data = await response.json() as { promos?: Record<string, string> };
    const forgeVersion = data.promos?.[`${gameVersion}-recommended`] ?? data.promos?.[`${gameVersion}-latest`];
    if (!forgeVersion) throw new Error(`No recommended Forge version is published for Minecraft ${gameVersion}`);
    return forgeVersion;
  }

  if (loader === 'neoforge') {
    const response = await fetch('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml');
    if (!response.ok) throw new Error('Could not load NeoForge version metadata');
    const xml = await response.text();
    const match = gameVersion.match(/^1\.(\d+)\.(\d+)$/);
    if (!match) throw new Error(`Could not map Minecraft ${gameVersion} to a NeoForge release line`);
    const prefix = `${match[1]}.${match[2]}.`;
    const candidates = Array.from(xml.matchAll(/<version>([^<]+)<\/version>/g), (item) => item[1])
      .filter((version): version is string => Boolean(version) && version.startsWith(prefix) && !/(alpha|beta|rc)/i.test(version));
    candidates.sort((a, b) => {
      const left = a.split('.').map(Number);
      const right = b.split('.').map(Number);
      for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
        const difference = (right[index] ?? 0) - (left[index] ?? 0);
        if (difference !== 0) return difference;
      }
      return 0;
    });
    if (!candidates[0]) throw new Error(`No NeoForge version was found for Minecraft ${gameVersion}`);
    return candidates[0];
  }

  throw new Error(`Export for loader "${loader}" is not supported yet`);
}

function safeFilename(filename: string): string {
  const cleaned = filename.replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '');
  if (!cleaned || cleaned === '.jar') throw new Error('A mod has an invalid filename');
  return cleaned;
}

export interface ExportProgress {
  stage: 'resolving' | 'downloading' | 'packaging';
  completed: number;
  total: number;
  message: string;
}

export interface ExportedPack { blob: Blob; filename: string; resolvedPack: Pack; }

export interface PackOverride { path: string; content: string; }

/** Builds a standard Modrinth .mrpack with verified download metadata for each mod. */
export async function buildMrpack(
  pack: Pack,
  onProgress?: (progress: ExportProgress) => void,
  overrides: PackOverride[] = [],
): Promise<ExportedPack> {
  if (!pack.target.gameVersion || !pack.target.loader) throw new Error('Choose a Minecraft version and loader first');
  if (pack.mods.length === 0) throw new Error('Add at least one mod before exporting');

  onProgress?.({ stage: 'resolving', completed: 0, total: 1, message: 'Resolving required dependencies…' });
  const resolvedPack = await resolvePackDependencies(pack);
  onProgress?.({ stage: 'downloading', completed: 0, total: resolvedPack.mods.length, message: 'Downloading and verifying mod files…' });

  const files: {
    path: string;
    hashes: { sha1: string; sha512: string };
    env: { client: 'required' | 'optional' | 'unsupported'; server: 'required' | 'optional' | 'unsupported' };
    downloads: string[];
    fileSize: number;
  }[] = [];
  const usedFilenames = new Set<string>();
  for (let index = 0; index < resolvedPack.mods.length; index += 1) {
    const mod = resolvedPack.mods[index];
    const [verified, details] = await Promise.all([
      downloadAndVerify(mod),
      projectDetails(mod.projectId),
    ]);
    const baseFilename = safeFilename(mod.version.filename);
    const filename = usedFilenames.has(baseFilename.toLowerCase())
      ? `${baseFilename.replace(/\.jar$/i, '')}-${mod.projectId}.jar`
      : baseFilename;
    usedFilenames.add(filename.toLowerCase());
    const side = (value: RawProject['client_side']): 'required' | 'optional' | 'unsupported' =>
      value === 'optional' || value === 'unsupported' ? value : 'required';
    files.push({
      path: `mods/${filename}`,
      hashes: { sha1: verified.sha1, sha512: verified.sha512 },
      env: { client: side(details.client_side), server: side(details.server_side) },
      downloads: [mod.version.downloadUrl],
      fileSize: verified.fileSize,
    });
    onProgress?.({
      stage: 'downloading',
      completed: index + 1,
      total: resolvedPack.mods.length,
      message: `Downloaded and verified ${mod.title} (${index + 1}/${resolvedPack.mods.length})`,
    });
  }

  const loaderVersion = await getLoaderVersion(pack.target.loader, pack.target.gameVersion);
  const loaderDependencyName: Record<string, string> = {
    fabric: 'fabric-loader',
    quilt: 'quilt-loader',
    forge: 'forge',
    neoforge: 'neoforge',
  };
  const safeOverrides = overrides.map((file) => {
    if (!file.path.startsWith('overrides/') || file.path.includes('..') || file.path.startsWith('/') || file.path.includes('\\')) {
      throw new Error(`Unsafe pack override path: ${file.path}`);
    }
    return { name: file.path, data: new TextEncoder().encode(file.content) };
  });
  const overridePaths = new Set<string>();
  for (const file of safeOverrides) {
    if (overridePaths.has(file.name)) throw new Error(`Duplicate pack override: ${file.name}`);
    overridePaths.add(file.name);
  }

  const manifest = {
    formatVersion: 1,
    game: 'minecraft',
    versionId: `AI-Modpack-${pack.target.gameVersion}-${pack.target.loader}`,
    name: `AI Modpack ${pack.target.gameVersion} (${pack.target.loader})`,
    summary: `Generated with AI Minecraft Modpack Studio. Includes ${resolvedPack.mods.length} verified mods.`,
    files,
    ...(safeOverrides.length > 0 ? { overrides: 'overrides' } : {}),
    dependencies: {
      minecraft: pack.target.gameVersion,
      [loaderDependencyName[pack.target.loader] ?? pack.target.loader]: loaderVersion,
    },
  };

  onProgress?.({ stage: 'packaging', completed: 0, total: 1, message: 'Creating Modrinth .mrpack archive…' });
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
  const blob = makeZip([{ name: 'modrinth.index.json', data: manifestBytes }, ...safeOverrides]);
  const filename = `AI-Modpack-${pack.target.gameVersion}-${pack.target.loader}.mrpack`;
  onProgress?.({ stage: 'packaging', completed: 1, total: 1, message: 'Modpack archive is ready' });
  return { blob, filename, resolvedPack };
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
