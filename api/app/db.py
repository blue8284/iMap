"""PostgreSQL connection helper and row dictionary mappers."""
from contextlib import contextmanager
import psycopg2
import psycopg2.extras

from . import config

psycopg2.extras.register_uuid()


def open_connection():
    """Create a new psycopg2 connection to the shared PostgreSQL instance."""
    return psycopg2.connect(
        host=config.POSTGRES_HOST,
        port=config.POSTGRES_PORT,
        dbname=config.POSTGRES_DB,
        user=config.POSTGRES_USER,
        password=config.POSTGRES_PASSWORD,
    )


@contextmanager
def get_db():
    """Yield an active DB connection that commits on exit and rolls back on error."""
    conn = open_connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def dict_rows(cur) -> list[dict]:
    """Convert all fetched cursor rows into plain dictionaries."""
    if not cur.description:
        return []
    cols = [d.name for d in cur.description]
    return [dict(zip(cols, row)) for row in cur.fetchall()]


def dict_one(cur) -> dict | None:
    """Convert the next fetched cursor row into a dictionary, or None."""
    if not cur.description:
        return None
    row = cur.fetchone()
    if row is None:
        return None
    cols = [d.name for d in cur.description]
    return dict(zip(cols, row))
