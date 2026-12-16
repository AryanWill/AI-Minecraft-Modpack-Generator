import { useState, type Dispatch, type SetStateAction } from 'react';
import { buildMrpack, saveBlob, type ExportProgress, type PackOverride } from '../lib/modrinthPack';
import type { PackMod, PackTarget } from '../lib/modpack';

interface ModpackTabProps {
  target: PackTarget;
  mods: PackMod[];
  setMods: Dispatch<SetStateAction<PackMod[]>>;
  questFiles: PackOverride[];
}

export function ModpackTab({ target, mods, setMods, questFiles }: ModpackTabProps) {
  const targetReady = target.gameVersion !== '' && target.loader !== '';
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function handleExport() {
    setExporting(true);
    setError(null);
    setSuccess(null);
    setProgress({ stage: 'resolving', completed: 0, total: 1, message: 'Starting pack validation…' });
    try {
      const result = await buildMrpack({ target, mods }, setProgress, questFiles);
      setMods(result.resolvedPack.mods);
      saveBlob(result.blob, result.filename);
      const added = result.resolvedPack.mods.length - mods.length;
      setSuccess(
        `Exported ${result.filename}. ${result.resolvedPack.mods.length} mods were listed and SHA-512 verified.` +
        (questFiles.length > 0 ? ` Included ${questFiles.length} AI-generated Trailmark quest/config files.` : '') +
        (added > 0 ? ` Added ${added} required dependenc${added === 1 ? 'y' : 'ies'} automatically.` : ''),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  }

  function handleRemove(projectId: string) {
    setMods((current) => current.filter((mod) => mod.projectId !== projectId));
    setSuccess(null);
    setError(null);
  }

  return (
    <div className="tab-panels">
      <section className="panel">
        <h2>Pack target</h2>
        {targetReady ? (
          <p className="status">Minecraft {target.gameVersion} · {target.loader}</p>
        ) : (
          <p className="status">No target chosen yet — pick one in Mod Search.</p>
        )}
        {questFiles.length > 0 && <p className="status success">AI quest book ready: {questFiles.length} files will be included in the export.</p>}
        <p className="status">
          Export downloads every selected mod, resolves required dependencies recursively, checks incompatibilities,
          verifies each file against Modrinth SHA-512 metadata, and packages the JARs into an offline-friendly Modrinth pack.
        </p>
        <button type="button" onClick={handleExport} disabled={!targetReady || mods.length === 0 || exporting}>
          {exporting ? 'Building modpack…' : 'Resolve dependencies & export .mrpack'}
        </button>
        {progress && exporting && (
          <p className="status" aria-live="polite">
            {progress.message}
            {progress.total > 1 ? ` · ${progress.completed}/${progress.total}` : ''}
          </p>
        )}
        {error && <p className="status error" role="alert">{error}</p>}
        {success && <p className="status success" role="status">{success}</p>}
      </section>

      <section className="panel">
        <h2>Mods ({mods.length})</h2>
        {mods.length === 0 && <p className="status">No mods added yet — add some from Mod Search.</p>}
        {mods.length > 0 && (
          <ul className="mod-list">
            {mods.map((mod) => (
              <li key={mod.projectId} className="mod-row">
                {mod.iconUrl ? <img src={mod.iconUrl} alt="" className="mod-row-icon" /> : <div className="mod-row-icon" />}
                <div className="mod-row-body">
                  <div className="mod-row-title">{mod.title}</div>
                  <p className="mod-row-description">{mod.version.name} ({mod.version.versionNumber})</p>
                </div>
                <button type="button" onClick={() => handleRemove(mod.projectId)} disabled={exporting}>Remove</button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
