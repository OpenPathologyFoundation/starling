-- Focus maps of slides, measured by StrixQC.
--
-- A map is stored exactly as StrixQC wrote it. The column is json and not jsonb: json keeps the text as it is,
-- so the checksum of the map can be checked against the stored row at any time. Scores are calculated from the map
-- when they are asked for and are not stored.
--
-- A row belongs to one slide file, named by its SHA-256. If the file is replaced, its old maps no longer match and
-- are not shown. Rows are added and never changed: a new measurement is a new row.
-- Maps are deleted with their slide, like its annotations: they can be measured again from the file.

CREATE FUNCTION wsi.refuse_focus_map_update() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'A stored focus map is never changed; add the new measurement as a new row'
        USING ERRCODE = 'restrict_violation';
END
$$;

CREATE TABLE wsi.slide_focus_maps (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slide_id             uuid         NOT NULL,
    slide_sha256         varchar(64)  NOT NULL,
    slide_file_bytes     bigint       NOT NULL,
    map_sha256           varchar(64)  NOT NULL,
    format_version       integer      NOT NULL,
    strixqc_version      varchar(32)  NOT NULL,
    method_fingerprint   varchar(64)  NOT NULL,
    step_px              integer      NOT NULL,
    map                  json         NOT NULL,
    imported_at          timestamptz  NOT NULL DEFAULT now(),
    imported_by          varchar(128) NOT NULL DEFAULT session_user,

    CONSTRAINT fk_wsi_focus_maps_slide
        FOREIGN KEY (slide_id) REFERENCES wsi.slides(id) ON DELETE CASCADE,

    CONSTRAINT uq_wsi_focus_maps_slide_map
        UNIQUE (slide_id, map_sha256),

    CONSTRAINT ck_wsi_focus_maps_slide_sha256
        CHECK (slide_sha256 ~ '^[0-9a-f]{64}$'),

    -- The checksum is that of the stored text, so a map that was altered on the way in is refused.
    CONSTRAINT ck_wsi_focus_maps_map_sha256
        CHECK (map_sha256 = encode(sha256(convert_to(map::text, 'UTF8')), 'hex')),

    -- The columns that a map is chosen by repeat values of the map, and must agree with it.
    -- IS TRUE: a value missing from the map gives NULL, which a CHECK would otherwise accept.
    CONSTRAINT ck_wsi_focus_maps_agrees
        CHECK ((map->>'format' = 'strixqc-focusmap'
            AND map->>'version' = format_version::text
            AND map->'slide'->>'sha256' = slide_sha256
            AND map->'slide'->>'file_bytes' = slide_file_bytes::text
            AND map->'method'->>'strixqc' = strixqc_version
            AND map->'method'->>'fingerprint' = method_fingerprint
            AND map->'grid'->>'step_px' = step_px::text) IS TRUE)
);

CREATE TRIGGER tr_wsi_focus_maps_no_update
    BEFORE UPDATE ON wsi.slide_focus_maps
    FOR EACH ROW EXECUTE FUNCTION wsi.refuse_focus_map_update();

CREATE TABLE wsi_edu.slide_focus_maps (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slide_id             uuid         NOT NULL,
    slide_sha256         varchar(64)  NOT NULL,
    slide_file_bytes     bigint       NOT NULL,
    map_sha256           varchar(64)  NOT NULL,
    format_version       integer      NOT NULL,
    strixqc_version      varchar(32)  NOT NULL,
    method_fingerprint   varchar(64)  NOT NULL,
    step_px              integer      NOT NULL,
    map                  json         NOT NULL,
    imported_at          timestamptz  NOT NULL DEFAULT now(),
    imported_by          varchar(128) NOT NULL DEFAULT session_user,

    CONSTRAINT fk_wsi_edu_focus_maps_slide
        FOREIGN KEY (slide_id) REFERENCES wsi_edu.slides(id) ON DELETE CASCADE,

    CONSTRAINT uq_wsi_edu_focus_maps_slide_map
        UNIQUE (slide_id, map_sha256),

    CONSTRAINT ck_wsi_edu_focus_maps_slide_sha256
        CHECK (slide_sha256 ~ '^[0-9a-f]{64}$'),

    -- The checksum is that of the stored text, so a map that was altered on the way in is refused.
    CONSTRAINT ck_wsi_edu_focus_maps_map_sha256
        CHECK (map_sha256 = encode(sha256(convert_to(map::text, 'UTF8')), 'hex')),

    -- The columns that a map is chosen by repeat values of the map, and must agree with it.
    -- IS TRUE: a value missing from the map gives NULL, which a CHECK would otherwise accept.
    CONSTRAINT ck_wsi_edu_focus_maps_agrees
        CHECK ((map->>'format' = 'strixqc-focusmap'
            AND map->>'version' = format_version::text
            AND map->'slide'->>'sha256' = slide_sha256
            AND map->'slide'->>'file_bytes' = slide_file_bytes::text
            AND map->'method'->>'strixqc' = strixqc_version
            AND map->'method'->>'fingerprint' = method_fingerprint
            AND map->'grid'->>'step_px' = step_px::text) IS TRUE)
);

CREATE TRIGGER tr_wsi_edu_focus_maps_no_update
    BEFORE UPDATE ON wsi_edu.slide_focus_maps
    FOR EACH ROW EXECUTE FUNCTION wsi.refuse_focus_map_update();
