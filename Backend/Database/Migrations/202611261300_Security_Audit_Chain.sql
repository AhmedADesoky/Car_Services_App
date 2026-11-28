-- Keep the company audit log append-only for the runtime and the head consistent with the append transaction.
CREATE FUNCTION app.validate_platform_audit_append() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
DECLARE head record;
BEGIN
  SELECT last_seq, last_hash INTO head FROM app.platform_audit_head WHERE id = 1 FOR UPDATE;
  IF NOT FOUND OR NEW.seq <> head.last_seq + 1 OR NEW.prev_hash <> head.last_hash
     OR NEW.hash !~ '^[0-9a-f]{64}$' OR NEW.hash_version <> 2 THEN
    RAISE EXCEPTION 'Invalid company audit append' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION app.validate_platform_audit_head() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.last_seq <> OLD.last_seq + 1 OR NOT EXISTS (
    SELECT 1 FROM app.platform_audit_logs log
     WHERE log.seq = NEW.last_seq AND log.prev_hash = OLD.last_hash AND log.hash = NEW.last_hash
  ) THEN
    RAISE EXCEPTION 'Invalid company audit head advance' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION app.require_platform_audit_head_advance() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.platform_audit_head WHERE id = 1 AND last_seq >= NEW.seq) THEN
    RAISE EXCEPTION 'Company audit append did not advance its head' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER platform_audit_validate_append BEFORE INSERT ON app.platform_audit_logs
  FOR EACH ROW EXECUTE FUNCTION app.validate_platform_audit_append();
CREATE TRIGGER platform_audit_validate_head BEFORE UPDATE ON app.platform_audit_head
  FOR EACH ROW EXECUTE FUNCTION app.validate_platform_audit_head();
CREATE CONSTRAINT TRIGGER platform_audit_require_head AFTER INSERT ON app.platform_audit_logs
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.require_platform_audit_head_advance();

REVOKE ALL ON FUNCTION app.validate_platform_audit_append(), app.validate_platform_audit_head(),
  app.require_platform_audit_head_advance() FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
