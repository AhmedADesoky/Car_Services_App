-- 202612111000_Station_Logo.sql - each station can show its own logo (sign-in screen, receipts later).
-- The file lives in the private station bucket at tenants/<id>/branding/; app.tenants.logo_uri holds only that path.
-- The station API role still cannot UPDATE app.tenants: the owner goes through set_station_logo(), which only ever
-- touches the station in the current tenant context and only accepts a path inside that station's branding folder.
ALTER TABLE app.tenants ADD COLUMN IF NOT EXISTS logo_updated_at timestamptz;
GRANT SELECT (logo_updated_at) ON app.tenants TO app_rw;
GRANT SELECT (logo_uri, logo_updated_at), UPDATE (logo_uri, logo_updated_at) ON app.tenants TO platform_rw;

CREATE OR REPLACE FUNCTION app.set_station_logo(p_path text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, extensions, pg_temp AS $$
DECLARE
  tid uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  old text;
BEGIN
  IF tid IS NULL THEN RAISE EXCEPTION 'set_station_logo: no tenant context'; END IF;
  IF p_path IS NOT NULL AND p_path NOT LIKE 'tenants/' || tid::text || '/branding/logo-%' THEN
    RAISE EXCEPTION 'set_station_logo: path outside this station';
  END IF;
  SELECT logo_uri INTO old FROM app.tenants WHERE id = tid FOR UPDATE;
  UPDATE app.tenants SET logo_uri = p_path, logo_updated_at = now() WHERE id = tid;
  RETURN old;
END $$;
REVOKE ALL ON FUNCTION app.set_station_logo(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_station_logo(text) TO app_rw;
