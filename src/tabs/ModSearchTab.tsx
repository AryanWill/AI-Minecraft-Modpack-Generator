import { useEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import { fetchModLoaders, getCompatibleVersions, searchMods, type ModrinthSearchHit } from '../lib/modrinthApi';
import { fetchModrinthVersions } from '../lib/modrinthVersions';
import { addModToPack, type PackMod, type PackTarget } from '../lib/modpack';
import { runAiModSearch } from '../lib/aiModSearch';
import {
  countHitsByVersion,
  defaultModSearcher,
  filterByGameVersion,
  searchAcrossPositives,
  sortVersionCountsByRecency,
} from '../lib/modSearcher';
import { formatKeywordQuery, parseKeywordQuery } from '../lib/keywordQuery';
import { colorForVersionType } from '../lib/versionTypeColors';
import './ModSearchTab.css';

const PAGE_SIZE = 20;
const MAX_QUERY_DISPLAY_LENGTH = 30;

function truncateForDisplay(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

interface ModSearchTabProps {
  target: PackTarget;
  setTarget: Dispatch<SetStateAction<PackTarget>>;
  mods: PackMod[];
  setMods: Dispatch<SetStateAction<PackMod[]>>;
}

interface RowStatus {
  ok: boolean;
  message: string;
}

export function ModSearchTab({ target, setTarget, mods, setMods }: ModSearchTabProps) {
  const [loaders, setLoaders] = useState<string[]>([]);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  // Every version's release date, used to order the Versions sidebar list
  // newest-first, and its type (release/snapshot/beta/alpha/other), used for
  // the include-types filter and each row's left border color.
  const [versionDates, setVersionDates] = useState<Map<string, string>>(new Map());
  const [versionTypes, setVersionTypes] = useState<Map<string, string>>(new Map());

  useEffect(() => {
    Promise.all([fetchModrinthVersions(), fetchModLoaders()])
      .then(([versions, loaderList]) => {
        setVersionDates(new Map(versions.map((v) => [v.id, v.releasedAt])));
        setVersionTypes(new Map(versions.map((v) => [v.id, v.type])));
        const releases = versions
          .filter((v) => v.type === 'release')
          .sort((a, b) => Date.parse(b.releasedAt) - Date.parse(a.releasedAt));
        setLoaders(loaderList);
        setTarget((prev) => ({
          gameVersion: prev.gameVersion || releases[0]?.id || '',
          loader: prev.loader || (loaderList.includes('fabric') ? 'fabric' : (loaderList[0] ?? '')),
        }));
      })
      .catch((e) => setTargetsError(e instanceof Error ? e.message : String(e)));
  }, [setTarget]);

  const locked = mods.length > 0;
  const targetReady = target.gameVersion !== '' && target.loader !== '';

  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState<string | null>(null);
  // 'browse': blank query, one large batch (Modrinth's max: 100 results).
  // 'keyword' / 'ai': the full deduped aggregate across every positive search.
  // Either way, the whole batch is cached once and paginated client-side.
  const [resultsMode, setResultsMode] = useState<'browse' | 'keyword' | 'ai' | null>(null);
  // Every poll to Modrinth is version-agnostic (see lib/modrinthApi.ts) — this
  // holds whatever was actually fetched, unfiltered by version. Filtering for
  // the selected version happens below, purely client-side, so switching
  // versions never re-fetches.
  const [rawResults, setRawResults] = useState<ModrinthSearchHit[] | null>(null);
  const [offset, setOffset] = useState(0);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [rowStatus, setRowStatus] = useState<Record<string, RowStatus>>({});
  const [addingId, setAddingId] = useState<string | null>(null);

  const versionFilteredResults = useMemo(
    () => (rawResults ? filterByGameVersion(rawResults, target.gameVersion) : null),
    [rawResults, target.gameVersion],
  );

  const totalHits = versionFilteredResults?.length ?? 0;

  const visibleResults = useMemo(() => {
    if (!versionFilteredResults) return null;
    return versionFilteredResults.slice(offset, offset + PAGE_SIZE);
  }, [versionFilteredResults, offset]);

  // Tallied from the full unfiltered result set, not the version-filtered
  // view — the point is to show which versions have results at all. Ordered
  // newest-release-first rather than by count.
  const versionCounts = useMemo(
    () => sortVersionCountsByRecency(rawResults ? countHitsByVersion(rawResults) : [], versionDates),
    [rawResults, versionDates],
  );

  const availableVersionTypes = useMemo(
    () => Array.from(new Set(versionCounts.map(({ version }) => versionTypes.get(version) ?? 'other'))).sort(),
    [versionCounts, versionTypes],
  );

  const [includeVersionTypes, setIncludeVersionTypes] = useState<Set<string>>(new Set(['release']));

  function toggleVersionType(type: string) {
    setIncludeVersionTypes((prev) => {
      const next = new Set(prev);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  }

  const visibleVersionCounts = useMemo(
    () => versionCounts.filter(({ version }) => includeVersionTypes.has(versionTypes.get(version) ?? 'other')),
    [versionCounts, versionTypes, includeVersionTypes],
  );

  // A client-side page offset can point past the end once the version
  // changes and the filtered set shrinks — snap back to the top rather than
  // showing an empty page.
  useEffect(() => {
    setOffset(0);
  }, [target.gameVersion]);

  const [aiDescription, setAiDescription] = useState('');
  const [submittedAiDescription, setSubmittedAiDescription] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiProgressMessage, setAiProgressMessage] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiElapsedSeconds, setAiElapsedSeconds] = useState(0);

  useEffect(() => {
    if (!aiLoading) return;
    const start = Date.now();
    setAiElapsedSeconds(0);
    const interval = setInterval(() => setAiElapsedSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(interval);
  }, [aiLoading]);

  // Blank query: browse Modrinth's catalog. One batch at Modrinth's actual
  // max (100 — verified empirically, requesting more just gets silently
  // capped at 100 by the API), cached and paginated client-side like every
  // other mode, so counts and pages are never artificially limited to 20.
  async function performBrowseSearch() {
    setSearchLoading(true);
    setSearchError(null);
    try {
      const page = await searchMods('', target.loader, 0, 100);
      setRawResults(page.hits);
      setResultsMode('browse');
      setOffset(0);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearchLoading(false);
    }
  }

  // Non-blank query: parse the comma/bang syntax into positives/negatives and
  // run it through the same searcher the AI pipeline uses. Fetches the whole
  // deduped aggregate once; pagination over it is client-side from here on.
  async function performKeywordSearch(q: string) {
    setSearchLoading(true);
    setSearchError(null);
    try {
      const { positives, negatives } = parseKeywordQuery(q);
      const hits = await searchAcrossPositives(positives, negatives, target.loader, defaultModSearcher);
      setRawResults(hits);
      setResultsMode('keyword');
      setOffset(0);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearchLoading(false);
    }
  }

  async function runSearch(e: FormEvent) {
    e.preventDefault();
    if (!targetReady) return;
    setSubmittedQuery(query);
    if (query.trim() === '') {
      await performBrowseSearch();
    } else {
      await performKeywordSearch(query);
    }
  }

  function goToPage(newOffset: number) {
    setOffset(newOffset);
  }

  async function clearSearch() {
    setQuery('');
    setSubmittedQuery('');
    await performBrowseSearch();
  }

  // Runs the initial browse search once the target is ready, then re-runs
  // whichever search is currently active — browse or keyword, matching
  // whatever's in the search box — every time the loader actually changes
  // afterward, since the loader is a server-side facet the cache can't just
  // be re-filtered for locally the way version can.
  const lastSearchedLoaderRef = useRef<string | null>(null);
  useEffect(() => {
    if (!targetReady) return;
    if (lastSearchedLoaderRef.current === null) {
      lastSearchedLoaderRef.current = target.loader;
      setSubmittedQuery('');
      performBrowseSearch();
      return;
    }
    if (lastSearchedLoaderRef.current === target.loader) return;
    lastSearchedLoaderRef.current = target.loader;
    if (query.trim() === '') {
      performBrowseSearch();
    } else {
      performKeywordSearch(query);
    }
  }, [targetReady, target.loader]);

  const queryEmpty = query.trim() === '';
  const onNonEmptySearch = submittedQuery !== null && submittedQuery !== '';
  const showClearButton = queryEmpty && onNonEmptySearch;

  async function runAiSearch(e: FormEvent) {
    e.preventDefault();
    const description = aiDescription.trim();
    if (!targetReady || !description) return;
    setAiLoading(true);
    setAiError(null);
    setAiSummary(null);
    setAiProgressMessage('Thinking…');
    setSubmittedAiDescription(description);
    try {
      const result = await runAiModSearch(description, target, (progress) => setAiProgressMessage(progress.message));
      setRawResults(result.hits);
      setResultsMode('ai');
      setOffset(0);
      // Mirror the AI's query into the plain search bar using the same
      // comma/bang syntax it understands, so re-running it (or tweaking it
      // by hand) reproduces this exact result via the same searcher.
      setQuery(formatKeywordQuery({ positives: result.positives, negatives: result.negatives }));
      const count = result.hits.length;
      let summary = `Found ${count} mod${count === 1 ? '' : 's'} across ${result.positives.length} theme${result.positives.length === 1 ? '' : 's'}: ${result.positives.join(', ')}.`;
      if (result.negatives.length > 0) {
        summary += ` Excluded: ${result.negatives.join(', ')}.`;
      }
      setAiSummary(summary);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiLoading(false);
      setAiProgressMessage(null);
    }
  }

  async function handleAdd(hit: ModrinthSearchHit) {
    setAddingId(hit.projectId);
    setRowStatus((prev) => {
      const next = { ...prev };
      delete next[hit.projectId];
      return next;
    });
    try {
      const versions = await getCompatibleVersions(hit.projectId, target.gameVersion, target.loader);
      if (versions.length === 0) {
        setRowStatus((prev) => ({
          ...prev,
          [hit.projectId]: { ok: false, message: `No version of ${hit.title} supports ${target.loader} ${target.gameVersion}` },
        }));
        return;
      }
      const result = addModToPack(
        { target, mods },
        { projectId: hit.projectId, title: hit.title, iconUrl: hit.iconUrl, version: versions[0] },
      );
      if (!result.ok) {
        setRowStatus((prev) => ({ ...prev, [hit.projectId]: { ok: false, message: result.error } }));
        return;
      }
      setMods(result.pack.mods);
      const dependencyNote = result.requiredDependencies.length > 0
        ? ` · ${result.requiredDependencies.length} required dependenc${result.requiredDependencies.length === 1 ? 'y' : 'ies'} will be resolved automatically during export`
        : '';
      setRowStatus((prev) => ({ ...prev, [hit.projectId]: { ok: true, message: `Added${dependencyNote}` } }));
    } catch (err) {
      setRowStatus((prev) => ({
        ...prev,
        [hit.projectId]: { ok: false, message: err instanceof Error ? err.message : String(err) },
      }));
    } finally {
      setAddingId(null);
    }
  }

  const addedIds = useMemo(() => new Set(mods.map((m) => m.projectId)), [mods]);

  return (
    <div className="mod-search-layout">
      <aside className="mod-search-sidebar">
        <section className="panel">
          <h2>Loader</h2>
          {targetsError && <p className="status error">Failed to load versions/loaders: {targetsError}</p>}
          <div className="target-form">
            <select
              value={target.loader}
              disabled={locked || loaders.length === 0}
              onChange={(e) => setTarget((prev) => ({ ...prev, loader: e.target.value }))}
            >
              {loaders.length === 0 && <option value="">Loading…</option>}
              {loaders.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </div>
          {locked && <p className="status">Locked while the pack has mods in it — clear the pack to change the target.</p>}
        </section>

        <section className="panel">
          <h2>Versions</h2>
          {versionCounts.length === 0 ? (
            <p className="status">No search results yet.</p>
          ) : (
            <>
              <fieldset className="type-filter">
                <legend>Include types</legend>
                {availableVersionTypes.map((type) => (
                  <label key={type} className="type-checkbox" style={{ '--type-color': colorForVersionType(type) } as CSSProperties}>
                    <input type="checkbox" checked={includeVersionTypes.has(type)} onChange={() => toggleVersionType(type)} />
                    <span className="dot" />
                    {type}
                  </label>
                ))}
              </fieldset>
              <ul className="version-counts">
                {visibleVersionCounts.map(({ version, count }) => (
                  <li key={version}>
                    <button
                      type="button"
                      className={`version-counts-row ${target.gameVersion === version ? 'selected' : ''}`}
                      style={{ '--type-color': colorForVersionType(versionTypes.get(version) ?? 'other') } as CSSProperties}
                      disabled={locked}
                      onClick={() => setTarget((prev) => ({ ...prev, gameVersion: version }))}
                    >
                      <span className="version-counts-version">{version}</span>
                      <span className="version-counts-count">{count}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      </aside>

      <div className="mod-search-main">
        <section className="panel search-panel">
          <form className="ai-search-form" onSubmit={runAiSearch}>
            <textarea
              placeholder="Describe your modpack and AI will search for matching mods, e.g. dark fantasy, lots of exploration, no minimaps…"
              value={aiDescription}
              onChange={(e) => setAiDescription(e.target.value)}
              rows={3}
            />
            <button type="submit" disabled={!targetReady || !aiDescription.trim() || aiLoading}>
              {aiLoading ? 'Searching…' : 'Search with AI'}
            </button>
          </form>
          {aiLoading && aiProgressMessage && (
            <p className="status">
              {aiProgressMessage} ({aiElapsedSeconds}s)
            </p>
          )}
          {!aiLoading && aiError && <p className="status error">{aiError}</p>}
          {!aiLoading && aiSummary && <p className="status success">{aiSummary}</p>}

          <form className="search-form" onSubmit={runSearch}>
            <input type="text" placeholder="Search mod by name…" value={query} onChange={(e) => setQuery(e.target.value)} />
            {showClearButton ? (
              <button type="button" onClick={clearSearch}>
                Clear search
              </button>
            ) : (
              <button type="submit" disabled={!targetReady || searchLoading || queryEmpty}>
                {searchLoading ? 'Searching…' : 'Search'}
              </button>
            )}
          </form>
          {searchError && <p className="status error">{searchError}</p>}
        </section>

        {rawResults && (
          <section className="panel">
            <div className="results-header">
              <h2>
                {resultsMode === 'ai'
                  ? `AI results for ${truncateForDisplay(submittedAiDescription ?? '', MAX_QUERY_DISPLAY_LENGTH)}`
                  : resultsMode === 'keyword'
                    ? `Results for ${truncateForDisplay(submittedQuery ?? '', MAX_QUERY_DISPLAY_LENGTH)}`
                    : 'Mods'}{' '}
                ({totalHits})
              </h2>
              {totalHits > PAGE_SIZE && (
                <div className="pagination">
                  <button type="button" onClick={() => goToPage(offset - PAGE_SIZE)} disabled={searchLoading || offset === 0}>
                    Prev
                  </button>
                  <span className="status">
                    {offset + 1}–{Math.min(offset + PAGE_SIZE, totalHits)} of {totalHits}
                  </span>
                  <button
                    type="button"
                    onClick={() => goToPage(offset + PAGE_SIZE)}
                    disabled={searchLoading || offset + PAGE_SIZE >= totalHits}
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
            {versionFilteredResults?.length === 0 && (
              <p className="status">No mods matched that search for {target.loader} {target.gameVersion}.</p>
            )}
            <ul className="mod-list">
              {visibleResults?.map((hit) => (
                <li key={hit.projectId} className="mod-row">
                  {hit.iconUrl ? <img src={hit.iconUrl} alt="" className="mod-row-icon" /> : <div className="mod-row-icon" />}
                  <div className="mod-row-body">
                    <div className="mod-row-title">
                      {hit.title}
                      {hit.author && <span className="mod-row-author"> by {hit.author}</span>}
                    </div>
                    <p className="mod-row-description">{hit.description}</p>
                    {rowStatus[hit.projectId] && (
                      <p className={`status ${rowStatus[hit.projectId].ok ? 'success' : 'error'}`}>{rowStatus[hit.projectId].message}</p>
                    )}
                  </div>
                  <button onClick={() => handleAdd(hit)} disabled={addedIds.has(hit.projectId) || addingId === hit.projectId}>
                    {addedIds.has(hit.projectId) ? 'Added' : addingId === hit.projectId ? 'Adding…' : 'Add'}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
