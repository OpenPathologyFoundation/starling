-- The database role that imports StrixQC focus maps. Run once per database, after migration V14, as an administrator:
--
--   psql -d starling_auth -f auth-system/db-roles/focus_map_importer.sql
--
-- It is not a migration, because roles belong to the whole database server and creating one needs more rights than the
-- service should have. The role can find slides and add maps. It cannot change or delete anything, and it cannot read
-- cases or patients. It cannot sign in until an administrator gives it a password (\password focus_map_importer in psql).

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'focus_map_importer') THEN
        CREATE ROLE focus_map_importer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
END
$$;

GRANT USAGE ON SCHEMA wsi, wsi_edu TO focus_map_importer;
GRANT SELECT (id, slide_id, relative_path) ON wsi.slides, wsi_edu.slides TO focus_map_importer;
GRANT SELECT, INSERT ON wsi.slide_focus_maps, wsi_edu.slide_focus_maps TO focus_map_importer;
