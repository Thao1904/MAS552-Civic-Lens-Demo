"""LLM router: decides whether a description is served from the model library or generated with
text-to-3D, and estimates its real-world height.
"""

import json
import re
from typing import Literal

import anthropic
from pydantic import BaseModel, Field

from keys import read_key

MODEL = "claude-haiku-5-5"

SYSTEM_PROMPT = """You prepare objects for placement in an augmented-reality city scene.
Objects come either from a library of generic low-poly models (fast, free) or from a text-to-3D
generator (one to two minutes, costs credits). Given a user's description, return:
- source: "library" for common, generic objects the description names without a distinctive
  design ("a bench", "a small oak tree", "street lamp", "red car"). "generate" when the
  description asks for a specific design, form, material or style that a generic model would
  miss ("an organic wooden pavilion", "a bench shaped like a wave", "a flower installation").
- query: for "library", a short search term (1-3 words, English, singular), e.g. "park bench".
  For "generate", a clear English description of the single object for the generator: shape,
  material, colors and style, ending with "low-poly", without size or placement details.
- height_m: the object's overall real-world height in meters, from the ground to its highest
  point, e.g. 0.85 for a park bench with a backrest, 4 for a pavilion. Use an explicit size
  when given ("a 10 m tower"), and scale for size words ("a small oak tree" is about 3 m, not
  the 15 m of a mature oak).
- label: what others will call the object when it is shared, a short lowercase noun phrase
  (1-3 words), e.g. "bench", "oak tree", "wooden pavilion"."""


class Route(BaseModel):
    source: Literal["library", "generate"] = Field(description="Where the model comes from")
    query: str = Field(description="Library search term, or the description for the generator")
    height_m: float = Field(gt=0, description="Overall real-world height in meters")
    label: str = Field(description="Short noun phrase naming the object")


_api_key = read_key("Anthropic API Key.txt")
_client = anthropic.AsyncAnthropic(api_key=_api_key) if _api_key else None


def _fallback(prompt: str) -> Route:
    """Search the library for the raw prompt at a 1 m height, labeled with the prompt."""
    return Route(source="library", query=prompt, height_m=1.0, label=prompt[:40])


async def route(prompt: str) -> Route:
    """Route a prompt. Without an Anthropic key, every prompt goes to the library."""
    if _client is None:
        return _fallback(prompt)

    response = await _client.messages.parse(
        model=MODEL,
        max_tokens=4096,
        system=SYSTEM_PROMPT,
        messages=[{"role": "user", "content": prompt}],
        output_format=Route,
    )
    # parsed_output is None if the model refused or was cut off
    return response.parsed_output or _fallback(prompt)


EDIT_PROMPT = """You turn a person's description of a change to an existing building into new
settings. Three things can change: the facade colour, the facade material (what the walls are
made of and their windows) and the building's height. You are given the building's current
proposed height, colour and material, and its height as built.

Return:
- texture_change:
  - "keep" to leave the material as it is;
  - "preset" for one of the ready materials, named in `texture`, when the description just
    names that material ("make it brick", "glass tower", "timber");
  - "custom" to design a material in `material`, when the description asks for anything more
    specific: a colour of material ("white brick", "black metal"), a material that isn't a
    preset ("terracotta", "weathered copper", "sandstone", "white stucco"), a window style
    ("arched windows", "floor-to-ceiling glass"), or a change to the current material ("bigger
    windows", "darker mortar"; start from the current material's recipe);
  - "original" to go back to the building's own facade (the photo texture).
- texture: when texture_change is "preset", one of brick, glass, concrete, stone, timber,
  metal, green (a planted wall); otherwise an empty string.
- material: when texture_change is "custom", the recipe; otherwise null. Make it look like the
  real material on a real building: muted, natural colours (terracotta about #b0603f, limestone
  #d6cbb0, sandstone #cdb48a, weathered copper #6f9c8a, white render #e9e6df, dark brick
  #5e3326, charcoal metal #3d4247), a darker accent for mortar and joints, glass that is dark
  blue-grey or green-grey (about #3a4955), never bright, and frames in a believable finish
  (white, bronze #4a3b2c, black #262626, aluminium #b9c0c6). The recipe:
  - name: a short name for the material, at most 20 characters, e.g. "terracotta".
  - pattern: brick, stone (large blocks), panels (precast or cladding panels), curtain (a glass
    curtain wall; use window shape "full"), boards (timber or vertical cladding), ribs (ribbed
    metal), planted (a green wall; wall is the leaf colour) or plain (render, stucco, paint).
  - wall, accent, glass, frame: colours as lowercase #rrggbb.
  - window: shape (none, rect, arched, ribbon for a band across each floor, full for a curtain
    wall), width and height as fractions of the 3.5 m bay and floor (rect windows: width about
    0.3 to 0.7, height 0.45 to 0.75; ribbon: height 0.3 to 0.5; full: height about 0.8), count:
    windows across each bay (1 to 3), or panes across the band for ribbon and full (2 to 4).
  - weathering: 0 for new and clean to 1 for stained and patchy; masonry and concrete about
    0.4 to 0.7, glass and metal about 0.1 to 0.3.
- color_change: "set" to tint the building a new colour, "original" to remove a tint, or
  "keep". A material has its own colours, so when the building shows a preset or custom
  material and the colour changes, put the colour in a custom recipe instead and set
  color_change to "original". Use "set" only on the building's own facade (no material). When
  the material changes, set color_change to "original".
- color: when color_change is "set", the colour as lowercase #rrggbb, a realistic facade shade;
  otherwise an empty string.
- height_m: the new total height in meters, from the base to the roof, or null to keep the
  height. One floor is about 3.5 m. Relative changes ("2 floors taller", "10% shorter",
  "5 m higher") apply to the current proposed height; "as built", "original height" means the
  built height. Never below 3 m.
- summary: one short sentence saying what changed, e.g. "Clad in terracotta with arched
  windows, 7 m taller (45 m)." If the description asks for something else (balconies, a new
  shape, transparency), do what you can and say in the summary what can't change."""

TEXTURES = ("brick", "glass", "concrete", "stone", "timber", "metal", "green")


class MaterialWindow(BaseModel):
    shape: Literal["none", "rect", "arched", "ribbon", "full"]
    width: float = Field(description="Fraction of the bay width")
    height: float = Field(description="Fraction of the floor height")
    count: int = Field(description="Windows across a bay, or panes across a ribbon or curtain wall")


class Material(BaseModel):
    name: str = Field(description="Short name, at most 20 characters")
    pattern: Literal["brick", "stone", "panels", "curtain", "boards", "ribs", "planted", "plain"]
    wall: str = Field(description="Main wall colour, #rrggbb")
    accent: str = Field(description="Mortar, joints or gaps, #rrggbb")
    window: MaterialWindow
    glass: str = Field(description="Glass colour, #rrggbb")
    frame: str = Field(description="Window frame colour, #rrggbb")
    weathering: float = Field(description="0 clean to 1 stained")


class EditPlan(BaseModel):
    texture_change: Literal["keep", "preset", "custom", "original"] = Field(
        description="What happens to the facade material")
    texture: str = Field(description="Preset name when texture_change is preset, else empty")
    material: Material | None = Field(description="The recipe when texture_change is custom, else null")
    color_change: Literal["keep", "set", "original"] = Field(description="What happens to the colour tint")
    color: str = Field(description="New colour as #rrggbb when color_change is set, else empty")
    height_m: float | None = Field(description="New total height in meters, or null to keep it")
    summary: str = Field(description="One sentence saying what changed")


def clean_material(material: Material) -> dict:
    """A recipe with colours checked and numbers kept in range (the page checks again)."""
    def color(value: str, fallback: str) -> str:
        value = value.strip().lower()
        return value if re.fullmatch(r"#[0-9a-f]{6}", value) else fallback

    window = material.window
    return {
        "name": material.name.strip()[:20] or "custom",
        "pattern": material.pattern,
        "wall": color(material.wall, "#a7a49d"),
        "accent": color(material.accent, "#77746e"),
        "window": {
            "shape": window.shape,
            "width": min(1.0, max(0.1, window.width)),
            "height": min(0.8, max(0.15, window.height)),
            "count": min(4, max(1, window.count)),
        },
        "glass": color(material.glass, "#3a4955"),
        "frame": color(material.frame, "#55585b"),
        "weathering": min(1.0, max(0.0, material.weathering)),
    }


async def plan_edit(
    prompt: str, height_m: float, built_height_m: float, color: str | None, material: dict | None
) -> EditPlan | None:
    """Turn a description of a building change into a colour, material and height. None
    without an Anthropic key, or if the model gives no answer."""
    if _client is None:
        return None
    current = (
        f"Current proposed height: {height_m:.1f} m. Height as built: {built_height_m:.1f} m. "
        f"Current colour tint: {color or 'none'}. "
        f"Current material: {json.dumps(material) if material else 'its own (photo texture)'}."
        f"\n\nChange: {prompt}"
    )
    response = await _client.messages.parse(
        model=MODEL,
        max_tokens=4096,
        system=EDIT_PROMPT,
        messages=[{"role": "user", "content": current}],
        output_format=EditPlan,
    )
    return response.parsed_output


TREE_PROMPT = """You design a street tree from a person's description, to replace an existing tree in
a 3D model of Kendall Square, Cambridge MA. The app builds the tree from your recipe with the same
generator as every other tree in the model, so it always makes exactly one tree.

First decide `buildable`: true when the description asks for a tree (any species, age, season or
size, including evergreens, flowering and weeping trees). False when it asks for something the
generator can't make: a palm, a cactus, a bamboo grove, a hedge, a shrub bed, a planter, a
sculpture or anything that isn't a single tree. When false, the rest of the recipe is ignored.

You are given the tree being replaced (its kind, height and crown width) and, if the person
already proposed a tree here, its recipe: a description that changes it ("taller", "in autumn")
starts from that recipe.

The recipe:
- name: the tree's short common name, at most 24 characters, e.g. "Japanese maple".
- shape, the crown form:
  - round: dense rounded crown (red, sugar or Norway maple)
  - broad: broad, heavy-limbed, wide (oak, London plane, sycamore)
  - airy: open umbrella-like crown with fine leaves, dappled shade (honeylocust)
  - airyRound: open rounded crown, compound leaves (Kentucky coffeetree, pagoda tree)
  - vase: branches rise and arch outward (American elm, zelkova, hackberry)
  - ovoid: dense, regular oval (linden)
  - narrow: narrow upright oval (birch, young ginkgo, columnar or Lombardy poplar)
  - pyramid: conical broadleaf on a central leader (pin oak, hornbeam, sweetgum, tulip tree)
  - teardrop: dense upright teardrop (Callery pear)
  - spreading: small tree with a low, wide crown (cherry, crabapple, dogwood, redbud, magnolia,
    Japanese maple)
  - spruce: dense conical evergreen to the ground (spruce, fir, arborvitae, holly)
  - pine: open, irregular evergreen with tufted branches (white, red or black pine)
  - weeping: weeping branches to the ground (weeping willow, weeping cherry)
- height and crownWidth in meters. Keep the replaced tree's size unless the description implies
  another ("young", "small", "big", "mature", a species that is typically much smaller or
  taller). Typical street trees: small flowering 5-7 m tall and as wide; maple 9-15 m; oak and
  plane 12-20 m; pine 10-17 m; columnar trees about 4 m wide.
- trunkShare: share of the height that is bare trunk below the crown: 0.08 for spruce, 0.12 for
  multi-stem trees, 0.2-0.3 for most street trees, 0.35-0.4 for elm, honeylocust and pine.
- trunk: "multi" for multi-stemmed trees (birch clumps, serviceberry, witch hazel), else "single".
- leaf: the foliage colour as lowercase #rrggbb, realistic and a little muted: summer greens
  #3f7434 (dark, oak) to #9cbf58 (light, honeylocust); conifers #28503b to #2f5e3a; autumn red
  maple #a8322c, orange #c8642a, ginkgo or honeylocust yellow #d4b23a; purple-leaf plum #5a2f3c.
- bark: #5e4636 most trees, #7a5a44 pine, #e6e2d6 white birch, #b3a98c plane tree.
- blossom: {color, amount}. amount 0 when not in flower; 0.5-0.8 for a tree "in bloom" (cherry
  #f2c4d4, magnolia #f5e6ee, dogwood or pear #f4f1ea, redbud #c86a9e, crabapple #e9a0b4).
- density: 1 normally; 0.6-0.8 for sparse or airy crowns; 1.2-1.4 for very dense ones.
- variant: 0 to 3, any; a different one when the person asks for "another" or "a different one".
- summary: one short sentence saying what you made, e.g. "A 7 m Yoshino cherry in full bloom."
  When not buildable, say what you can't make."""


class TreeBlossom(BaseModel):
    color: str = Field(description="Blossom colour, #rrggbb")
    amount: float = Field(description="Share of the crown in flower, 0 to 1")


class TreeRecipe(BaseModel):
    buildable: bool = Field(description="Whether the description asks for a single tree the generator can make")
    name: str
    shape: Literal["round", "broad", "airy", "airyRound", "vase", "ovoid", "narrow", "pyramid",
                   "teardrop", "spreading", "spruce", "pine", "weeping"]
    height: float = Field(description="Meters, ground to top")
    crownWidth: float = Field(description="Meters")
    trunkShare: float = Field(description="Share of the height that is bare trunk")
    trunk: Literal["single", "multi"]
    leaf: str = Field(description="Foliage colour, #rrggbb")
    bark: str = Field(description="Bark colour, #rrggbb")
    blossom: TreeBlossom
    density: float
    variant: int
    summary: str = Field(description="One sentence saying what was made, or what can't be")


async def plan_tree(prompt: str, replacing: str, height_m: float, crown_width_m: float,
                    current: dict | None) -> TreeRecipe | None:
    """Turn a description of a tree into a recipe for the tree generator (src/trees). None
    without an Anthropic key, or if the model gives no answer."""
    if _client is None:
        return None
    context = (
        f"Replacing: a {replacing}, {height_m:.1f} m tall, crown {crown_width_m:.1f} m wide.\n"
        f"Current proposed tree here: {json.dumps(current) if current else 'none'}.\n\n"
        f"Description: {prompt}"
    )
    response = await _client.messages.parse(
        model=MODEL,
        max_tokens=4096,
        system=TREE_PROMPT,
        messages=[{"role": "user", "content": context}],
        output_format=TreeRecipe,
    )
    return response.parsed_output
