CREATE TRIGGER apps_d1_hosted_sites_changed_insert AFTER INSERT ON hosted_sites
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'hosted_sites' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'hosted_sites', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'hosted_sites' AND row_key = json_array(NEW.id));
END;

DROP TRIGGER apps_d1_hosted_sites_reverse_insert;

CREATE TRIGGER apps_d1_hosted_sites_changed_update AFTER UPDATE ON hosted_sites
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'hosted_sites' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'hosted_sites', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'hosted_sites' AND row_key = json_array(NEW.id));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'hosted_sites' AND row_key = json_array(OLD.id)
    AND (OLD.id IS NOT NEW.id) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'hosted_sites', json_array(OLD.id)
    WHERE (OLD.id IS NOT NEW.id) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'hosted_sites' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_hosted_sites_reverse_update;

CREATE TRIGGER apps_d1_hosted_sites_changed_delete AFTER DELETE ON hosted_sites
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'hosted_sites' AND row_key = json_array(OLD.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'hosted_sites', json_array(OLD.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'hosted_sites' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_hosted_sites_reverse_delete;

CREATE TRIGGER apps_d1_site_deployments_changed_insert AFTER INSERT ON site_deployments
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_deployments' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_deployments', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_deployments' AND row_key = json_array(NEW.id));
END;

DROP TRIGGER apps_d1_site_deployments_reverse_insert;

CREATE TRIGGER apps_d1_site_deployments_changed_update AFTER UPDATE ON site_deployments
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_deployments' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_deployments', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_deployments' AND row_key = json_array(NEW.id));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_deployments' AND row_key = json_array(OLD.id)
    AND (OLD.id IS NOT NEW.id) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_deployments', json_array(OLD.id)
    WHERE (OLD.id IS NOT NEW.id) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_deployments' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_site_deployments_reverse_update;

CREATE TRIGGER apps_d1_site_deployments_changed_delete AFTER DELETE ON site_deployments
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_deployments' AND row_key = json_array(OLD.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_deployments', json_array(OLD.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_deployments' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_site_deployments_reverse_delete;

CREATE TRIGGER apps_d1_site_upload_files_changed_insert AFTER INSERT ON site_upload_files
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_upload_files' AND row_key = json_array(NEW.deployment_id, NEW.path)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_upload_files', json_array(NEW.deployment_id, NEW.path)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_upload_files' AND row_key = json_array(NEW.deployment_id, NEW.path));
END;

DROP TRIGGER apps_d1_site_upload_files_reverse_insert;

CREATE TRIGGER apps_d1_site_upload_files_changed_update AFTER UPDATE ON site_upload_files
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_upload_files' AND row_key = json_array(NEW.deployment_id, NEW.path)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_upload_files', json_array(NEW.deployment_id, NEW.path)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_upload_files' AND row_key = json_array(NEW.deployment_id, NEW.path));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_upload_files' AND row_key = json_array(OLD.deployment_id, OLD.path)
    AND (OLD.deployment_id IS NOT NEW.deployment_id OR OLD.path IS NOT NEW.path) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_upload_files', json_array(OLD.deployment_id, OLD.path)
    WHERE (OLD.deployment_id IS NOT NEW.deployment_id OR OLD.path IS NOT NEW.path) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_upload_files' AND row_key = json_array(OLD.deployment_id, OLD.path));
END;

DROP TRIGGER apps_d1_site_upload_files_reverse_update;

CREATE TRIGGER apps_d1_site_upload_files_changed_delete AFTER DELETE ON site_upload_files
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_upload_files' AND row_key = json_array(OLD.deployment_id, OLD.path)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_upload_files', json_array(OLD.deployment_id, OLD.path)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_upload_files' AND row_key = json_array(OLD.deployment_id, OLD.path));
END;

DROP TRIGGER apps_d1_site_upload_files_reverse_delete;

CREATE TRIGGER apps_d1_site_audit_log_changed_insert AFTER INSERT ON site_audit_log
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_audit_log' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_audit_log', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_audit_log' AND row_key = json_array(NEW.id));
END;

DROP TRIGGER apps_d1_site_audit_log_reverse_insert;

CREATE TRIGGER apps_d1_site_audit_log_changed_update AFTER UPDATE ON site_audit_log
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_audit_log' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_audit_log', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_audit_log' AND row_key = json_array(NEW.id));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_audit_log' AND row_key = json_array(OLD.id)
    AND (OLD.id IS NOT NEW.id) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_audit_log', json_array(OLD.id)
    WHERE (OLD.id IS NOT NEW.id) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_audit_log' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_site_audit_log_reverse_update;

CREATE TRIGGER apps_d1_site_audit_log_changed_delete AFTER DELETE ON site_audit_log
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_audit_log' AND row_key = json_array(OLD.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_audit_log', json_array(OLD.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_audit_log' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_site_audit_log_reverse_delete;

CREATE TRIGGER apps_d1_site_creation_events_changed_insert AFTER INSERT ON site_creation_events
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_creation_events' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_creation_events', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_creation_events' AND row_key = json_array(NEW.id));
END;

DROP TRIGGER apps_d1_site_creation_events_reverse_insert;

CREATE TRIGGER apps_d1_site_creation_events_changed_update AFTER UPDATE ON site_creation_events
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_creation_events' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_creation_events', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_creation_events' AND row_key = json_array(NEW.id));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_creation_events' AND row_key = json_array(OLD.id)
    AND (OLD.id IS NOT NEW.id) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_creation_events', json_array(OLD.id)
    WHERE (OLD.id IS NOT NEW.id) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_creation_events' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_site_creation_events_reverse_update;

CREATE TRIGGER apps_d1_site_creation_events_changed_delete AFTER DELETE ON site_creation_events
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_creation_events' AND row_key = json_array(OLD.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_creation_events', json_array(OLD.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_creation_events' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_site_creation_events_reverse_delete;

CREATE TRIGGER apps_d1_site_operation_receipts_changed_insert AFTER INSERT ON site_operation_receipts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_operation_receipts' AND row_key = json_array(NEW.user_id, NEW.idempotency_key)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_operation_receipts', json_array(NEW.user_id, NEW.idempotency_key)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_operation_receipts' AND row_key = json_array(NEW.user_id, NEW.idempotency_key));
END;

DROP TRIGGER apps_d1_site_operation_receipts_reverse_insert;

CREATE TRIGGER apps_d1_site_operation_receipts_changed_update AFTER UPDATE ON site_operation_receipts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_operation_receipts' AND row_key = json_array(NEW.user_id, NEW.idempotency_key)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_operation_receipts', json_array(NEW.user_id, NEW.idempotency_key)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_operation_receipts' AND row_key = json_array(NEW.user_id, NEW.idempotency_key));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_operation_receipts' AND row_key = json_array(OLD.user_id, OLD.idempotency_key)
    AND (OLD.user_id IS NOT NEW.user_id OR OLD.idempotency_key IS NOT NEW.idempotency_key) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_operation_receipts', json_array(OLD.user_id, OLD.idempotency_key)
    WHERE (OLD.user_id IS NOT NEW.user_id OR OLD.idempotency_key IS NOT NEW.idempotency_key) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_operation_receipts' AND row_key = json_array(OLD.user_id, OLD.idempotency_key));
END;

DROP TRIGGER apps_d1_site_operation_receipts_reverse_update;

CREATE TRIGGER apps_d1_site_operation_receipts_changed_delete AFTER DELETE ON site_operation_receipts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_operation_receipts' AND row_key = json_array(OLD.user_id, OLD.idempotency_key)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_operation_receipts', json_array(OLD.user_id, OLD.idempotency_key)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_operation_receipts' AND row_key = json_array(OLD.user_id, OLD.idempotency_key));
END;

DROP TRIGGER apps_d1_site_operation_receipts_reverse_delete;

CREATE TRIGGER apps_d1_site_hostname_reservations_changed_insert AFTER INSERT ON site_hostname_reservations
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_hostname_reservations' AND row_key = json_array(NEW.hostname)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_hostname_reservations', json_array(NEW.hostname)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_hostname_reservations' AND row_key = json_array(NEW.hostname));
END;

DROP TRIGGER apps_d1_site_hostname_reservations_reverse_insert;

CREATE TRIGGER apps_d1_site_hostname_reservations_changed_update AFTER UPDATE ON site_hostname_reservations
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_hostname_reservations' AND row_key = json_array(NEW.hostname)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_hostname_reservations', json_array(NEW.hostname)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_hostname_reservations' AND row_key = json_array(NEW.hostname));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_hostname_reservations' AND row_key = json_array(OLD.hostname)
    AND (OLD.hostname IS NOT NEW.hostname) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_hostname_reservations', json_array(OLD.hostname)
    WHERE (OLD.hostname IS NOT NEW.hostname) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_hostname_reservations' AND row_key = json_array(OLD.hostname));
END;

DROP TRIGGER apps_d1_site_hostname_reservations_reverse_update;

CREATE TRIGGER apps_d1_site_hostname_reservations_changed_delete AFTER DELETE ON site_hostname_reservations
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_hostname_reservations' AND row_key = json_array(OLD.hostname)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_hostname_reservations', json_array(OLD.hostname)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_hostname_reservations' AND row_key = json_array(OLD.hostname));
END;

DROP TRIGGER apps_d1_site_hostname_reservations_reverse_delete;

CREATE TRIGGER apps_d1_site_reports_changed_insert AFTER INSERT ON site_reports
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_reports' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_reports', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_reports' AND row_key = json_array(NEW.id));
END;

DROP TRIGGER apps_d1_site_reports_reverse_insert;

CREATE TRIGGER apps_d1_site_reports_changed_update AFTER UPDATE ON site_reports
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_reports' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_reports', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_reports' AND row_key = json_array(NEW.id));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_reports' AND row_key = json_array(OLD.id)
    AND (OLD.id IS NOT NEW.id) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_reports', json_array(OLD.id)
    WHERE (OLD.id IS NOT NEW.id) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_reports' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_site_reports_reverse_update;

CREATE TRIGGER apps_d1_site_reports_changed_delete AFTER DELETE ON site_reports
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'site_reports' AND row_key = json_array(OLD.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'site_reports', json_array(OLD.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'site_reports' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_site_reports_reverse_delete;

CREATE TRIGGER apps_d1_server_site_limits_changed_insert AFTER INSERT ON server_site_limits
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'server_site_limits' AND row_key = json_array(NEW.server_id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'server_site_limits', json_array(NEW.server_id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'server_site_limits' AND row_key = json_array(NEW.server_id));
END;

DROP TRIGGER apps_d1_server_site_limits_reverse_insert;

CREATE TRIGGER apps_d1_server_site_limits_changed_update AFTER UPDATE ON server_site_limits
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'server_site_limits' AND row_key = json_array(NEW.server_id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'server_site_limits', json_array(NEW.server_id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'server_site_limits' AND row_key = json_array(NEW.server_id));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'server_site_limits' AND row_key = json_array(OLD.server_id)
    AND (OLD.server_id IS NOT NEW.server_id) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'server_site_limits', json_array(OLD.server_id)
    WHERE (OLD.server_id IS NOT NEW.server_id) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'server_site_limits' AND row_key = json_array(OLD.server_id));
END;

DROP TRIGGER apps_d1_server_site_limits_reverse_update;

CREATE TRIGGER apps_d1_server_site_limits_changed_delete AFTER DELETE ON server_site_limits
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'server_site_limits' AND row_key = json_array(OLD.server_id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'server_site_limits', json_array(OLD.server_id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'server_site_limits' AND row_key = json_array(OLD.server_id));
END;

DROP TRIGGER apps_d1_server_site_limits_reverse_delete;

CREATE TRIGGER apps_d1_marketplace_skills_changed_insert AFTER INSERT ON marketplace_skills
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skills' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_skills', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skills' AND row_key = json_array(NEW.id));
END;

DROP TRIGGER apps_d1_marketplace_skills_reverse_insert;

CREATE TRIGGER apps_d1_marketplace_skills_changed_update AFTER UPDATE ON marketplace_skills
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skills' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_skills', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skills' AND row_key = json_array(NEW.id));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skills' AND row_key = json_array(OLD.id)
    AND (OLD.id IS NOT NEW.id) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_skills', json_array(OLD.id)
    WHERE (OLD.id IS NOT NEW.id) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skills' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_marketplace_skills_reverse_update;

CREATE TRIGGER apps_d1_marketplace_skills_changed_delete AFTER DELETE ON marketplace_skills
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skills' AND row_key = json_array(OLD.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_skills', json_array(OLD.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skills' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_marketplace_skills_reverse_delete;

CREATE TRIGGER apps_d1_marketplace_skill_versions_changed_insert AFTER INSERT ON marketplace_skill_versions
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_versions' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_skill_versions', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_versions' AND row_key = json_array(NEW.id));
END;

DROP TRIGGER apps_d1_marketplace_skill_versions_reverse_insert;

CREATE TRIGGER apps_d1_marketplace_skill_versions_changed_update AFTER UPDATE ON marketplace_skill_versions
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_versions' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_skill_versions', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_versions' AND row_key = json_array(NEW.id));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_versions' AND row_key = json_array(OLD.id)
    AND (OLD.id IS NOT NEW.id) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_skill_versions', json_array(OLD.id)
    WHERE (OLD.id IS NOT NEW.id) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_versions' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_marketplace_skill_versions_reverse_update;

CREATE TRIGGER apps_d1_marketplace_skill_versions_changed_delete AFTER DELETE ON marketplace_skill_versions
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_versions' AND row_key = json_array(OLD.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_skill_versions', json_array(OLD.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_versions' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_marketplace_skill_versions_reverse_delete;

CREATE TRIGGER apps_d1_marketplace_skill_install_receipts_changed_insert AFTER INSERT ON marketplace_skill_install_receipts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_install_receipts' AND row_key = json_array(NEW.receipt_id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_skill_install_receipts', json_array(NEW.receipt_id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_install_receipts' AND row_key = json_array(NEW.receipt_id));
END;

DROP TRIGGER apps_d1_marketplace_skill_install_receipts_reverse_insert;

CREATE TRIGGER apps_d1_marketplace_skill_install_receipts_changed_update AFTER UPDATE ON marketplace_skill_install_receipts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_install_receipts' AND row_key = json_array(NEW.receipt_id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_skill_install_receipts', json_array(NEW.receipt_id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_install_receipts' AND row_key = json_array(NEW.receipt_id));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_install_receipts' AND row_key = json_array(OLD.receipt_id)
    AND (OLD.receipt_id IS NOT NEW.receipt_id) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_skill_install_receipts', json_array(OLD.receipt_id)
    WHERE (OLD.receipt_id IS NOT NEW.receipt_id) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_install_receipts' AND row_key = json_array(OLD.receipt_id));
END;

DROP TRIGGER apps_d1_marketplace_skill_install_receipts_reverse_update;

CREATE TRIGGER apps_d1_marketplace_skill_install_receipts_changed_delete AFTER DELETE ON marketplace_skill_install_receipts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_install_receipts' AND row_key = json_array(OLD.receipt_id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_skill_install_receipts', json_array(OLD.receipt_id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_skill_install_receipts' AND row_key = json_array(OLD.receipt_id));
END;

DROP TRIGGER apps_d1_marketplace_skill_install_receipts_reverse_delete;

CREATE TRIGGER apps_d1_marketplace_agents_changed_insert AFTER INSERT ON marketplace_agents
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agents' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_agents', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agents' AND row_key = json_array(NEW.id));
END;

DROP TRIGGER apps_d1_marketplace_agents_reverse_insert;

CREATE TRIGGER apps_d1_marketplace_agents_changed_update AFTER UPDATE ON marketplace_agents
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agents' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_agents', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agents' AND row_key = json_array(NEW.id));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agents' AND row_key = json_array(OLD.id)
    AND (OLD.id IS NOT NEW.id) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_agents', json_array(OLD.id)
    WHERE (OLD.id IS NOT NEW.id) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agents' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_marketplace_agents_reverse_update;

CREATE TRIGGER apps_d1_marketplace_agents_changed_delete AFTER DELETE ON marketplace_agents
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agents' AND row_key = json_array(OLD.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_agents', json_array(OLD.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agents' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_marketplace_agents_reverse_delete;

CREATE TRIGGER apps_d1_marketplace_agent_versions_changed_insert AFTER INSERT ON marketplace_agent_versions
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_versions' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_agent_versions', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_versions' AND row_key = json_array(NEW.id));
END;

DROP TRIGGER apps_d1_marketplace_agent_versions_reverse_insert;

CREATE TRIGGER apps_d1_marketplace_agent_versions_changed_update AFTER UPDATE ON marketplace_agent_versions
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_versions' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_agent_versions', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_versions' AND row_key = json_array(NEW.id));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_versions' AND row_key = json_array(OLD.id)
    AND (OLD.id IS NOT NEW.id) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_agent_versions', json_array(OLD.id)
    WHERE (OLD.id IS NOT NEW.id) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_versions' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_marketplace_agent_versions_reverse_update;

CREATE TRIGGER apps_d1_marketplace_agent_versions_changed_delete AFTER DELETE ON marketplace_agent_versions
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_versions' AND row_key = json_array(OLD.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_agent_versions', json_array(OLD.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_versions' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_marketplace_agent_versions_reverse_delete;

CREATE TRIGGER apps_d1_marketplace_agent_install_receipts_changed_insert AFTER INSERT ON marketplace_agent_install_receipts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_install_receipts' AND row_key = json_array(NEW.receipt_id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_agent_install_receipts', json_array(NEW.receipt_id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_install_receipts' AND row_key = json_array(NEW.receipt_id));
END;

DROP TRIGGER apps_d1_marketplace_agent_install_receipts_reverse_insert;

CREATE TRIGGER apps_d1_marketplace_agent_install_receipts_changed_update AFTER UPDATE ON marketplace_agent_install_receipts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_install_receipts' AND row_key = json_array(NEW.receipt_id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_agent_install_receipts', json_array(NEW.receipt_id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_install_receipts' AND row_key = json_array(NEW.receipt_id));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_install_receipts' AND row_key = json_array(OLD.receipt_id)
    AND (OLD.receipt_id IS NOT NEW.receipt_id) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_agent_install_receipts', json_array(OLD.receipt_id)
    WHERE (OLD.receipt_id IS NOT NEW.receipt_id) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_install_receipts' AND row_key = json_array(OLD.receipt_id));
END;

DROP TRIGGER apps_d1_marketplace_agent_install_receipts_reverse_update;

CREATE TRIGGER apps_d1_marketplace_agent_install_receipts_changed_delete AFTER DELETE ON marketplace_agent_install_receipts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_install_receipts' AND row_key = json_array(OLD.receipt_id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'marketplace_agent_install_receipts', json_array(OLD.receipt_id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'marketplace_agent_install_receipts' AND row_key = json_array(OLD.receipt_id));
END;

DROP TRIGGER apps_d1_marketplace_agent_install_receipts_reverse_delete;

CREATE TRIGGER apps_d1_agent_templates_changed_insert AFTER INSERT ON agent_templates
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'agent_templates' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'agent_templates', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'agent_templates' AND row_key = json_array(NEW.id));
END;

DROP TRIGGER apps_d1_agent_templates_reverse_insert;

CREATE TRIGGER apps_d1_agent_templates_changed_update AFTER UPDATE ON agent_templates
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'agent_templates' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'agent_templates', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'agent_templates' AND row_key = json_array(NEW.id));
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'agent_templates' AND row_key = json_array(OLD.id)
    AND (OLD.id IS NOT NEW.id) AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'agent_templates', json_array(OLD.id)
    WHERE (OLD.id IS NOT NEW.id) AND NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'agent_templates' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_agent_templates_reverse_update;

CREATE TRIGGER apps_d1_agent_templates_changed_delete AFTER DELETE ON agent_templates
WHEN (SELECT reverse = 1 AND bypass = 0 FROM apps_d1_state WHERE id = 1)
BEGIN
  DELETE FROM apps_d1_reverse_changes WHERE table_name = 'agent_templates' AND row_key = json_array(OLD.id)
    AND (SELECT lease_owner IS NOT NULL FROM apps_d1_state WHERE id = 1);
  INSERT INTO apps_d1_reverse_changes (table_name, row_key) SELECT 'agent_templates', json_array(OLD.id)
    WHERE NOT EXISTS (SELECT 1 FROM apps_d1_reverse_changes WHERE table_name = 'agent_templates' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER apps_d1_agent_templates_reverse_delete;
