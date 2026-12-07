-- HealthOS hosted pre/post-seed check (Dec 7 fix round).
-- Run against the hosted DB through the pooler tunnel (see
-- HOSTED-SEED-RUNBOOK.md). Read-only: counts + names + the UAT task.
-- Usage:
--   PGPASSWORD='<password>' psql 'postgresql://postgres.nprxyqkndjjfpjcthbed@127.0.0.1:5433/postgres?sslmode=require' \
--     -v ON_ERROR_STOP=1 -f scripts/hosted-check.sql
\pset footer off
SELECT '--- users (name, email) ---' AS section;
SELECT name, email FROM users ORDER BY email;
SELECT '--- counts ---' AS section;
SELECT 'organizations', count(*) FROM organizations
UNION ALL SELECT 'facilities', count(*) FROM facilities
UNION ALL SELECT 'users', count(*) FROM users
UNION ALL SELECT 'roles', count(*) FROM roles
UNION ALL SELECT 'tasks', count(*) FROM tasks
UNION ALL SELECT 'task_events', count(*) FROM task_events
UNION ALL SELECT 'notifications', count(*) FROM notifications
UNION ALL SELECT 'workflow_templates', count(*) FROM workflow_templates
UNION ALL SELECT 'workflow_instances', count(*) FROM workflow_instances
UNION ALL SELECT 'communication_events', count(*) FROM communication_events
UNION ALL SELECT 'documents', count(*) FROM documents
UNION ALL SELECT 'ai_processing_jobs', count(*) FROM ai_processing_jobs;
SELECT '--- tasks (title, status) ---' AS section;
SELECT title, status FROM tasks ORDER BY title;
SELECT '--- vaccine-fridge task audit events (fix 5) ---' AS section;
SELECT action, "createdAt" FROM audit_events
WHERE "entityType" = 'Task' AND "entityId" = '10000000-0000-0000-0000-000000000005'
ORDER BY "createdAt";
SELECT '--- workflow instances ---' AS section;
SELECT wi.status, wi."currentStep", wt.name AS template
FROM workflow_instances wi JOIN workflow_templates wt ON wt.id = wi."templateId";
