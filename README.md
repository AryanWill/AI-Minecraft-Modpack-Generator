# AI Minecraft Modpack Studio

Turn a natural-language Minecraft idea into a modpack design, a compatible Modrinth mod selection, and a generated in-game quest book.

## Current workflow

1. Open **AI Studio** and describe the experience you want.
2. The local Ollama model turns the prompt into mod search themes, a progression plan, performance notes, and multiplayer notes.
3. The app searches Modrinth for real projects, checks Minecraft-version and loader compatibility, and asks the AI to select only from those verified results. If the selection pass fails, it falls back to the highest-download compatible result for that theme.
4. When a compatible Trailmark build exists for the selected target, the app generates a native Trailmark book with chapters, quest objectives, dependencies, and rewards.
5. Open **Modpack** to review the selected mods and export a Modrinth `.mrpack`. Required dependencies are resolved recursively, conflicts are checked, downloads are SHA-512 verified, and quest/config files are included as Modrinth overrides.

## Local AI setup

The AI features use Ollama on the computer running the browser:

```powershell
ollama pull qwen2.5:7b
ollama serve
```

Keep Ollama running while using AI Studio. If the app cannot connect to `http://localhost:11434`, check that Ollama is running and that the browser permits the local connection from your Codespace origin.

## Quest-book support

Generated quest files use Trailmark's documented JSON format and are exported under:

```
overrides/config/trailmark/quests/
  book.json
  chapters/
```

Trailmark must have a published build for the selected Minecraft version and loader. If it does not, AI Studio shows supported targets; switch to one of those and regenerate so every selected mod is checked again for the new target. Trailmark must be installed on both the server and each client for multiplayer quest sync.

## Important limitations

- Modrinth is the supported mod catalogue for automated discovery and download. The app does not scrape third-party sites or bypass their download restrictions.
- AI-generated quest objectives use Trailmark's supported task types. Registry IDs supplied by the model should still be reviewed in-game before publishing a server pack.
- AI Studio currently generates the quest book and mod selection; it does not yet create bespoke world-generation code, custom 3D structures, NPC dialogue systems, or a hosted multiplayer server.
- Review the generated mod list and quest progression before exporting. An export is not a guarantee that every third-party mod will be bug-free together.

## Development

```bash
npm ci
npm run dev
npm test
npm run lint
npm run build
```

Work is being developed on `feature/real-pack-export`; `main` remains untouched until the branch is reviewed.
