import { searchMods, getCompatibleVersions, type ModrinthSearchHit } from './modrinthApi';
import type { PackMod, PackTarget } from './modpack';

export interface QuestTask {
  type: 'item' | 'craft' | 'mine' | 'place' | 'kill' | 'biome' | 'structure' | 'dimension' | 'checkmark';
  target?: string;
  count?: number;
  title?: string;
}

export interface PlannedQuest {
  id: string;
  title: string;
  description: string;
  hint?: string;
  tasks: QuestTask[];
  rewardXp: number;
  rewardItem?: string;
  rewardCount?: number;
  dependsOn?: string[];
}

export interface PlannedChapter {
  id: string;
  title: string;
  subtitle: string;
  quests: PlannedQuest[];
}

export interface AiPackBlueprint {
  title: string;
  summary: string;
  modSearchQueries: string[];
  excludedMods: string[];
  chapters: PlannedChapter[];
  performanceNotes: string[];
  multiplayerNotes: string[];
}

export interface StudioResult {
  blueprint: AiPackBlueprint;
  mods: PackMod[];
  skipped: string[];
}

const QUEST_MOD_PROJECT_ID = 'vuUW6QpR';

function safeId(value: string, fallback: string): string {
  const cleaned = value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
  return cleaned || fallback;
}

function asText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

function asStringArray(value: unknown, max = 12): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, max).map((item) => item.trim()) : [];
}

function normalizeBlueprint(value: unknown): AiPackBlueprint {
  if (!value || typeof value !== 'object') throw new Error('The AI returned an empty pack design.');
  const raw = value as Record<string, unknown>;
  const rawChapters = Array.isArray(raw.chapters) ? raw.chapters.slice(0, 8) : [];
  const chapters: PlannedChapter[] = rawChapters.map((entry, chapterIndex) => {
    const chapter = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const chapterId = safeId(asText(chapter.id, asText(chapter.title)), `chapter_${chapterIndex + 1}`);
    const rawQuests = Array.isArray(chapter.quests) ? chapter.quests.slice(0, 12) : [];
    const quests: PlannedQuest[] = rawQuests.map((questEntry, questIndex) => {
      const quest = (questEntry && typeof questEntry === 'object' ? questEntry : {}) as Record<string, unknown>;
      const id = safeId(asText(quest.id, asText(quest.title)), `quest_${questIndex + 1}`);
      const rawTasks = Array.isArray(quest.tasks) ? quest.tasks.slice(0, 4) : [];
      const allowed = new Set(['item', 'craft', 'mine', 'place', 'kill', 'biome', 'structure', 'dimension', 'checkmark']);
      const tasks: QuestTask[] = rawTasks.map((taskEntry) => {
        const task = (taskEntry && typeof taskEntry === 'object' ? taskEntry : {}) as Record<string, unknown>;
        const type = asText(task.type, 'checkmark') as QuestTask['type'];
        return {
          type: allowed.has(type) ? type : 'checkmark',
          ...(asText(task.target) ? { target: asText(task.target) } : {}),
          ...(Number.isFinite(Number(task.count)) ? { count: Math.max(1, Math.min(999, Math.floor(Number(task.count)))) } : {}),
          ...(asText(task.title) ? { title: asText(task.title).slice(0, 100) } : {}),
        };
      });
      if (tasks.length === 0) tasks.push({ type: 'checkmark', title: 'Complete this objective' });
      return {
        id,
        title: asText(quest.title, `Quest ${questIndex + 1}`).slice(0, 80),
        description: asText(quest.description, 'Complete this objective to continue your journey.').slice(0, 900),
        ...(asText(quest.hint) ? { hint: asText(quest.hint).slice(0, 300) } : {}),
        tasks,
        rewardXp: Math.max(0, Math.min(1000, Math.floor(Number(quest.rewardXp) || 0))),
        ...(asText(quest.rewardItem) ? { rewardItem: asText(quest.rewardItem) } : {}),
        rewardCount: Math.max(1, Math.min(64, Math.floor(Number(quest.rewardCount) || 1))),
        dependsOn: asStringArray(quest.dependsOn, 8).map((dep) => safeId(dep, dep)),
      };
    });
    return {
      id: chapterId,
      title: asText(chapter.title, `Chapter ${chapterIndex + 1}`).slice(0, 80),
      subtitle: asText(chapter.subtitle).slice(0, 180),
      quests,
    };
  }).filter((chapter) => chapter.quests.length > 0);

  if (chapters.length === 0) throw new Error('The AI did not create any quest chapters. Try a more detailed prompt.');
  const queries = asStringArray(raw.modSearchQueries, 12);
  if (queries.length === 0) throw new Error('The AI did not suggest any mod searches.');
  return {
    title: asText(raw.title, 'AI Adventure').slice(0, 80),
    summary: asText(raw.summary, 'An AI-designed Minecraft adventure.').slice(0, 500),
    modSearchQueries: queries,
    excludedMods: asStringArray(raw.excludedMods),
    chapters,
    performanceNotes: asStringArray(raw.performanceNotes, 8),
    multiplayerNotes: asStringArray(raw.multiplayerNotes, 8),
  };
}

async function generateJson(prompt: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch('http://localhost:11434/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'qwen2.5:7b',
        stream: false,
        format: 'json',
        prompt,
        options: { temperature: 0.25 },
      }),
    });
  } catch {
    throw new Error('Could not reach local Ollama at http://localhost:11434. Start Ollama on your PC and run: ollama pull qwen2.5:7b');
  }
  if (!response.ok) throw new Error(`Ollama returned ${response.status} ${response.statusText}`);
  const data = await response.json() as { response?: string };
  if (!data.response) throw new Error('Ollama returned an empty design.');
  try {
    return JSON.parse(data.response);
  } catch {
    throw new Error('The AI response was not valid JSON. Please generate the design again.');
  }
}

export async function createPackBlueprint(description: string, target: PackTarget): Promise<AiPackBlueprint> {
  const prompt = [
    'You are the lead designer of a professional Minecraft Java modpack.',
    'Design a complete, balanced modpack and a genuinely playable quest progression for the selected target.',
    `Selected Minecraft target: ${target.gameVersion} with ${target.loader}.`,
    'Return ONLY valid JSON with this exact shape:',
    '{"title":"string","summary":"string","modSearchQueries":["short Modrinth search"],"excludedMods":["explicit exclusions only"],"performanceNotes":["string"],"multiplayerNotes":["string"],"chapters":[{"id":"lower_snake_case","title":"string","subtitle":"string","quests":[{"id":"lower_snake_case","title":"string","description":"string","hint":"string","tasks":[{"type":"item|craft|mine|place|kill|biome|structure|dimension|checkmark","target":"valid Minecraft registry id or tag","count":1,"title":"string"}],"rewardXp":25,"rewardItem":"minecraft:torch","rewardCount":4,"dependsOn":["quest_id"]}]}]}',
    'Rules:',
    '- Create 4 to 7 chapters and 4 to 8 quests per chapter. Use short, engaging quest titles and clear player-facing instructions.',
    '- Build a coherent progression: tutorial, exploration, resource gathering, first dungeon, mid-game, boss milestones, endgame. Adapt to the request.',
    '- Quest IDs must be unique across the entire pack, lowercase snake_case. dependsOn must refer to quest IDs in the same chapter only; use an empty array for the first quest.',
    '- Use only Trailmark-supported task types: item, craft, mine, place, kill, biome, structure, dimension, checkmark.',
    '- For registry targets, use known vanilla IDs/tags unless you are certain of a mod registry ID. Prefer checkmark tasks for narrative goals that cannot be verified automatically.',
    '- Rewards must be balanced and modest. Use vanilla item IDs for rewardItem. No command rewards, no arbitrary commands, no admin actions.',
    '- modSearchQueries should contain 6 to 12 distinct concrete Modrinth searches covering the requested gameplay systems. Do not invent mod names; search by feature.',
    '- Include performance-friendly choices when the prompt asks for shaders or high FPS. Exclude incompatible or explicitly unwanted features.',
    '- Never promise a mod feature unless represented by a modSearchQuery.',
    '- Keep the design appropriate for the selected Minecraft target; do not assume a mod supports a version without checking.',
    'User request:',
    description,
  ].join('\n\n');
  return normalizeBlueprint(await generateJson(prompt));
}

export function buildTrailmarkQuestFiles(blueprint: AiPackBlueprint): { path: string; content: string }[] {
  const groups = [{ id: 'main_story', title: 'Main Story', icon: 'minecraft:written_book' }];
  const book = {
    title: blueprint.title,
    icon: 'minecraft:written_book',
    claim_mode: 'team',
    auto_claim: false,
    show_lock_icons: true,
    start_chapter: `pack:${blueprint.chapters[0].id}`,
    groups,
  };
  const chapterFiles = blueprint.chapters.map((chapter, chapterIndex) => {
    const seen = new Set<string>();
    const quests = chapter.quests.map((quest, questIndex) => {
      const baseId = safeId(quest.id, `quest_${questIndex + 1}`);
      const id = seen.has(baseId) ? `${baseId}_${questIndex + 1}` : baseId;
      seen.add(id);
      const tasks = quest.tasks.map((task, taskIndex) => {
        const count = task.count ?? 1;
        const defaults: Record<QuestTask['type'], string> = {
          item: '#minecraft:logs',
          craft: 'minecraft:crafting_table',
          mine: 'minecraft:stone',
          place: 'minecraft:torch',
          kill: 'minecraft:zombie',
          biome: 'minecraft:plains',
          structure: 'minecraft:village_plains',
          dimension: 'minecraft:overworld',
          checkmark: '',
        };
        const candidateTarget = task.target || defaults[task.type];
        const target = /^#?[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(candidateTarget) ? candidateTarget : defaults[task.type];
        switch (task.type) {
          case 'item': return { id: `task_${taskIndex + 1}`, type: 'item', item: target, count };
          case 'craft': return { id: `task_${taskIndex + 1}`, type: 'craft', item: target };
          case 'mine': return { id: `task_${taskIndex + 1}`, type: 'mine', block: target, count };
          case 'place': return { id: `task_${taskIndex + 1}`, type: 'place', block: target, count };
          case 'kill': return { id: `task_${taskIndex + 1}`, type: 'kill', entity: target, count };
          case 'biome': return { id: `task_${taskIndex + 1}`, type: 'biome', biome: target };
          case 'structure': return { id: `task_${taskIndex + 1}`, type: 'structure', structure: target };
          case 'dimension': return { id: `task_${taskIndex + 1}`, type: 'dimension', dimension: target };
          default: return { id: `task_${taskIndex + 1}`, type: 'checkmark', title: task.title || 'Complete this objective' };
        }
      });
      const rewards: Record<string, unknown>[] = [];
      if (quest.rewardXp > 0) rewards.push({ type: 'xp', points: quest.rewardXp });
      if (quest.rewardItem) rewards.push({ type: 'item', item: quest.rewardItem, count: quest.rewardCount ?? 1 });
      const dependencies = (quest.dependsOn ?? []).filter((dep) => dep !== id && seen.has(dep));
      return {
        id,
        title: quest.title,
        description: quest.description,
        ...(quest.hint ? { hint: quest.hint } : {}),
        icon: quest.rewardItem || 'minecraft:book',
        x: (questIndex % 4) * 3,
        y: Math.floor(questIndex / 4) * 3,
        ...(dependencies.length ? { dependencies } : {}),
        tasks,
        rewards,
        ...(questIndex === chapter.quests.length - 1 ? { tags: ['milestone'], size: 1.3 } : {}),
      };
    });
    return {
      path: `overrides/config/trailmark/quests/chapters/${chapter.id}.json`,
      content: JSON.stringify({
        title: chapter.title,
        subtitle: chapter.subtitle,
        group: 'main_story',
        order: chapterIndex,
        icon: chapterIndex === 0 ? 'minecraft:oak_sapling' : 'minecraft:compass',
        default_shape: 'rounded',
        quests,
      }, null, 2),
    };
  });
  return [
    { path: 'overrides/config/trailmark/quests/book.json', content: JSON.stringify(book, null, 2) },
    ...chapterFiles,
    { path: 'overrides/config/trailmark/quests/README.txt', content: `${blueprint.title}\n\n${blueprint.summary}\n\nGenerated by AI Minecraft Modpack Studio. Install Trailmark on both the server and clients. Quest files are in this folder and can be edited in game by an operator.\n\nPerformance notes:\n- ${blueprint.performanceNotes.join('\n- ')}\n\nMultiplayer notes:\n- ${blueprint.multiplayerNotes.join('\n- ')}\n` },
  ];
}

export async function searchAndSelectMods(blueprint: AiPackBlueprint, target: PackTarget, onProgress: (message: string) => void): Promise<StudioResult> {
  const groups: { query: string; candidates: { hit: ModrinthSearchHit; version: Awaited<ReturnType<typeof getCompatibleVersions>>[number] }[] }[] = [];
  const skipped: string[] = [];
  for (const query of blueprint.modSearchQueries) {
    onProgress(`Searching Modrinth for: ${query}`);
    const page = await searchMods(query, target.loader, 0, 20);
    const candidates = page.hits
      .filter((hit) => hit.versions.includes(target.gameVersion))
      .filter((hit) => !blueprint.excludedMods.some((excluded) => `${hit.title} ${hit.description}`.toLowerCase().includes(excluded.toLowerCase())))
      .sort((a, b) => b.downloads - a.downloads);
    const compatible: { hit: ModrinthSearchHit; version: Awaited<ReturnType<typeof getCompatibleVersions>>[number] }[] = [];
    for (const hit of candidates.slice(0, 6)) {
      const versions = await getCompatibleVersions(hit.projectId, target.gameVersion, target.loader);
      if (versions.length) compatible.push({ hit, version: versions[0] });
    }
    if (compatible.length === 0) skipped.push(query);
    else groups.push({ query, candidates: compatible });
  }

  // Let the model choose only from real, version-verified Modrinth results.
  // It cannot invent a project ID: every selection is checked against this list.
  const allCandidates = groups.flatMap((group) => group.candidates.map(({ hit }) => ({
    query: group.query,
    projectId: hit.projectId,
    title: hit.title,
    description: hit.description.slice(0, 220),
    downloads: hit.downloads,
    categories: hit.categories.slice(0, 8),
  })));
  let aiSelections: { query: string; projectId: string }[] = [];
  if (allCandidates.length > 0) {
    onProgress('Having the AI choose among verified compatible Modrinth projects…');
    try {
      const selection = await generateJson([
        'You are selecting mods for a Minecraft modpack.',
        `Target: Minecraft ${target.gameVersion}, ${target.loader}.`,
        'For each search theme, choose the single best matching mod from the supplied candidate list. Prefer feature match and quality over raw download count. Do not choose duplicates. Never invent project IDs.',
        'Return JSON only: {"selections":[{"query":"exact search theme","projectId":"one supplied project ID","reason":"short reason"}]}.',
        'Candidate list:',
        JSON.stringify(allCandidates),
      ].join('\n\n')) as { selections?: { query?: string; projectId?: string }[] };
      aiSelections = Array.isArray(selection?.selections)
        ? selection.selections.filter((item): item is { query: string; projectId: string } =>
            typeof item.query === 'string' && typeof item.projectId === 'string' &&
            allCandidates.some((candidate) => candidate.query === item.query && candidate.projectId === item.projectId),
          )
        : [];
    } catch {
      // Keep generation resilient: use deterministic popularity ranking if
      // the second AI pass fails, while still reporting only verified mods.
      aiSelections = [];
    }
  }

  const selected = new Map<string, PackMod>();
  for (const group of groups) {
    const requested = aiSelections.find((selection) => selection.query === group.query);
    const chosen = (requested
      ? group.candidates.find((candidate) => candidate.hit.projectId === requested.projectId)
      : undefined) ?? group.candidates[0];
    if (!chosen || selected.has(chosen.hit.projectId)) continue;
    selected.set(chosen.hit.projectId, {
      projectId: chosen.hit.projectId,
      title: chosen.hit.title,
      iconUrl: chosen.hit.iconUrl,
      version: chosen.version,
    });
  }

  onProgress('Checking for a compatible quest-book mod…');
  const questVersions = await getCompatibleVersions(QUEST_MOD_PROJECT_ID, target.gameVersion, target.loader);
  if (questVersions.length) {
    const questHit = await searchMods('Trailmark quest book', target.loader, 0, 10);
    const hit = questHit.hits.find((candidate) => candidate.projectId === QUEST_MOD_PROJECT_ID);
    selected.set(QUEST_MOD_PROJECT_ID, {
      projectId: QUEST_MOD_PROJECT_ID,
      title: 'Trailmark',
      iconUrl: hit?.iconUrl ?? null,
      version: questVersions[0],
    });
  } else {
    skipped.push(`Trailmark quest book (not published for ${target.gameVersion} / ${target.loader})`);
  }
  return { blueprint, mods: Array.from(selected.values()), skipped };
}
