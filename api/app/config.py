"""Application configuration loaded from environment variables."""
import os


POSTGRES_HOST = os.getenv("POSTGRES_HOST", "postgres")
POSTGRES_PORT = int(os.getenv("POSTGRES_PORT", "5432"))
POSTGRES_DB = os.getenv("POSTGRES_DB", "main")
POSTGRES_USER = os.getenv("POSTGRES_USER", "admin")
POSTGRES_PASSWORD = os.getenv("POSTGRES_PASSWORD", "")

COOKIE_NAME = os.getenv("COOKIE_NAME", "imap_sid")
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "false").lower() == "true"
SESSION_DAYS = int(os.getenv("SESSION_DAYS", "30"))

SEED_ADMIN_PASSCODE = os.getenv("SEED_ADMIN_PASSCODE", "admin123")
SEED_GUEST1_PASSCODE = os.getenv("SEED_GUEST1_PASSCODE", "guest123")
SEED_GUEST2_PASSCODE = os.getenv("SEED_GUEST2_PASSCODE", "guest123")

# Set an operator-approved OSRM driving endpoint after verifying road coverage and quotas.
OSRM_BASE_URL = os.getenv("OSRM_BASE_URL", "").rstrip("/")
OSRM_ALLOW_PRIVATE_ORIGINS = os.getenv("OSRM_ALLOW_PRIVATE_ORIGINS", "false").lower() == "true"
