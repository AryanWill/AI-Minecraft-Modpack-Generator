import { useState, type Dispatch, type SetStateAction } from 'react';
import type { PackMod, PackTarget } from '../lib/modpack';
import { buildTrailmarkQuestFiles, createPackBlueprint, searchAndSelectMods, type AiPackBlueprint } from '../lib/aiStudio';
import { getProjectVersionTargets } from '../lib/modrinthApi';

interface Props {
  target: PackTarget;
  setTarget: Dispatch<SetStateAction<PackTarget>>;
  setMods: Dispatch<SetStateAction<PackMod[]>>;
  setQuestFiles: Dispatch<SetStateAction<{ path: string; content: string }[]>>;
}

const EXAMPLE_PROMPT = 'Create a two-player survival RPG adventure with exploration, dangerous dungeons, a long questline, magic and technology progression, memorable boss fights, balanced firearms, vein mining, custom structures, and excellent performance with optional shaders. Keep it challenging but fair.';

export function AiStudioTab({ target, setTarget, setMods, setQuestFiles }: Props) {
  const [prompt, setPrompt] = useState(EXAMPLE_PROMPT);
  const [blueprint, setBlueprint] = useState<AiPackBlueprint | null>(null);
  const [loading, setLoading] = useState(false);
  const [stage, setStage] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [questTargets, setQuestTargets] = useState<{ gameVersion: string; loader: string }[]>([]);

  async function generate() {
    if (!prompt.trim() || !target.gameVersion || !target.loader) return;
    setLoading(true);
    setError('');
    setNotice('');
    setBlueprint(null);
    setQuestFiles([]);
    setQuestTargets([]);
    try {
      setStage('Designing the modpack and quest progression with your local AI…');
      const design = await createPackBlueprint(prompt, target);
      setBlueprint(design);
      setStage('Finding compatible mods on Modrinth…');
      const result = await searchAndSelectMods(design, target, setStage);
      setMods((current) => {
        const byId = new Map(current.map((mod) => [mod.projectId, mod]));
        for (const mod of result.mods) byId.set(mod.projectId, mod);
        return Array.from(byId.values());
      });
      if (result.skipped.length) {
        setNotice(`Some requests could not be fulfilled for this exact target: ${result.skipped.join('; ')}. The rest of the pack was prepared.`);
      }
      if (!result.mods.some((mod) => mod.projectId === 'vuUW6QpR')) {
        const supportedTargets = await getProjectVersionTargets('vuUW6QpR');
        setQuestTargets(supportedTargets.slice(0, 24));
        setNotice((current) => `${current ? current + ' ' : ''}No compatible Trailmark build exists for this Minecraft version and loader, so native in-game quest files cannot be installed yet. Pick one of the supported targets below and regenerate.`);
      } else {
        setQuestFiles(buildTrailmarkQuestFiles(design));
      }
      setNotice((current) => `${current ? current + ' ' : ''}Added ${result.mods.length} compatible mod selections to your Modpack tab. Review them before exporting.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      setStage('');
    }
  }

  return (
    <div className="tab-panels ai-studio">
      <section className="panel">
        <div className="studio-heading">
          <div>
            <p className="eyebrow">PROMPT-TO-PLAYABLE MODPACK</p>
            <h2>AI Modpack Studio</h2>
            <p className="status">Describe the world you want. Your local AI designs the progression, searches Modrinth, selects compatible mods, and writes a native Trailmark quest book when a supported build exists.</p>
          </div>
          <span className="studio-chip">Local AI · Ollama</span>
        </div>
        <div className="studio-target">
          <label>Minecraft version
            <input value={target.gameVersion} onChange={(event) => setTarget((current) => ({ ...current, gameVersion: event.target.value }))} disabled={loading} />
          </label>
          <label>Loader
            <select value={target.loader} onChange={(event) => setTarget((current) => ({ ...current, loader: event.target.value }))} disabled={loading}>
              {['fabric', 'neoforge', 'forge', 'quilt'].map((loader) => <option key={loader} value={loader}>{loader}</option>)}
            </select>
          </label>
        </div>
        <label className="studio-prompt-label" htmlFor="studio-prompt">Describe your dream modpack</label>
        <textarea id="studio-prompt" className="studio-prompt" rows={7} value={prompt} onChange={(event) => setPrompt(event.target.value)} disabled={loading} />
        <div className="studio-actions">
          <button type="button" onClick={generate} disabled={loading || !prompt.trim() || !target.gameVersion || !target.loader}>
            {loading ? 'Building your design…' : 'Generate my modpack with AI'}
          </button>
          {loading && <span className="status">{stage}</span>}
        </div>
        {error && <p className="status error" role="alert">{error}</p>}
        {notice && <p className="status success" role="status">{notice}</p>}
        {questTargets.length > 0 && (
          <div className="quest-target-picker">
            <strong>Targets with a published Trailmark quest-book build</strong>
            <div>{questTargets.map((option) => (
              <button key={`${option.gameVersion}-${option.loader}`} type="button" disabled={loading} onClick={() => {
                setTarget({ gameVersion: option.gameVersion, loader: option.loader });
                setMods([]);
                setQuestFiles([]);
                setBlueprint(null);
                setNotice(`Target changed to Minecraft ${option.gameVersion} · ${option.loader}. Generate again to rebuild every mod for this target.`);
                setQuestTargets([]);
              }}>
                Minecraft {option.gameVersion} · {option.loader}
              </button>
            ))}</div>
          </div>
        )}
      </section>

      {blueprint && (
        <>
          <section className="panel">
            <p className="eyebrow">AI DESIGN</p>
            <h2>{blueprint.title}</h2>
            <p className="status">{blueprint.summary}</p>
            <h3>Mod searches</h3>
            <ul className="studio-pills">{blueprint.modSearchQueries.map((query) => <li key={query}>{query}</li>)}</ul>
            <div className="studio-columns">
              <div><h3>Performance plan</h3><ul>{blueprint.performanceNotes.map((item) => <li key={item}>{item}</li>)}</ul></div>
              <div><h3>Multiplayer plan</h3><ul>{blueprint.multiplayerNotes.map((item) => <li key={item}>{item}</li>)}</ul></div>
            </div>
          </section>
          <section className="panel">
            <p className="eyebrow">GENERATED QUEST BOOK</p>
            <h2>{blueprint.chapters.length} chapters · {blueprint.chapters.reduce((sum, chapter) => sum + chapter.quests.length, 0)} quests</h2>
            {blueprint.chapters.map((chapter, index) => (
              <div className="quest-chapter" key={chapter.id}>
                <h3>{index + 1}. {chapter.title}</h3>
                <p className="status">{chapter.subtitle}</p>
                <ol>{chapter.quests.map((quest) => <li key={quest.id}><strong>{quest.title}</strong><span> — {quest.description}</span></li>)}</ol>
              </div>
            ))}
            {<p className="status success">Native quest files will be included in the .mrpack export when Trailmark is compatible with this target.</p>}
          </section>
        </>
      )}
    </div>
  );
}
