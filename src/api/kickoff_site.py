"""One public replay release; the original broadcast and local API stay separate."""

from pathlib import Path

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from src.api.routes import analysis

SITE = "panna.sportwarren.com"
WEB = Path("/web")
app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=[SITE, "127.0.0.1"])
app.mount(
    "/kickoff-assets/_next/static",
    StaticFiles(directory=WEB / "_next/static", check_dir=False),
)
app.include_router(
    analysis.router, prefix="/kickoff-api", dependencies=[Depends(analysis.check_origin)]
)


@app.middleware("http")
async def public_origin(request: Request, call_next):
    if request.method == "POST" and request.headers.get("origin") != f"https://{SITE}":
        return JSONResponse({"detail": "Open the Panna replay to run a check."}, status_code=403)
    response = await call_next(request)
    if request.url.path.startswith("/kickoff-api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/investigate")
@app.get("/futures")
def page(request: Request):
    name = "investigate" if request.url.path == "/investigate" else "futures"
    return FileResponse(WEB / f"{name}.html", headers={"Cache-Control": "no-cache"})


@app.get("/statsbomb-open-data.png")
def logo():
    return FileResponse(WEB / "statsbomb-open-data.png")
