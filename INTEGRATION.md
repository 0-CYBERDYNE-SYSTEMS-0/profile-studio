# Profile Studio ⇄ Bot Teams — Integration Spec

**Status:** IMPLEMENTED (P1–P4, Aug 2026) — see git history in both plugin repos; verification: 67 + 32 + 9 harness checks, pointer-member activate scenarios in `scripts/dry-run-activate.mjs`
**Upstream:** hermes-agent `ac6c8028e` · companion repo: `0-CYBERDYNE-SYSTEMS-0/hermes-teams` (bot-teams plugin)

---

## 0. The one-sentence version

A profile is a **person**, a team is a **cast**. The Studio is the casting office
where you design people; Teams is the rehearsal room where you assign those people
to a crew and press "⚡ Activate Bots". The integration makes Studio personas
appear inside Teams as **pre-cast members** — you design a person once and never
re-type them.

---

## 1. What each side owns (verified against source)

### Profile Studio (`profile-studio`, plugin.js @ 870 lines)

Persona-first profile CRUD over the gateway REST surface:

| Surface | Call |
|---|---|
| Roster data | `GET /api/profiles` (60s timeout) |
| Create / duplicate | `POST /api/profiles` `{name, clone_from?, no_skills?, keep_skills?}` |
| SOUL read / write | `GET / PUT /api/profiles/{name}/soul` |
| Model pick | `POST /api/model/set` `{scope:'main', provider, model, profile}` |
| AI SOUL generator | `session.create` + `prompt.submit` + `message.delta` stream |
| Danger zone | duplicate / delete flows, confirm-gated |

### Bot Teams (`bot-teams`, plugin.js @ 1612 lines)

Kit-based team definitions (kits live in plugin storage `bot-teams.kits.v1`) with an
idempotent **Activate** flow that lands them as real profiles:

| Surface | Call |
|---|---|
| Kit store | `ctx.storage` (`bot-teams.kits.v1`, `bot-teams.activations.v1`) |
| Activate | `POST /api/profiles` (keep_skills / no_skills replace semantics) → `PUT /soul` → `PUT /api/skills/toggle` (existing profiles) → `POST /api/cron/jobs?profile=` |
| Deactivate | deletes its tracked cron jobs (profiles intentionally kept) |
| Kickoff | pure `buildKickoffPrompt(kit)` → clipboard → lead bot chat |
| Creation | templates + "Let Hermes build it" (`window.hermes.send`) + demoted JSON import |

### The hard constraint

Plugin storage is namespaced per plugin (`hermes.plugin.<pluginId>.<key>` —
verified at `apps/desktop/src/contrib/plugin.ts:109`). **Neither plugin can read
the other's storage.** There is no cross-plugin event bus.

But both plugins already speak to the same source of truth: the **backend profile
registry**, via `window.hermesDesktop.api`. `GET /api/profiles` + `GET
/api/profiles/{name}/soul` is enough to reconstruct a kit-ready member from any
profile. The registry is the meeting point — no new infrastructure needed.

### Shared doors (the contract between the two plugins)

| Door | Role in the integration |
|---|---|
| `GET /api/profiles` | studio roster = teams member source |
| `GET/PUT /api/profiles/{n}/soul` | studio writes the SOUL; teams activates it |
| `POST /api/profiles` `keep_skills`/`no_skills` | teams activate (create-time replace semantics) |
| `PUT /api/skills/toggle` `{name, enabled, profile}` | teams activate on existing profiles |
| `POST /api/cron/jobs?profile=` | teams routines |
| `GET /api/skills?profile=` (verified `web_routers/skills.py:431`) | per-profile enabled-skill names — the **new door** that makes studio→teams handoff lossless |
| `host.navigate(path)` (verified `sdk/index.ts:632` — sets `location.hash`) | deep links from studio → teams |
| `window.hermes.send()` | "Let Hermes build it" channel |
| `profileColor(name)` | same profile = same color in both panes (free visual join) |

---

## 2. The identity contract — one person, one name

**The join key is the profile name.** A person = a profile = a kit member. No aliases.

- Studio creates/edits a person → Teams sees the same `name` as a member candidate.
- Name rules are already aligned: both plugins enforce `^[a-z0-9][a-z0-9_-]{0,63}$`,
  and Teams normalizes with `btNormalize` (lowercase-trim).
- Colors are already aligned: both call `profileColor(name)`, so `@scout` is the
  same hue in the roster and in every kit donut/budget bar.
- **Shared skills vocabulary.** Both sides must speak real skill names. Teams'
  SkillEditor is currently free-text — a typo'd skill name becomes a silently dead
  toggle at activate time. Fix on both sides: fetch `GET /api/skills?profile=` and
  offer the real names as a datalist/autocomplete. This is the single cheapest
  reliability win in the whole integration.

---

## 3. The flow, end to end

```
┌─────────────────────────────────────────────────────────────────┐
│ PROFILE STUDIO — the casting office                             │
│                                                                 │
│ Roster card → Identity Sheet:                                   │
│   · persona (SOUL) via guided / AI generator                    │
│   · brain (model) via manifest / advanced picker                │
│   · skills (Phase 2) via GET /api/skills?profile= + toggles     │
│                                                                 │
│ NEW: "Cast in a team" action on each card + sheet               │
└──────────────┬──────────────────────────────────────────────────┘
               │  host.navigate('/teams?addMember=<name>')        ①
               ▼
┌─────────────────────────────────────────────────────────────────┐
│ BOT TEAMS — the crew assignment surface                         │
│                                                                 │
│ Reads ?addMember → opens "Add member from Studio":              │
│   · pick an existing kit → opens in edit mode, @name pre-checked│
│   · or start a new kit → @name is the first member              │
│   · discipline screen only if the persona breaks tier rules     │
└──────────────┬──────────────────────────────────────────────────┘
               │  kit entry saved                                 ②
               ▼
      pointer mode: kit stores { name, castFrom: 'studio' }
      snapshot mode: kit stores full { name, soul, skills, … }
               │
               ▼
      ⚡ Activate Bots  (teams' existing flow, unchanged)          ③
      profiles + SOULs + skills + cron routines land as today
```

### Step 1 — Studio: "Cast in a team"

A button on each persona card (hover action, next to Duplicate/Delete) and in the
identity sheet. One handler:

```js
host.navigate('/teams?addMember=' + encodeURIComponent(name))
```

Hash navigation, zero backend changes, works across the existing pane/route split
(Studio is a pane; Teams is a route — that split stays).

Optional affordance for a brand-new person created *for* a team: the New-profile
flow gets a "…and then cast them" checkbox that does create → save SOUL → the same
navigate. Not a separate flow — the same one, chained.

### Step 2 — Teams: the handoff surface

`TeamsPage` reads the hash query on mount (`?addMember=<name>`), then **always
shows a confirmation surface — never silently mutates a kit from a query param**:

- A small panel: "@scout from Profile Studio — SOUL 8 lines · 1 skill · qwen3.8-max"
  (data fetched live at render time from the registry, so it's always current).
- **"Add to existing team"** — kit picker → opens that kit's detail page in edit
  mode with the member appended/pre-checked.
- **"Start a new team"** — opens the new-kit path with @name pre-filled as the
  first member (usually the lead). Since the identity was already designed in the
  Studio, this reduces to: mission, tier, toolsets — done.
- The param is cleared from the hash after the handoff so back-navigation is clean
  and a refresh never re-triggers the panel.

**Discipline screen (only when needed).** The 100-unit budget model is Teams-side
truth: tier gates skills/toolsets (lean < 25 → 1 skill, files only; balanced < 45 →
2 skills; focused ≥ 45 → 3 skills, +1 toolset). A studio persona may carry more
skills than its slot allows. If the persona fits the tier, no screen — straight in.
If not, show the tier contract and reuse the existing over-budget warning chips.
The user resolves by dropping skills, raising the member's share, or choosing a
different slot. The lint contract never bends to accommodate a persona.

### Step 3 — pointer vs snapshot (the one real design decision)

**Pull-mode / pointer (recommended default):** for studio-born members, the kit
stores only:

```json
{ "name": "scout", "castFrom": "studio" }
```

At every Teams render — and at activate time — the SOUL/skills/model are fetched
live from the registry (`GET /api/profiles/{name}/soul`, `GET /api/skills?profile=`,
profile info from `GET /api/profiles`). Consequences:

- Edit the person in the Studio → every team they're cast in is immediately
  current. No sync, no drift, no "which copy is real" question. **The Studio is
  the single source of truth for the person; Teams is the source of truth for the
  cast assignment (slot, share, pin).** Clean authority split, per the desktop
  app's own "state by authority" rule.
- Activate still lands the profile exactly as today — it just sources the SOUL
  from the registry (where the Studio already wrote it) instead of from kit JSON.
  For pre-cast members the activate-time `PUT /soul` becomes a no-op (skip when
  content is byte-identical — keeps the idempotency contract).
- Kits that contain pointers are **not portable JSON** anymore.

**Push-mode / snapshot (opt-in, per member):** "snapshot" a member to inline
`soul`/`skills`/`toolsets` into the kit, exactly like hand-authored kits today.
Use when you want a portable/sharable kit or want the team member to deliberately
diverge from the studio persona ("this team's @analyst is a stricter variant").

The kit detail UI shows the mode per member: `◆ studio-linked` (pointer, with a
"Snapshot this member" action) vs `◆ snapshot` (inline, with a "Re-link to
Studio" action). Divergence warning: if a snapshot's SOUL differs from the
profile's current SOUL, show it — the same "declared source of truth wins" rule
activate already applies, made visible before activation instead of after.

---

## 4. The reverse direction: Teams → Studio

Activation creates real profiles, so **every kit member IS a persona card**. Two
affordances, both cheap:

1. In the kit detail page, each agent row gets "Open in Studio" →
   `host.navigate('#profile-studio')` + Studio focuses that card
   (`$pstudioActive.set(name)` — the identity sheet opens).
2. In the Studio roster, members that belong to any kit (pointer-cast or activated)
   get a small team badge listing their kits. Data source: Teams publishes nothing —
   the Studio can't read kit storage. Two honest options:
   - **Cheap (recommended v1):** don't show it. The link direction that matters
     (person → team) is already one click from the Studio.
   - **Full (v2):** a one-key marker written through the backend — e.g. a
     `cast_from` description prefix on the profile, or a small `GET/PUT
     /api/config` key that both plugins can read. Only worth it if the badge
     proves itself.

---

## 5. What NOT to build

- **A sync engine.** Pointer mode makes sync unnecessary; snapshot mode is
  explicitly frozen by design. Never auto-push SOULs.
- **Kit JSON as the handoff medium** (export from Studio → import into Teams).
  It forks the person into two copies the moment it lands and violates the
  "creation flows must be visual-first" law with a raw-JSON affordance.
- **Merging the two plugins.** The Studio is a pane (always docked, persona
  focus); Teams is a route (workflow focus). Different surfaces, different
  rhythms. The deep link is the integration; the seam stays.
- **Teams writing SOULs for pointer members.** The SOUL editor in Teams should
  become read-only with an "Edit in Studio →" link for `castFrom: 'studio'`
  members. One writer per truth.

---

## 6. Build order

| Phase | Work | Size |
|---|---|---|
| **P1 — deep link + handoff panel** | Studio: "Cast in a team" button. Teams: `?addMember` panel, kit picker, pre-checked member, discipline screen when needed. | ~1–2 h |
| **P2 — pointer members** | `castFrom: 'studio'` member shape; live fetch at render + activate; mode toggle (link ⇄ snapshot); SOUL editor read-only for linked members. | ~2–4 h |
| **P3 — skills vocabulary fix** | Both plugins: skill autocomplete fed by `GET /api/skills?profile=`; Teams SkillEditor datalist; Studio Phase-2 skills section. | ~1–2 h |
| **P4 — reverse link** | Teams agent row → "Open in Studio"; (optional) roster team badges. | ~1 h |

P1 + P3 alone already transform the workflow: design people in the Studio, cast
them in Teams in two clicks, with skill names that always exist.

---

## 7. Verification plan

1. **Pure logic** (Teams): slice-harness tests for the new member-shape handling —
   `castFrom` pointer resolution, snapshot divergence detection, discipline-screen
   trigger predicate. Extend the existing `test.cjs` CORE slice.
2. **Dry-run REST sequence** (Teams): extend `scripts/dry-run-activate.mjs` with a
   pointer-member kit; assert the activate call sequence is byte-equivalent to a
   snapshot kit activate (same POST/PUT/toggle/cron sequence, SOUL PUT skipped when
   content matches).
3. **Handoff E2E**: with both plugins loaded, click "Cast in a team" on a real
   persona → confirm the Teams panel opens with live data → append to a kit →
   Activate → confirm profiles land (`GET /api/profiles`) and the SOUL matches the
   Studio's version.
4. **Navigation proof**: hash reads `/teams?addMember=…` after the click; param
   cleared after handoff.
