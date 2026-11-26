"""LLM router: decides whether a description is served from the model library or generated with
text-to-3D, and estimates its real-world height.
"""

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
settings. Only two things can change: the facade colour and the building's height. You are
given the building's current proposed height and colour, and its height as built.

Return:
- color_change: "set" to give the building a new colour, "original" to go back to its own
  colour (the photo texture), or "keep" to leave the colour as it is.
- color: when color_change is "set", the colour as lowercase #rrggbb. Pick a realistic facade
  shade for named colours and materials ("brick" is about #a5523a, "sandstone" about #d8c49a,
  "light grey" about #c7cbd1); otherwise an empty string.
- height_m: the new total height in meters, from the base to the roof, or null to keep the
  height. One floor is about 3.5 m. Relative changes ("2 floors taller", "10% shorter",
  "5 m higher") apply to the current proposed height; "as built", "original height" means the
  built height. Never below 3 m.
- summary: one short sentence saying what changed, e.g. "Painted brick red, 7 m taller (45 m)."
  If the description asks for something else (windows, materials, a new shape), do what you
  can with colour and height and say in the summary that only colour and height can change."""


class EditPlan(BaseModel):
    color_change: Literal["keep", "set", "original"] = Field(description="What happens to the colour")
    color: str = Field(description="New colour as #rrggbb when color_change is set, else empty")
    height_m: float | None = Field(description="New total height in meters, or null to keep it")
    summary: str = Field(description="One sentence saying what changed")


async def plan_edit(prompt: str, height_m: float, built_height_m: float, color: str | None) -> EditPlan | None:
    """Turn a description of a building change into a colour and height. None without an
    Anthropic key, or if the model gives no answer."""
    if _client is None:
        return None
    current = (
        f"Current proposed height: {height_m:.1f} m. Height as built: {built_height_m:.1f} m. "
        f"Current colour: {color or 'its own (photo texture)'}.\n\nChange: {prompt}"
    )
    response = await _client.messages.parse(
        model=MODEL,
        max_tokens=4096,
        system=EDIT_PROMPT,
        messages=[{"role": "user", "content": current}],
        output_format=EditPlan,
    )
    return response.parsed_output
