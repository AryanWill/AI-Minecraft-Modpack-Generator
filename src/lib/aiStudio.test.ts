import { describe, expect, it } from 'vitest';
import { buildTrailmarkQuestFiles, type AiPackBlueprint } from './aiStudio';

const blueprint: AiPackBlueprint = {
  title: 'Test Adventure',
  summary: 'A test quest book.',
  modSearchQueries: ['performance'],
  excludedMods: [],
  performanceNotes: ['Keep render distance sensible.'],
  multiplayerNotes: ['Install the same pack on both clients.'],
  chapters: [{
    id: 'first_steps',
    title: 'First Steps',
    subtitle: 'Begin your journey.',
    quests: [
      {
        id: 'gather_wood',
        title: 'Gather Wood',
        description: 'Collect logs.',
        tasks: [{ type: 'item', target: '#minecraft:logs', count: 8 }],
        rewardXp: 10,
        rewardItem: 'minecraft:torch',
        rewardCount: 4,
        dependsOn: [],
      },
      {
        id: 'make_tools',
        title: 'Make Tools',
        description: 'Craft a crafting table.',
        tasks: [{ type: 'craft', target: 'minecraft:crafting_table' }],
        rewardXp: 15,
        dependsOn: ['gather_wood'],
      },
    ],
  }],
};

describe('buildTrailmarkQuestFiles', () => {
  it('creates a book file and one chapter file in the Trailmark config folder', () => {
    const files = buildTrailmarkQuestFiles(blueprint);
    expect(files.map((file) => file.path)).toEqual([
      'overrides/config/trailmark/quests/book.json',
      'overrides/config/trailmark/quests/chapters/first_steps.json',
      'overrides/config/trailmark/quests/README.txt',
    ]);
    const book = JSON.parse(files[0].content);
    expect(book.start_chapter).toBe('pack:first_steps');
    const chapter = JSON.parse(files[1].content);
    expect(chapter.quests).toHaveLength(2);
    expect(chapter.quests[0].tasks[0]).toEqual({
      id: 'task_1',
      type: 'item',
      item: '#minecraft:logs',
      count: 8,
    });
    expect(chapter.quests[1].dependencies).toEqual(['gather_wood']);
  });

  it('exports narrative objectives as Trailmark checkmark tasks', () => {
    const narrativeBlueprint: AiPackBlueprint = {
      ...blueprint,
      chapters: [{
        ...blueprint.chapters[0],
        quests: [{
          ...blueprint.chapters[0].quests[0],
          tasks: [{ type: 'checkmark', title: 'Defeat the dungeon guardian' }],
        }],
      }],
    };
    const files = buildTrailmarkQuestFiles(narrativeBlueprint);
    const chapter = JSON.parse(files[1].content);
    expect(chapter.quests[0].tasks[0]).toEqual({
      id: 'task_1',
      type: 'checkmark',
      title: 'Defeat the dungeon guardian',
    });
  });
});
