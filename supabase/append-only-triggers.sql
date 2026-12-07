-- HealthOS — append-only triggers (audit_events + task_events).
-- Application code must NEVER update or delete these rows: undo writes a
-- REVERSAL line, never deletes the original. The trigger is the backstop
-- so history cannot be rewritten even by accident (OneDocket pattern).
-- This file's statements are appended to the initial Prisma migration so
-- every database gets them from `prisma migrate deploy`.

CREATE OR REPLACE FUNCTION healthos_reject_history_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'append-only table %: % is not allowed', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_events_append_only ON audit_events;
CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION healthos_reject_history_mutation();

DROP TRIGGER IF EXISTS task_events_append_only ON task_events;
CREATE TRIGGER task_events_append_only
  BEFORE UPDATE OR DELETE ON task_events
  FOR EACH ROW EXECUTE FUNCTION healthos_reject_history_mutation();
