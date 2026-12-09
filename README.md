# Civic Lens Demo

Walk around a 3D model of Kendall Square, describe an object ("a wooden park bench", "an organic
wooden pavilion"), then tap the ground to place it at real-world size and propose it to others,
who can react and comment. Runs on phones, tablets and laptops in the browser, built on A-Frame.
(The earlier AR version, anchored to the SoftMind logo with 8th Wall, is on the `demo1.0`
branch.)

## Moving around Kendall Square

- **Walk:** on a phone or tablet, use the move pad (bottom left): hold ▲ ▼ to walk, ◀ ▶ to
  turn and ⌃ ⌄ to look up and down. On a laptop, W/S or ↑/↓ walk, A/D step sideways, ←/→ turn,
  Shift runs, and dragging looks around.
- **Swipe to change layer:** on a touch screen, swipe left or right anywhere over the city to
  step through **Mine** (your own private layer), **Common** (the shared layer) and **Both**. The
  eye in the middle of the pad turns on drag to look instead (it starts on with a mouse); tap it
  again to swipe between layers.
- Buildings stop you, and so does the **site boundary** (40 m around the modelled buildings,
  shown faded on the site plan).
- **Site plan** (top right): a north-up map around you with your heading and the objects you
  can see (blue: proposals, white: your private ones). Tap it for the whole plan, then tap a
  spot to go there.
- **Bird's-eye** (the round button next to the move pad, or B): look down on the site. Drag to move, pinch or
  scroll to zoom, twist two fingers to turn. The pad pans (▲ ▼), turns (◀ ▶) and zooms (⌃ ⌄). **Walk here** lands you back at street level in
  the middle of the view. You can place and edit objects from above too.
- **Flying to proposals:** tapping a proposal in the Proposals list, your notifications or the activity
  feed flies you there: you land a few meters away, facing it with no building in between,
  arcing over the buildings on long hops. From above, the view centers and zooms on it.
- A drag is never a tap, so looking around doesn't place objects, and the ground behind a
  building can't be tapped through it.

The model comes from the Kendall Square Model project (City of Cambridge 3D buildings, the 2025
ground plan as flat-coloured vector layers, the 2026 tree inventory with 2024 LiDAR sizes, and
street furniture), copied to `model/source/`. When that project changes, copy its
`KendallSquare_buildings.glb`, `KendallSquare_ground_vector_draped.glb`,
`KendallSquare_trees.glb` and `KendallSquare_street.glb` from `output/` into `model/source/`
and run `npm run build:city` (`model/build-web.mjs`). It writes the web files in
`src/assets/city/` (~6 MB loaded at start, plus 13 MB of full-size building textures loaded as
you walk):

- buildings and the ground plan, both Draco-compressed and unlit. Building textures come in two
  sizes: every building at half size in `buildings.glb`, and each building's full-size source
  texture in `textures/` (listed in `textures.json`). The app swaps in the full-size textures
  for the buildings within ~160 m of the camera, nearest first, and gives them back beyond
  ~230 m, keeping at most 24 megapixels of them loaded (`src/city/texture-streamer.js`). Flying
  somewhere starts loading the destination's textures right away;
- street furniture within 60 m of the site, GPU-instanced (one draw per shared model);
- the trees within 60 m of the site as data (`trees.json`, 0.3 MB: where each stands, its crown
  form and variant, size and colours). The app builds them with a copy of the Kendall Square
  Model's tree generator (`src/trees/`, from its `scripts/tree-models.mjs`), since a crown is
  ~8,000 triangles and ~4,000 trees are too many for a phone: within 35 m of the camera a tree
  has its full crown, out to 120 m a lighter one (~700 triangles), beyond that a few large
  clumps (~150). Trees sharing a crown and level are one instanced mesh, coloured per tree; the
  levels are reassigned every 0.4 s (~1 M triangles drawn; `src/city/city-trees.js`). If the
  generator changes in that project, copy `tree-models.mjs` and `mesh-shapes.mjs` across too;
- a walk map (`walk.png`, 0.5 m cells: buildings from the City footprints plus section cuts
  through the meshes), the site plan image (coloured like the ground plan), ground heights
  (the top ground layer, on a 5 m grid) and the start point (`city.json`).

Taps on the ground hit an invisible copy of that 5 m height grid, not the ~430,000-triangle
ground plan. Rerun the build after changing the source model, the boundary margin or the start
point (constants at the top of the script). Model files are stored with Git LFS.

## How it works

```
Phone or laptop (A-Frame)               src/
  │  POST /api/resolve {prompt}           prompt-ui.js  text box → sets the current "brush"
  ▼                                       city/         loads Kendall Square, walking, bird's-eye,
                                                        site plan, flying to proposals
                                          tap-place.js  places the brush at real-world height
                                          gumball.js    moves / rotates a tapped object
                                          shared-objects.js  saves and syncs placed objects
                                          object-menu.js     info panel, publish / delete
                                          publish-sheet.js   a proposal's label and reason
                                          feedback.js        reactions and comments
                                          notifications.js   notifications of comments on yours
                                          activity-feed.js   common-layer events
                                          proposals-list.js  hide / solo / compare
                                          highlight.js       ring around an object
                                          building-edits.js  new colour / height for buildings
                                          street-items.js    replace or remove furniture, trees
                                          proposal-bubble.js flip through one place's proposals
                                          trees/             builds a tree described in words
Python backend (holds API keys)         server/
  1. LLM router → {source, query,         llm_router.py Claude Haiku (optional, see below)
                   height_m, label}
  2a. library  → Poly Pizza → GLB URL     polypizza.py  generic objects, ~2 s
  2b. generate → Tripo job → poll         tripo.py      distinctive designs, ~1 min, costs
      GET /api/jobs/{id} → GLB URL                      credits
  ▼                                       supabase_project.py  stores generated GLBs
Phone loads the GLB, then each tap        keys.py       reads keys from the secrets folder
places a copy, saved to Supabase
```

Tap one of your objects to select it and show a Rhino-style gumball: drag the red or green arrow
to move it along that ground axis, the white square to move it freely, or the blue ring to
rotate it. Tap the ground to deselect; the next ground tap places a new object.

The router sends common objects ("a bench", "street lamp") to the library and specific designs
("an organic wooden pavilion", "a bench shaped like a wave") to generation. Generated models are
copied to the Supabase Storage bucket `models`, because Tripo's download links expire. When the
library has no model light enough for phones, or its search fails, the object is generated
instead (slower, and it costs Tripo credits).

### Accounts

The app opens with an entry screen before the city loads: type a **username** (no password,
a prototype decision: anyone who types a name acts as that user) or **continue as a guest** with
a random name such as `Guest-Heron-42`. Usernames are 3–24 letters, numbers, `_` or `-`, and
`Alex` and `alex` are the same user. A new name asks for confirmation, to catch typos. The
session is kept in the browser, so a returning phone skips the screen; typing the same username
on another device brings up the same objects.

Your profile chip (top left) opens the profile menu: guests can **keep their objects** under a
username (same user, so everything stays theirs), and anyone can **log out** (guests are warned
that they lose their objects). Behind the scenes each username is its own Supabase user, with an
email and password derived from the name (`src/account.js`).

### Shared objects and layers

Every placed object is a row in the Supabase table `objects` (site `kendall-streetscape`,
positions in meters in the model's frame), and everyone in the city sees changes live.

- New objects are **private**: only you see them, slightly see-through.
- **Long-press** (or **right-click** on desktop) an object for its menu. **Publish** asks for a
  short label (prefilled by the router, e.g. "bench") and, optionally, why you propose it, then
  makes it **common**: everyone sees it as a proposal and watches your gumball edits live.
  **Edit** changes the label and reason, **Unpublish** makes it private again, and **Delete**
  removes it for everyone.
- Long-pressing someone else's proposal shows its info: "Proposed: bench", who proposed it and
  when, and their reason. Other people's objects can't be moved.
- The info panel also takes **feedback**: one reaction per person (👍 Like, 👎 Dislike, ❤️ Love,
  🤔 Question; tap yours again to remove it) and comments (at most one every 5 seconds). You can
  delete your own comments, and proposers can delete any comment on their proposal. Reactions
  and comments arrive live while the panel is open. Unpublishing hides the feedback;
  publishing again brings it back.
- When someone comments on your proposal, a badge on your **profile chip** (top left) shows an
  unread count, including comments from while you were away, and a toast pops up if you're in
  the app. The list is in the profile menu; opening it marks them read; tapping one flies to that proposal and opens its
  panel. Only proposals at this site count (the AR demo's, in the same database, don't).
- The **activity feed** (top left, under your profile chip, in the Common and Both views) shows the latest common-layer
  events: "maria proposed a bench", "you updated the bench" (label or reason edited), "alex
  commented on the bench", "maria removed the bench" (unpublished or deleted). Private work and
  gumball moves never appear. Tap it for the last 20, then tap an event to fly to its proposal.
- **Proposals** (bottom right) lists every published object with its reactions and comment
  count, sorted by newest, most liked or most discussed, and filtered to everyone's, yours or
  others'. Tapping a row flies to its object and rings it. **Hide** hides a proposal for you only (saved
  to your account, and it stays hidden if it is unpublished and published again); **Solo**
  shows only that one; **Compare** two of them to flip between them with the A/B bar (both fly
  to the first, and flipping keeps the view still). **Show all** ends solo and compare. The info panel rings its object too.
- **Mine / Common / Both** (bottom right) chooses which objects to show: tap one, or hold the
  switch and slide it.

#### Changing existing buildings

**Long-press** (or **right-click**) a building to propose a new look for it. The building
wiggles to show it is selected, and the edit bar opens (the "describe an object" box at the top
hides until you are done). It previews every change live: tap a colour (or pick any colour, or
"its own colour", the slashed swatch), tap a **facade material** (brick, glass, concrete, stone,
timber, metal panels, green wall, or "As built"), and drag the **height slider** (in meters, 3 m up to
three times the building's height, with the number of floors at ~3.5 m each). The bar's own
text box takes a change in words: "terracotta with arched windows, 2 floors taller" (the
backend turns it into a colour, material and height with Claude, `POST /api/edit`). A material
that isn't one of the presets is designed as a recipe (wall pattern, colours, window shape,
size and count, weathering) and appears as its own tile in the row. **Done** keeps the change private,
**Publish…** proposes it, **Reset** goes back to the building as built.

A change is a row in `objects` like a placed object (`kind = 'edit'`, the building's node name in
`target`, its `color`, `texture` (a preset's name, or `custom` with the recipe in `material`)
and new `height_m`), so publishing, reactions, comments, notifications, the
activity feed, the Proposals list (hide, solo, compare), flying to it and Mine / Common / Both
all work for it. Long-pressing a changed building opens its proposal bubble (below). A building
shows one change at a time: the one picked in the bubble, else yours if you have one, else the
latest published one. Recolouring keeps the photo
texture's light and dark detail. A material replaces the photo on the walls with a tile drawn in
code from its recipe (`src/facade-textures.js`: individual bricks or boards, recessed windows
with frames, sills and sky reflections), one per floor and window bay, repeated in world space
so a taller building gets more floors. The shader adds weathering, blinds that differ from window
to window and light that differs from wall to wall. Roofs keep their photo, and a colour tints
the material. Height stretches the building up from its base, windows
included, and moves its rooftop pieces with the roof (`src/building-edits.js`).

#### Replacing street furniture and trees

**Long-press** (or **right-click**) a bench, streetlight, park light, hydrant, bike rack, bin,
utility pole or tree (bus shelters and subway headhouses stay as they are). It wiggles, and the
replace bar opens: describe what should stand there instead ("a cherry tree", "a picnic table"),
and the model (from the library, or generated) stands in the item's place, turned the same way;
or **Remove it**. The original disappears wherever the proposal shows. **Done** keeps it private,
**Publish…** proposes it, **Reset** withdraws it. A press that just misses picks the nearest item
within 1.5 m.

A **tree** described in words is designed, not looked up: Claude turns the description into a
recipe (crown form, height and width, leaf, bark and blossom colours, stems, density; `POST
/api/tree`), and the app builds it with the same generator as the Kendall Square Model's own
trees (`src/trees/`, copied from that project's `scripts/tree-models.mjs`), so it is one tree, in
the same style, in about two seconds. "A Yoshino cherry in full bloom", "a red Japanese maple in
autumn", "a big London plane"; then "make it taller" changes it. Only what the generator can't
make (a palm, a planter) falls back to a model. The recipe is saved in the row (`texture =
'tree'`, the recipe in `material`). Street furniture always uses a model.

A replacement is an edit row like a building change, its `target` the item's key
(`item:<kind>@<x>,<z>`; the city model draws items as batches, so an item is the parts of one
kind at one spot), its `model_url` the new model, or a tree recipe, or neither for a removal (`src/street-items.js`).

#### Proposal bubble

Long-pressing a building or item that has proposals in view opens a speech bubble over it with
one card per proposal (yours first, then the most liked, then the newest). Swipe (or use the
arrows) and the place shows the card in view, so ideas for the same spot can be compared where
they stand; **×** closes it and the place keeps showing the one you were on. Tapping a card opens
its info panel (reactions, comments, the owner's buttons); the last card proposes your own, or
changes yours (`src/proposal-bubble.js`).

#### Circled notes

The lasso button (above bird's-eye) turns a drag into drawing: circle part of the city, write a
comment and **Post**. In the city a note shows as a mint pin on a thin beam of light over what was circled,
which reads cleanly from any angle. Tapping the pin opens the note: the camera glides to where its
author stood and their stroke is redrawn over the view, exactly as drawn. Closing the note glides
you back to where you were, unless you moved on from that view yourself. The note has reactions, comments and the owner's
buttons like any proposal. What was inside the loop (buildings, street items and trees, placed
objects) names it, e.g. "note on the bench and 2 trees". A note is a row in `objects`
(`kind = 'note'`, the comment in `reason`; `shape` holds the author's view, the stroke as
directions from it, what was circled and the pin's height), so the activity feed ("maria left a
note on the bench"), notifications and the Proposals list work for it (`src/circle-notes.js`).

Row-level security in the database lets only owners change or delete objects.

#### Open lots and AI synthesis

**Open lots** (`src/config/open-lots.js`) are vacant or underused places the city asks about,
outlined in cyan on the ground: "What should go here?". Each is given by longitude and latitude,
so a real vacant lot can be copied from any map. The first one is a surface parking lot a short
walk northeast of the station, chosen so the whole circle is open ground in the model.

**Plans for an open lot.** In an open lot a proposal is a **plan**: one person's whole build of
the lot, many objects placed together, not one object at a time. Place as many objects as you
like inside the lot; they are your **draft plan** (only you see them), and **Publish my plan** in
the lot bar publishes them all at once under one name and reason. Everything one person publishes
in a lot counts as their plan; its first object anchors it (its label names the plan, and votes on
the plan are saved on it as reactions, one per person).

The lot shows **one plan at a time**, so each step swaps the whole build. The AI recommended
plan shows its lead plan whole, plus the parts of the plans it combines that fit beside it. Standing in or near a
lot, the **lot bar** (bottom centre) shows the plan on view, its rank and AI score, and 👍 / 👎 to
vote on it; **‹ ›** or a **sideways swipe** steps through the AI recommended plan, every plan best
first, and your draft. **Ranking and comments** opens the panel (simulated or AI plans) or the
plan's info panel (real plans, to comment). Away from lots, the swipe changes layer as before.

**AI synthesis** (the dark button above Proposals) gathers the proposals for each place, an open
lot or any group of proposals within ~35 m of each other, and merges them into one
**recommended plan** on the shared layer: it picks the strongest idea, combines two that fit side
by side ("Playground park + Weekend market"), or proposes a third option when two pull apart
("park in the middle, low-rise homes on the edge"). It names the objection the plan has to answer,
taken from the comments. A floating tag over each place shows the plan and its support; tapping it
opens the panel there. **Inputs gathered** lists the themes (green space, homes, places to gather,
getting around, building changes) with their share of the support and who proposed them; tap one
to **dive deeper** into each person's idea, reason, likes and comments, and **Show me** to fly
there (a real proposal also opens its info panel, to react or comment).

The **AI ranking** scores every proposal (in a lot, every plan) 0–100 from its support (likes and loves, minus half its
dislikes, 40%), momentum (reactions and comments per day, 25%), freshness (10%) and how well it is
argued (a reason and comments, 25%). The Proposals list sorts by it with **AI pick**. For now the
ranking and the merge are rules (`src/ai-ranking.js`), standing in for a model; `synthesize()`
could call Claude through the backend later and return the same shape.

**Simulated voices** (`src/simulated-voices.js`) fill the demo before many people have used it:
made-up neighbours propose five whole plans for each open lot (four or five elements each, drawn
as simple 3D models from `src/plan-models.js`, with tags; your votes on them last until the page
reloads),
and add a few likes and comments to each real proposal. They are built the same on every phone
from fixed seeds, never saved to Supabase, always marked "simulated", and switched off with
**Simulated voices** in the panel (remembered on that device). **Show in the city** hides the
shared layer's outlines and tags; the Mine view never shows them.


#### Supabase setup (once)

1. In the Supabase dashboard's SQL Editor, run each file in `supabase/` once, in order:
   `schema.sql` (objects table, security rules, live updates, the public `models` bucket),
   `accounts.sql` (profiles), `proposals.sql` (label, reason and publish time),
   `feedback.sql` (reactions and comments), `notifications.sql`, `activity.sql`,
   `hidden.sql` (personal hiding), `edits.sql` (changes to buildings), `textures.sql`
   (facade materials), `materials.sql` (materials described in words), then `notes.sql` (circled notes).
2. In Authentication → Sign In / Providers, enable **Allow anonymous sign-ins**, and under
   Email turn **off** "Confirm email" (usernames sign in with made-up addresses).
3. Put the project settings in `secrets/Supabase Settings.txt` (see below).

The front end gets the project URL and the publishable key from the backend
(`GET /api/supabase-config`), so neither is committed. The publishable key is safe in browsers
because row-level security protects the data; the secret key is used only by the backend.

### API keys

Keys are read from files in a `secrets` folder that sits **next to** this repo, never from
environment variables and never committed:

```
City Science/
├── MAS552-Civic-Lens-Demo/   (this repo)
└── secrets/
    ├── PolyPizza API Key.txt   required
    ├── Anthropic API Key.txt   optional: enables the LLM router
    ├── TripoAI API Key.txt     optional: enables text-to-3D generation (needs the router)
    └── Supabase Settings.txt   required: PROJECT_ID (project URL or ref), PUBLISHABLE_KEY,
                                SECRET_KEY, one NAME="value" per line
```

Each key file holds either the bare key or one `NAME="value"` line. Without the Anthropic key, the
raw prompt is used as the search term, every model is placed 1 m tall, and nothing is generated. To mount the folder
elsewhere (e.g. in a container), point `CIVIC_LENS_SECRETS_DIR` at its path.

## Running locally

Run both commands from the repo folder, each in its own terminal, and keep both running.

1. Back end (first time: `python -m venv server/.venv` then
   `server/.venv/Scripts/python -m pip install -r server/requirements.txt`):

   ```bash
   npm run api
   ```

   Wait for `Uvicorn running on http://127.0.0.1:8000`.

2. Front end (first time: `npm install`):

   ```bash
   npm run serve
   ```

   The dev server proxies `/api` to the backend on port 8000 (set in `config/webpack.config.js`).
   "Could not reach the server" in the app means the back end is not running.

### Opening it on a phone

A Cloudflare quick tunnel gives the local dev server a public HTTPS link the phone can open (no
account needed):

1. Install `cloudflared` once: `winget install Cloudflare.cloudflared`
2. Start the back end with `npm run api`.
3. Start the front end so it accepts requests from the tunnel's domain:

   ```bash
   npm run serve -- --allowed-hosts all
   ```

4. In a third terminal, open the tunnel:

   ```bash
   cloudflared tunnel --url http://localhost:8080
   ```

5. Open the printed `https://<random>.trycloudflare.com` link on the phone.

The laptop must keep all three processes running, and the link changes every time the tunnel
restarts. Anyone with the link can use the backend (and spend your API credits), so share it
only with people you trust and stop the tunnel when you are done.

## Deployment

Pushing `main` deploys the front end to GitHub Pages (`.github/workflows/deploy.yml`). Pages only
serves static files, so the backend runs on Google Cloud Run, deployed by
`.github/workflows/deploy-backend.yml` whenever `server/` changes on `main`. Its API keys live in
Google Secret Manager, and the site finds it through the repo variable `BACKEND_URL`. One-time
setup: [docs/cloud-run-setup.md](docs/cloud-run-setup.md).

The backend's paid endpoints (model search and generation, materials, trees) only serve
signed-in users of the app: the site sends the user's Supabase token (`server/auth.py`).

## Attribution

Models come from [Poly Pizza](https://poly.pizza). CC-BY models are credited on screen when
selected.
