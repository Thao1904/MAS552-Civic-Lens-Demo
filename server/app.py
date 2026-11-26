"""Civic Lens backend. Holds the API keys so the static front end never sees them.

Run from the repo folder:  npm run api
"""

import logging
import re
from uuid import UUID

import anthropic
import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

import llm_router
import polypizza
import supabase_project
import tripo

app = FastAPI(title="Civic Lens API")

# The deployed front end (GitHub Pages) lives on a different origin than this server
app.add_middleware(
    CORSMiddleware, allow_origins=["*"], allow_methods=["GET", "POST"], allow_headers=["*"]
)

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


@app.post("/api/resolve")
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


@app.post("/api/edit")
async def edit(request: EditRequest) -> dict:
    """Turn a description of a change to a building ("brick red, 3 floors taller") into its new
    colour and height. "color" is a #rrggbb colour, or null for the building's own colour, and
    is left out when the colour stays; "heightM" is null when the height stays."""
    plan = await llm_router.plan_edit(request.prompt, request.heightM, request.builtHeightM, request.color)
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
    return body


@app.get("/api/supabase-config")
def supabase_config() -> dict:
    """Connection details for the shared object store, read from the secrets folder so they
    are never committed. The publishable key is safe in browsers (row-level security)."""
    try:
        return supabase_project.public_config()
    except RuntimeError as err:
        raise HTTPException(503, str(err)) from err


@app.get("/api/jobs/{job_id}")
async def job(job_id: UUID) -> dict:
    """Report a generation job's progress; once it succeeds, includes the model's URL."""
    return await tripo.check(str(job_id))
