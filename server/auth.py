"""Only signed-in users of the app can use the endpoints that cost money (Claude, Tripo).

The front end sends the user's Supabase access token as `Authorization: Bearer <token>`
(src/api.js). Supabase checks it; a token that passed is remembered for a few minutes, so a
burst of calls (polling a generation job) doesn't ask Supabase every time.
"""

import time

import httpx
from fastapi import HTTPException, Request

import supabase_project

TRUSTED_FOR_S = 300   # how long a checked token is trusted without asking Supabase again
_MAX_REMEMBERED = 500

_checked: dict[str, float] = {}  # token → when it stops being trusted


async def require_user(request: Request) -> None:
    """FastAPI dependency: 401 unless the request carries a valid Supabase access token."""
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(401, "Sign in first")

    now = time.monotonic()
    if _checked.get(token, 0) > now:
        return

    config = supabase_project.public_config()
    async with httpx.AsyncClient(timeout=10) as client:
        response = await client.get(
            f"{config['url']}/auth/v1/user",
            headers={"apikey": config["publishableKey"], "Authorization": f"Bearer {token}"},
        )
    if response.status_code != 200:
        raise HTTPException(401, "Your session has expired. Reload the page to sign in again.")

    if len(_checked) >= _MAX_REMEMBERED:
        for stale in [t for t, until in _checked.items() if until <= now] or list(_checked)[:100]:
            _checked.pop(stale, None)
    _checked[token] = now + TRUSTED_FOR_S
