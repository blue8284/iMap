"""iMap v2 FastAPI application entrypoint."""
from contextlib import asynccontextmanager

from fastapi import FastAPI

from .routers import auth, collections, friends, layers, places, profile_origins, tags, trips
from .seed import seed_initial_data


@asynccontextmanager
async def lifespan(_app: FastAPI):
    seed_initial_data()
    yield


app = FastAPI(title="iMap API", version="2.0.0", lifespan=lifespan)


@app.middleware("http")
async def no_cache_api(request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "private, no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.get("/api/health")
def health():
    return {"status": "ok", "service": "imap-api", "version": "2.0.0"}


app.include_router(auth.router)
app.include_router(places.router)
app.include_router(tags.router)
app.include_router(layers.router)
app.include_router(friends.router)
app.include_router(trips.router)
app.include_router(collections.router)
app.include_router(profile_origins.router)
