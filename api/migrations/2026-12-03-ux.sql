\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE IF NOT EXISTS imap.ux_migrations (name text PRIMARY KEY);
ALTER TABLE imap.places ADD COLUMN IF NOT EXISTS reference_price jsonb;
ALTER TABLE imap.trip_members ADD COLUMN IF NOT EXISTS attending boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS origin_for_participants boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS origin_manual_minutes integer CHECK (origin_manual_minutes BETWEEN 0 AND 1440);

CREATE TABLE IF NOT EXISTS imap.collections (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES imap.users(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS imap.collection_places (
    collection_id uuid NOT NULL REFERENCES imap.collections(id) ON DELETE CASCADE,
    place_id uuid NOT NULL REFERENCES imap.places(id) ON DELETE CASCADE,
    position integer NOT NULL,
    PRIMARY KEY (collection_id, place_id)
);
CREATE TABLE IF NOT EXISTS imap.collection_viewers (
    collection_id uuid NOT NULL REFERENCES imap.collections(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES imap.users(id) ON DELETE CASCADE,
    PRIMARY KEY (collection_id, user_id)
);
CREATE INDEX IF NOT EXISTS collections_owner_idx ON imap.collections(owner_id);
CREATE INDEX IF NOT EXISTS collection_viewers_user_idx ON imap.collection_viewers(user_id);

CREATE TABLE IF NOT EXISTS imap.profile_origins (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES imap.users(id) ON DELETE CASCADE,
    label text NOT NULL,
    lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
    is_default boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX IF NOT EXISTS profile_origins_default_idx ON imap.profile_origins(owner_id) WHERE is_default;
CREATE TABLE IF NOT EXISTS imap.profile_origin_grants (
    origin_id uuid NOT NULL REFERENCES imap.profile_origins(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES imap.users(id) ON DELETE CASCADE,
    PRIMARY KEY (origin_id, user_id)
);
ALTER TABLE imap.trip_members ADD COLUMN IF NOT EXISTS profile_origin_id uuid
    REFERENCES imap.profile_origins(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS imap.trip_days (
    trip_id uuid NOT NULL REFERENCES imap.trips(id) ON DELETE CASCADE,
    day_number integer NOT NULL CHECK (day_number BETWEEN 1 AND 60),
    name text NOT NULL DEFAULT '',
    local_date date,
    timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    meeting_time time,
    meeting_origin_id uuid REFERENCES imap.trip_origins(id) ON DELETE SET NULL,
    together boolean NOT NULL DEFAULT false,
    participant_ids uuid[],
    extra_costs jsonb NOT NULL DEFAULT '[]',
    PRIMARY KEY (trip_id, day_number)
);
ALTER TABLE imap.trip_origins ADD COLUMN IF NOT EXISTS place_id uuid REFERENCES imap.places(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS added_by uuid REFERENCES imap.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS pickup_people integer NOT NULL DEFAULT 0 CHECK (pickup_people BETWEEN 0 AND 1000);
ALTER TABLE imap.trip_days ADD COLUMN IF NOT EXISTS participant_ids uuid[],
    ADD COLUMN IF NOT EXISTS extra_costs jsonb NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS imap.trip_routes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    trip_id uuid NOT NULL,
    day_number integer NOT NULL,
    position integer NOT NULL,
    name text NOT NULL,
    departure_time time,
    wait_minutes integer NOT NULL DEFAULT 0 CHECK (wait_minutes BETWEEN 0 AND 1440),
    connect_previous boolean NOT NULL DEFAULT false,
    UNIQUE (trip_id, day_number, position),
    UNIQUE (id, trip_id, day_number),
    FOREIGN KEY (trip_id, day_number) REFERENCES imap.trip_days ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS imap.trip_day_origins (
    trip_id uuid NOT NULL,
    day_number integer NOT NULL,
    user_id uuid NOT NULL,
    label text,
    lat double precision CHECK (lat BETWEEN -90 AND 90),
    lng double precision CHECK (lng BETWEEN -180 AND 180),
    for_participants boolean NOT NULL DEFAULT false,
    manual_minutes integer CHECK (manual_minutes BETWEEN 0 AND 1440),
    profile_origin_id uuid REFERENCES imap.profile_origins(id) ON DELETE SET NULL,
    PRIMARY KEY (trip_id, day_number, user_id),
    FOREIGN KEY (trip_id, day_number) REFERENCES imap.trip_days ON DELETE CASCADE,
    FOREIGN KEY (trip_id, user_id) REFERENCES imap.trip_members ON DELETE CASCADE
);

ALTER TABLE imap.trip_day_origins ADD COLUMN IF NOT EXISTS manual_minutes integer CHECK (manual_minutes BETWEEN 0 AND 1440);

ALTER TABLE imap.trip_stops ADD COLUMN IF NOT EXISTS route_id uuid,
    ADD COLUMN IF NOT EXISTS stay_minutes integer NOT NULL DEFAULT 0 CHECK (stay_minutes BETWEEN 0 AND 1440),
    ADD COLUMN IF NOT EXISTS manual_minutes integer CHECK (manual_minutes BETWEEN 0 AND 1440),
    ADD COLUMN IF NOT EXISTS participant_count integer CHECK (participant_count BETWEEN 0 AND 1000),
    ADD COLUMN IF NOT EXISTS estimated_price jsonb,
    ADD COLUMN IF NOT EXISTS collection_id uuid;

-- Preserve the legacy IDs and ordering. Refuse the migration if any legacy row
-- cannot be mapped rather than discarding it or changing its day.
INSERT INTO imap.trip_days (trip_id, day_number)
SELECT id, 1 FROM imap.trips
UNION
SELECT trip_id, day_number FROM imap.trip_stops
UNION
SELECT trip_id, day_number FROM imap.trip_origins WHERE day_number IS NOT NULL
ON CONFLICT DO NOTHING;

INSERT INTO imap.trip_routes (trip_id, day_number, position, name)
SELECT trip_id, day_number, 1, 'Tuyến 1' FROM imap.trip_days
ON CONFLICT DO NOTHING;

UPDATE imap.trip_stops s
SET route_id = r.id
FROM imap.trip_routes r
WHERE s.route_id IS NULL AND r.trip_id = s.trip_id AND r.day_number = s.day_number AND r.position = 1;

ALTER TABLE imap.trip_stops ALTER COLUMN route_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS trip_stops_route_order_idx ON imap.trip_stops(route_id, sort_order);

DO $$
DECLARE
    old_constraint record;
    old_index record;
BEGIN
    IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'imap.trip_stops'::regclass AND conname = 'trip_stops_route_fk') THEN
        ALTER TABLE imap.trip_stops ADD CONSTRAINT trip_stops_route_fk
            FOREIGN KEY (route_id, trip_id, day_number) REFERENCES imap.trip_routes(id, trip_id, day_number) ON DELETE CASCADE;
    END IF;

    -- The deployed constraint/index name is external to the application repo.
    FOR old_constraint IN
        SELECT c.conname FROM pg_constraint c
        WHERE c.conrelid = 'imap.trip_stops'::regclass AND c.contype = 'u'
          AND (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
               WHERE a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)) = ARRAY['place_id', 'trip_id']
    LOOP
        EXECUTE format('ALTER TABLE imap.trip_stops DROP CONSTRAINT %I', old_constraint.conname);
    END LOOP;
    FOR old_index IN
        SELECT i.indexrelid::regclass AS name FROM pg_index i
        WHERE i.indrelid = 'imap.trip_stops'::regclass AND i.indisunique AND NOT i.indisprimary
          AND i.indnkeyatts = 2 AND i.indexprs IS NULL AND i.indpred IS NULL
          AND (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
               WHERE a.attrelid = i.indrelid AND a.attnum IN (i.indkey[0], i.indkey[1])) = ARRAY['place_id', 'trip_id']
    LOOP
        EXECUTE format('DROP INDEX %s', old_index.name);
    END LOOP;
END $$;

UPDATE imap.trip_days d SET local_date = t.start_date::date + (d.day_number - 1)
FROM imap.trips t
WHERE d.trip_id = t.id AND t.start_date IS NOT NULL
  AND NOT EXISTS (SELECT FROM imap.ux_migrations WHERE name = '2026-12-03-ux');

WITH first_run AS (
    INSERT INTO imap.ux_migrations VALUES ('2026-12-03-ux') ON CONFLICT DO NOTHING RETURNING name
)
UPDATE imap.trip_members SET attending = true
WHERE role = 'owner' AND EXISTS (SELECT FROM first_run);

COMMIT;
