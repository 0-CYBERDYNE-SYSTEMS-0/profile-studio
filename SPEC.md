# The Studio — Profile Designer (PRD / Build Spec)

**Plugin id:** `profile-studio`
**Path:** `~/.hermes/desktop-plugins/profile-studio/plugin.js`
**App:** Hermes desktop (macOS). Hot-reloads, no rebuild, no repo change.

---

## 1. Vision

**A profile is a person, not a YAML file.**

Today, editing a profile means opening `config.yaml` and `SOUL.md` by hand. The
Studio turns that into a **casting board** — a roster of persona cards where each
agent is a personality with a role, a brain (model), and a soul. Clicking a card
opens an **identity sheet**. The hardest step — writing the SOUL — becomes a
plain-English chat with a live persona preview instead of a text wall.

Two audiences, one product:
- **Non-technical users** get a Guided path everywhere. They never see YAML.
- **Power users** get an Advanced toggle one click away from raw reality.

The principle: **Guided ⇄ Advanced reveals, never hides.** Beginners aren't
condescended to; experts aren't blocked.

---

## 2. The honest capability boundary (verified against source)

A plugin has **no filesystem/terminal access**. Everything the Studio edits goes
through the gateway REST surface. This is the truth that scopes the build.

### Reachable today (Phase 1) — via `window.hermesDesktop.api`

| Feature | Call |
|---|---|
| List profiles | `GET /api/profiles` → `{profiles: ProfileInfo[]}` |
| Create / clone | `POST /api/profiles` `{name, clone_from?, clone_all?, no_skills?}` |
| Rename | `PATCH /api/profiles/{name}` `{new_name}` |
| Delete | `DELETE /api/profiles/{name}` (default protected) |
| Read SOUL | `GET /api/profiles/{name}/soul` |
| Write SOUL | `PUT /api/profiles/{name}/soul` `{content}` |
| Setup command | `GET /api/profiles/{name}/setup-command` |
| Export | `POST /api/profiles/{name}/export` |
| Import | `POST /api/profiles/import` |
| Set main model | `POST /api/model/set` `{scope:'main', provider, model}` + `?profile={name}` |
| Set custom endpoint | ... + `base_url?`, `api_key?` |
| Set auxiliary model | `POST /api/model/set` `{scope:'auxiliary', task, provider, model}` |
| Live-test model | provider health check (`/v1/models` on the candidate base_url) |

`ProfileInfo = { name, is_default, model, provider, skill_count, path, has_env }`
(`apps/desktop/src/types/hermes.ts`). The electron bridge appends `?profile=`
from the request's `profile` field to route to the right backend.

### NOT reachable (must be honest, or Phase 2)

`config.set` is a whitelisted, session-scoped JSON-RPC (model / fast / busy /
verbose / reasoning — see `tui_gateway/server.py:12924`). It writes a *session*,
not arbitrary `config.yaml` keys. So these live in the profile's `config.yaml`
and are **withheld**:

`agent.max_turns`, `terminal.cwd/timeout/backend`, `memory.*`, `tts/stt`,
`compression`, `fallback_providers`, per-profile `skills.enabled`/toolset wiring.

**Phase 1 answer:** the Advanced section emits **copy-paste CLI commands**
(`hermes --profile <name> config set agent.max_turns 90`) with a Copy button —
the honest, one-click power-user escape hatch. (User approved this.)

**Phase 2 (later):** a small backend endpoint that reads/writes the profile
`config.yaml` + an app rebuild. Then Advanced becomes a live editor. Not now.

---

## 3. Architecture

Single file, plain ESM, `jsx()/jsxs()` only.

```
plugin.js
  profileStudioState — $atoms (namespace prefix `pstudio`)
  $studioProfileList      — ProfileInfo[]
  $studioActiveProfile    — selected name | null (sheet open)
  $studioMode             — { guided/advanced per section }
  $studioSoulDraft        — the in-flight SOUL (guided/raw or generated)

  register(ctx):
    ctx.register({ area: PANES_AREA, id: 'pane',
      data: { placement: 'right', width: '420px' }, render: Pane })
    ctx.register({ area: PALETTE_AREA, id: 'open',
      data: { id, label: 'Open Profile Studio', run } })
    ctx.register({ area: ROUTES_AREA, id: 'page',
      data: { path: '/studio' }, render: Page })
    ctx.register({ area: SIDEBAR_NAV_AREA, id: 'nav',
      data: { label: 'Studio', icon }, render })   // sidebar row
    ctx.storage: restore prior mode/selection
```

**State flow:** REST calls are async. `$atoms` hold snapshots; handlers read
state imperatively (`$atom.get()`), never from render closures. After any write
(soul/model/create/rename/delete/export), refetch `/api/profiles` and update the
atoms so the roster never goes stale.

**Persist user prefs** (view density, section open/closed, guided/advanced per
section) in `ctx.storage` keyed `hermes.plugin.profile-studio.*`.

---

## 4. Components

### 4.1 Roster (the pane's default view)

Grid of persona cards, `repeat(auto-fill, minmax(272px, 1fr))`, gap 14px.

Each card:
- **Accent bar** (3px) top — `profileColor(name)`; fallback `hsl(208 72% 56%)`
  for `default`/null (per the profile-color contract — `default` returns null).
- **Avatar** — 38×38 rounded square, filled with the profile hue, 2-letter initial.
- **Name** — profile name, weight 640.
- **Role tag** — first meaningful line of the SOUL (parsed heuristic), ellipsized.
- **Status dot** — live / idle (from... optional; could be gateway session state).
- **Chips** — `◆ <model>` (brain) + `<n> skills` + provider tag.
- **Hover actions** — duplicate (⧉), delete (🗑); fade in on hover.
- **"+ New Profile"** — dashed ghost card.

Search field (top) + density toggle (grid/list). List = denser table for power users.

### 4.2 Identity Sheet (opens on card click)

A right-side sheet (560px) with slide-in animation, overlay behind, ✕ to close,
click-outside to close. Natural reading order:

1. **Identity** — name (rename → `PATCH`), accent color, status.
2. **Personality (SOUL)** — *the centerpiece* — see §5.
3. **Brain (Model)** — Simple ⇄ Advanced — see §6.
4. **Skills & Capabilities** — count + link out (read-only in Phase 1).
5. **Advanced config** — copy-paste CLI commands (the honest escape hatch).
6. **Danger Zone** — Duplicate / Export / Delete (all confirm-gated; Delete uses
   a `Dialog`, not a plain button in a dropdown — see pitfalls).

Each section header has the **Guided ⇄ Advanced** `SegmentedControl`.

---

## 5. The centerpiece — Persona-to-SOUL generator

**The "how did they DO that" moment.** Type plain English about a persona →
get a full structured SOUL → live preview on their identity card → one click to
commit. Two tiers:

### Tier A — Instant "Starter SOUL" (deterministic, offline, 0 latency)
Parse a short natural-language description for *signals* (role keywords,
voice words: blunt/witty/warm/dry; rule words: no-emoji/evidence/concise;
boundary words: ask-first/private). Assemble a clean template SOUL from the
matched slots. Always returns something usable instantly. Good for a v1 tap.

### Tier B — "Generate with AI" (the real centerpiece)
The Studio mints a throwaway agent turn to write the SOUL in the agent's own
voice, then streams it into the preview:

1. `session.create({ profile, cols: 96, source: 'desktop' })` — a scratch session
   (leaves the user's main chat untouched).
2. `prompt.submit({ session_id, text: PERSONA_PROMPT + the user's description })`
   where `PERSONA_PROMPT` is a fixed instruction: *"Write a complete `SOUL.md`
   for this Hermes agent persona: [description]. Return ONLY the markdown. Use
   sections: # Persona, # Voice, # Rules, # Boundaries. Match the tone."*
3. Listen `host.onEvent('message.delta', ...)` → **accumulate** `payload.text`
   (it's append-only, not cumulative) into `$studioSoulDraft`.
4. On `message.complete` → the accumulated delta is the full SOUL. Finalize the
   draft, render the live persona preview, enable **Commit**.
5. **Commit** → `PUT /api/profiles/{name}/soul {content}` → refetch → toast.

Guard the echo/stream as in the gateway-rpc-events reference: match by
`session_id` STRICTLY (never by profile), accumulate deltas, treat
`message.complete` as the real end (not `assistant.completed`).

Fallback: if the model/provider for that profile is dead, the session errors —
catch it, toast the error, and offer the deterministic Tier A output instead.

### Live preview
Renders the draft as the persona's identity card *before* commit, so the user
sees exactly what they're getting — avatar, name, role, tone summary, and a
markdown-lite view of the SOUL sections. Toggle to edit raw.

---

## 6. Brain (Model) — Simple ⇄ Advanced

**Simple (default):** a curated grid of *verified-working* models grouped by
vibe: **Fast**, **Smart**, **Creative**, **Local/Free**. Each is a card
`{model, provider, label}`. Selecting one calls `POST /api/model/set`
`{scope:'main', provider, model}` + `?profile={name}`. These come from a frozen
manifest of live-tested entries — NOT the full provider catalog (a dead model =
a vanished agent). Persist the pick.

**Advanced:** raw fields — Provider, Model, Base URL (custom/local), API key,
plus per-task auxiliary toggles (vision, compression) that call
`scope:'auxiliary', task`. A **"Live-test this model"** button pings the
candidate base URL's `/v1/models` and reports 200-online vs 401-needs-key vs dead.

On any model change, tell the user it applies to **new sessions** (config applies
at session start). Optionally offer to mint a fresh session.

---

## 7. Styling (theme-native, not invented)

- Use the SDK UI kit: `Button`, `Input`, `Textarea`, `Select`, `Switch`,
  `SegmentedControl`, `Dialog`, `Badge`, `SearchField`, `ScrollArea`, `Separator`,
  `CopyButton`, `StatusDot`, `EmptyState`, `cn`.
- Colors via theme vars: `var(--ui-text-*)`, `var(--ui-background)`,
  `var(--accent)`, `var(--border)`, `var(--muted-foreground)` — never hardcoded
  hex (except the sanctioned accent fallback for `default`).
- **Profile hue** from `profileColor(name)` so cards match the rest of the app.
- **Frozen-build CSS pitfall:** arbitrary Tailwind classes (`text-[10px]`,
  `bg-primary/5`, `shadow-[...]`) generate **zero rules** in the packaged build.
  Use only standard size utilities (`text-xs`, `text-sm`); size-critical elements
  via inline `style`. Audit classes against `app.asar.unpacked/dist/assets/index-*.css`
  before shipping.

---

## 8. Pitfalls baked in (learned, not theoretical)

- **Namespace EVERY top-level identifier** with `pstudio` (functions, consts,
  atoms, components) — bare names collide with bundle chunks
  (`Identifier 'X' has already been declared`). `$studioActive` not `$active`.
- **jsx array children need explicit `key`** (3rd arg) — a missing key throws at
  render. `jsx(Card, {name}, name)`.
- **Never put a plain `<Button>` inside a `DropdownMenuContent`** — Radix closes
  on pointer-down outside a menu item, so the onClick never fires. Use
  `DropdownMenuItem`/`onSelect`. Delete = a `Dialog`, not a dropdown.
- **Module-level helpers must not close over React state setters** — `ReferenceError`
  at click time. Pass callbacks/state as props.
- **`profileColor('default')` returns null** — give default a stable fallback
  accent so it's never invisible.
- **Pane collapse on a lone pane needs `collapseTab` (app-side, Phase 2).** For
  Phase 1, ship a normal pane; the palette command (`⌘K → Open Profile Studio`)
  is the reliable reopen path. Don't chase the native chevron.
- **Paste conflicts with the composer** — if we add a paste-import-SOUL feature,
  use window-level capture-phase + target scoping; never steal composer pastes.

---

## 9. Phase boundary

- **Phase 1 (this build):** pure plugin, hot-reloads, ships now. Full roster +
  identity sheet + SOUL generator (Tier A always, Tier B where it works) + model
  picker + CLI-command advanced + export/import/duplicate/delete. Advanced
  config = copy-paste commands.
- **Phase 2 (later, needs rebuild):** backend endpoint to read/write profile
  `config.yaml` → Advanced becomes a live editor. `collapseTab` pane collapse.
  Start after real use.

---

## 10. Verification plan

1. **Load (log-first, deterministic):** grep `~/.hermes/logs/desktop.log` for
   `[renderer console] [plugins] runtime load failed (profile-studio)` — absence
   = clean load. Force one final reload for a mid-edit transient.
2. **Logic (Node slice harness):** extract pure functions (SOUL template builder,
   persona-signal parser, model manifest resolver) between marker comments and
   test with `new Function(...)`. Assert output contracts on synthetic fixtures.
3. **E2E:** `computer_use capture` on app `Hermes` for the visual; combine with
   the log proof (a caption alone is not proof when aux vision is down).
   Create a throwaway profile via the UI, write a SOUL, delete it. Confirm the
   roster refetches.
4. **Pixel-regression** (if aux vision 404s): headless Chrome screenshot +
   dark-vs-white dominance + card-region crop, per `render-verification`.

---

## 11. Open questions for the final brainstorm pass

1. **SOUL generator scope at v1:** Tier A (instant template) + Tier B (AI) both,
   or Tier A first with a clear "Generate with AI" stub? And where does the AI
   write run — on the profile you're editing (risky if it's live) or a guaranteed
   throwaway (my lean)?
2. **Status dot source:** do cards show real live/idle from gateway session
   state, or just a static tag? (Real = more wiring; Phase 1 lean is a static
   "local" tag.)
3. **The roster grid vs list density:** default to grid, with list as the density
   toggle — confirm that's the right default.
4. **Persistence of Guided vs Advanced:** per-section? Global? Per profile?
5. **Should creating a profile from the Studio be a full wizard (name → clone →
   persona → brain) or a lightweight name-only create that then opens the sheet?**
