"""Civic Lens backend. Holds the API keys so the static front end never sees them.

Run from the repo folder:  npm run api
"""

import json
import logging
import re
from uuid import UUID

import anthropic
import httpx
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

import auth
import llm_router
import polypizza
import supabase_project
import tripo

app = FastAPI(title="Civic Lens API")

# The deployed front end (GitHub Pages) lives on a different origin than this server. Any origin
# may call it, since the endpoints that cost money need a signed-in user's token (auth.py) and
# no cookies are involved.
app.add_middleware(
    CORSMiddleware, allow_origins=["*"], allow_methods=["GET", "POST"], allow_headers=["*"]
)

# Endpoints that call Claude or Tripo: signed-in users of the app only
signed_in = [Depends(auth.require_user)]

log = logging.getLogger("civic-lens")


# Failures of the services behind this API (Poly Pizza, Tripo, Claude, Supabase Storage) are
# reported as JSON naming the service, so the app shows what failed instead of a bare 500
@app.exception_handler(httpx.HTTPError)
async def upstream_http_error(request: Request, err: httpx.HTTPError) -> JSONResponse:
    service = err.request.url.host if err.request else "an outside service"
    status = f" (HTTP {err.response.status_code})" if isinstance(err, httpx.HTTPStatusError) else ""
    log.exception("%s failed on %s", service, request.url.path)
    return JSONResponse(status_code=502, content={"detail": f"{service} failed{status}"})


@app.exception_handler(anthropic.APIError)
async def llm_error(request: Request, err: anthropic.APIError) -> JSONResponse:
    log.exception("Claude failed on %s", request.url.path)
    return JSONResponse(status_code=502, content={"detail": f"The LLM router failed: {err.message}"})


class ResolveRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=200)


@app.post("/api/resolve", dependencies=signed_in)
async def resolve(request: ResolveRequest) -> dict:
    """Turn a description into a placeable model: how to stand it upright, its target height,
    a short label, its credit line, and either its GLB URL (library) or a job id to poll
    (generation). A library request falls back to generation when the library has no light
    enough match or its search fails."""
    route = await llm_router.route(request.prompt)
    placement = {"query": route.query, "heightM": route.height_m, "label": route.label[:40]}  # objects.label allows 40 characters
    generator_prompt = route.query

    if route.source == "library":
        try:
            model = await polypizza.search(route.query)
        except httpx.HTTPError:
            log.warning("Poly Pizza search for %r failed; generating instead", route.query, exc_info=True)
            model = None
        if model is not None:
            return {
                **placement,
                "title": model["Title"],
                "modelUrl": model["Download"],
                "uprightRotation": polypizza.upright_rotation(model),
                "attribution": model["Attribution"],
            }
        # The router writes library queries as short search terms; ask the generator for the
        # same low-poly style its own descriptions end with
        generator_prompt = f"{route.query}, low-poly"

    return {
        **placement,
        "title": request.prompt,
        "jobId": await tripo.start(generator_prompt),
        "uprightRotation": [0, 0, 0],  # generated GLBs are Y-up
        "attribution": tripo.ATTRIBUTION,
    }


class EditRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=200)
    heightM: float = Field(gt=0, le=1000)
    builtHeightM: float = Field(gt=0, le=1000)
    color: str | None = Field(default=None, pattern=r"^#[0-9a-f]{6}$")
    material: dict | None = None  # the current material's recipe, if the building shows one


@app.post("/api/edit", dependencies=signed_in)
async def edit(request: EditRequest) -> dict:
    """Turn a description of a change to a building ("terracotta, 3 floors taller") into its new
    colour, material and height. "color" is a #rrggbb tint, or null for none, and is left out
    when it stays. "texture" is a preset material's name, "custom" with its recipe in
    "material", or null for the building's own facade, and is left out when it stays.
    "heightM" is null when the height stays."""
    if request.material is not None and len(json.dumps(request.material)) > 2000:
        raise HTTPException(422, "Material recipe too large")
    plan = await llm_router.plan_edit(
        request.prompt, request.heightM, request.builtHeightM, request.color, request.material)
    if plan is None:
        raise HTTPException(503, "Describing changes needs the Anthropic key. Use the colours and the slider.")
    body = {
        "heightM": max(3.0, min(plan.height_m, 1000.0)) if plan.height_m else None,
        "summary": plan.summary,
    }
    color = plan.color.strip().lower()
    if plan.color_change == "set" and re.fullmatch(r"#[0-9a-f]{6}", color):
        body["color"] = color
    elif plan.color_change == "original":
        body["color"] = None
    texture = plan.texture.strip().lower()
    if plan.texture_change == "preset" and texture in llm_router.TEXTURES:
        body["texture"] = texture
    elif plan.texture_change == "custom" and plan.material is not None:
        body["texture"] = "custom"
        body["material"] = llm_router.clean_material(plan.material)
    elif plan.texture_change == "original":
        body["texture"] = None
    return body


class TreeRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=200)
    replacing: str = Field(default="tree", max_length=40)  # e.g. "vase elm tree"
    heightM: float = Field(gt=0, le=100)
    crownWidthM: float = Field(gt=0, le=100)
    current: dict | None = None  # the user's tree already proposed here, if any


@app.post("/api/tree", dependencies=signed_in)
async def tree(request: TreeRequest) -> dict:
    """Turn a description of a tree ("a Japanese maple in autumn") into a recipe for the tree
    generator (src/trees/tree-builder.js). "tree" is null when the description isn't a tree the
    generator can make; the app then looks for a model instead."""
    if request.current is not None and len(json.dumps(request.current)) > 2000:
        raise HTTPException(422, "Tree recipe too large")
    plan = await llm_router.plan_tree(
        request.prompt, request.replacing, request.heightM, request.crownWidthM, request.current)
    if plan is None:
        raise HTTPException(503, "Describing trees needs the Anthropic key.")
    if not plan.buildable:
        return {"tree": None, "summary": plan.summary}
    recipe = plan.model_dump(exclude={"buildable", "summary"})
    return {"tree": recipe, "summary": plan.summary}


@app.get("/api/health")
def health() -> dict:
    """For checking that the server is up (no sign-in needed)."""
    return {"ok": True}


@app.get("/api/supabase-config")
def supabase_config() -> dict:
    """Connection details for the shared object store, read from the secrets folder so they
    are never committed. The publishable key is safe in browsers (row-level security)."""
    try:
        return supabase_project.public_config()
    except RuntimeError as err:
        raise HTTPException(503, str(err)) from err


@app.get("/api/jobs/{job_id}", dependencies=signed_in)
async def job(job_id: UUID) -> dict:
    """Report a generation job's progress; once it succeeds, includes the model's URL."""
    return await tripo.check(str(job_id))
