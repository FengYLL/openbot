CREATE TRIGGER billing_d1_credit_media_models_changed_insert AFTER INSERT ON credit_media_models
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_models' AND row_key = json_array(NEW.model_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_media_models', json_array(NEW.model_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_models' AND row_key = json_array(NEW.model_id));
END;

DROP TRIGGER billing_d1_credit_media_models_reverse_insert;

CREATE TRIGGER billing_d1_credit_media_models_changed_update AFTER UPDATE ON credit_media_models
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_models' AND row_key = json_array(NEW.model_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_media_models', json_array(NEW.model_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_models' AND row_key = json_array(NEW.model_id));
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_models' AND row_key = json_array(OLD.model_id)
    AND (OLD.model_id IS NOT NEW.model_id) AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_media_models', json_array(OLD.model_id)
    WHERE (OLD.model_id IS NOT NEW.model_id) AND NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_models' AND row_key = json_array(OLD.model_id));
END;

DROP TRIGGER billing_d1_credit_media_models_reverse_update;

CREATE TRIGGER billing_d1_credit_media_models_changed_delete AFTER DELETE ON credit_media_models
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_models' AND row_key = json_array(OLD.model_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_media_models', json_array(OLD.model_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_models' AND row_key = json_array(OLD.model_id));
END;

DROP TRIGGER billing_d1_credit_media_models_reverse_delete;

CREATE TRIGGER billing_d1_credit_media_prices_changed_insert AFTER INSERT ON credit_media_prices
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_prices' AND row_key = json_array(NEW.model_id, NEW.resolution)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_media_prices', json_array(NEW.model_id, NEW.resolution)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_prices' AND row_key = json_array(NEW.model_id, NEW.resolution));
END;

DROP TRIGGER billing_d1_credit_media_prices_reverse_insert;

CREATE TRIGGER billing_d1_credit_media_prices_changed_update AFTER UPDATE ON credit_media_prices
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_prices' AND row_key = json_array(NEW.model_id, NEW.resolution)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_media_prices', json_array(NEW.model_id, NEW.resolution)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_prices' AND row_key = json_array(NEW.model_id, NEW.resolution));
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_prices' AND row_key = json_array(OLD.model_id, OLD.resolution)
    AND (OLD.model_id IS NOT NEW.model_id OR OLD.resolution IS NOT NEW.resolution) AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_media_prices', json_array(OLD.model_id, OLD.resolution)
    WHERE (OLD.model_id IS NOT NEW.model_id OR OLD.resolution IS NOT NEW.resolution) AND NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_prices' AND row_key = json_array(OLD.model_id, OLD.resolution));
END;

DROP TRIGGER billing_d1_credit_media_prices_reverse_update;

CREATE TRIGGER billing_d1_credit_media_prices_changed_delete AFTER DELETE ON credit_media_prices
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_prices' AND row_key = json_array(OLD.model_id, OLD.resolution)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_media_prices', json_array(OLD.model_id, OLD.resolution)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_media_prices' AND row_key = json_array(OLD.model_id, OLD.resolution));
END;

DROP TRIGGER billing_d1_credit_media_prices_reverse_delete;

CREATE TRIGGER billing_d1_credit_codes_changed_insert AFTER INSERT ON credit_codes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_codes' AND row_key = json_array(NEW.code_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_codes', json_array(NEW.code_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_codes' AND row_key = json_array(NEW.code_id));
END;

DROP TRIGGER billing_d1_credit_codes_reverse_insert;

CREATE TRIGGER billing_d1_credit_codes_changed_update AFTER UPDATE ON credit_codes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_codes' AND row_key = json_array(NEW.code_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_codes', json_array(NEW.code_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_codes' AND row_key = json_array(NEW.code_id));
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_codes' AND row_key = json_array(OLD.code_id)
    AND (OLD.code_id IS NOT NEW.code_id) AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_codes', json_array(OLD.code_id)
    WHERE (OLD.code_id IS NOT NEW.code_id) AND NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_codes' AND row_key = json_array(OLD.code_id));
END;

DROP TRIGGER billing_d1_credit_codes_reverse_update;

CREATE TRIGGER billing_d1_credit_codes_changed_delete AFTER DELETE ON credit_codes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_codes' AND row_key = json_array(OLD.code_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_codes', json_array(OLD.code_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_codes' AND row_key = json_array(OLD.code_id));
END;

DROP TRIGGER billing_d1_credit_codes_reverse_delete;

CREATE TRIGGER billing_d1_credit_code_limits_changed_insert AFTER INSERT ON credit_code_limits
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_limits' AND row_key = json_array(NEW.key_hash, NEW.window_start)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_code_limits', json_array(NEW.key_hash, NEW.window_start)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_limits' AND row_key = json_array(NEW.key_hash, NEW.window_start));
END;

DROP TRIGGER billing_d1_credit_code_limits_reverse_insert;

CREATE TRIGGER billing_d1_credit_code_limits_changed_update AFTER UPDATE ON credit_code_limits
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_limits' AND row_key = json_array(NEW.key_hash, NEW.window_start)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_code_limits', json_array(NEW.key_hash, NEW.window_start)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_limits' AND row_key = json_array(NEW.key_hash, NEW.window_start));
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_limits' AND row_key = json_array(OLD.key_hash, OLD.window_start)
    AND (OLD.key_hash IS NOT NEW.key_hash OR OLD.window_start IS NOT NEW.window_start) AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_code_limits', json_array(OLD.key_hash, OLD.window_start)
    WHERE (OLD.key_hash IS NOT NEW.key_hash OR OLD.window_start IS NOT NEW.window_start) AND NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_limits' AND row_key = json_array(OLD.key_hash, OLD.window_start));
END;

DROP TRIGGER billing_d1_credit_code_limits_reverse_update;

CREATE TRIGGER billing_d1_credit_code_limits_changed_delete AFTER DELETE ON credit_code_limits
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_limits' AND row_key = json_array(OLD.key_hash, OLD.window_start)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_code_limits', json_array(OLD.key_hash, OLD.window_start)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_limits' AND row_key = json_array(OLD.key_hash, OLD.window_start));
END;

DROP TRIGGER billing_d1_credit_code_limits_reverse_delete;

CREATE TRIGGER billing_d1_credit_code_redemptions_changed_insert AFTER INSERT ON credit_code_redemptions
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_redemptions' AND row_key = json_array(NEW.code_id, NEW.user_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_code_redemptions', json_array(NEW.code_id, NEW.user_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_redemptions' AND row_key = json_array(NEW.code_id, NEW.user_id));
END;

DROP TRIGGER billing_d1_credit_code_redemptions_reverse_insert;

CREATE TRIGGER billing_d1_credit_code_redemptions_changed_update AFTER UPDATE ON credit_code_redemptions
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_redemptions' AND row_key = json_array(NEW.code_id, NEW.user_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_code_redemptions', json_array(NEW.code_id, NEW.user_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_redemptions' AND row_key = json_array(NEW.code_id, NEW.user_id));
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_redemptions' AND row_key = json_array(OLD.code_id, OLD.user_id)
    AND (OLD.code_id IS NOT NEW.code_id OR OLD.user_id IS NOT NEW.user_id) AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_code_redemptions', json_array(OLD.code_id, OLD.user_id)
    WHERE (OLD.code_id IS NOT NEW.code_id OR OLD.user_id IS NOT NEW.user_id) AND NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_redemptions' AND row_key = json_array(OLD.code_id, OLD.user_id));
END;

DROP TRIGGER billing_d1_credit_code_redemptions_reverse_update;

CREATE TRIGGER billing_d1_credit_code_redemptions_changed_delete AFTER DELETE ON credit_code_redemptions
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_redemptions' AND row_key = json_array(OLD.code_id, OLD.user_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_code_redemptions', json_array(OLD.code_id, OLD.user_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_code_redemptions' AND row_key = json_array(OLD.code_id, OLD.user_id));
END;

DROP TRIGGER billing_d1_credit_code_redemptions_reverse_delete;

CREATE TRIGGER billing_d1_credit_purchases_changed_insert AFTER INSERT ON credit_purchases
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_purchases' AND row_key = json_array(NEW.checkout_session_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_purchases', json_array(NEW.checkout_session_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_purchases' AND row_key = json_array(NEW.checkout_session_id));
END;

DROP TRIGGER billing_d1_credit_purchases_reverse_insert;

CREATE TRIGGER billing_d1_credit_purchases_changed_update AFTER UPDATE ON credit_purchases
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_purchases' AND row_key = json_array(NEW.checkout_session_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_purchases', json_array(NEW.checkout_session_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_purchases' AND row_key = json_array(NEW.checkout_session_id));
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_purchases' AND row_key = json_array(OLD.checkout_session_id)
    AND (OLD.checkout_session_id IS NOT NEW.checkout_session_id) AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_purchases', json_array(OLD.checkout_session_id)
    WHERE (OLD.checkout_session_id IS NOT NEW.checkout_session_id) AND NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_purchases' AND row_key = json_array(OLD.checkout_session_id));
END;

DROP TRIGGER billing_d1_credit_purchases_reverse_update;

CREATE TRIGGER billing_d1_credit_purchases_changed_delete AFTER DELETE ON credit_purchases
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_purchases' AND row_key = json_array(OLD.checkout_session_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_purchases', json_array(OLD.checkout_session_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_purchases' AND row_key = json_array(OLD.checkout_session_id));
END;

DROP TRIGGER billing_d1_credit_purchases_reverse_delete;

CREATE TRIGGER billing_d1_credit_grants_changed_insert AFTER INSERT ON credit_grants
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_grants' AND row_key = json_array(NEW.grant_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_grants', json_array(NEW.grant_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_grants' AND row_key = json_array(NEW.grant_id));
END;

DROP TRIGGER billing_d1_credit_grants_reverse_insert;

CREATE TRIGGER billing_d1_credit_grants_changed_update AFTER UPDATE ON credit_grants
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_grants' AND row_key = json_array(NEW.grant_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_grants', json_array(NEW.grant_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_grants' AND row_key = json_array(NEW.grant_id));
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_grants' AND row_key = json_array(OLD.grant_id)
    AND (OLD.grant_id IS NOT NEW.grant_id) AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_grants', json_array(OLD.grant_id)
    WHERE (OLD.grant_id IS NOT NEW.grant_id) AND NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_grants' AND row_key = json_array(OLD.grant_id));
END;

DROP TRIGGER billing_d1_credit_grants_reverse_update;

CREATE TRIGGER billing_d1_credit_grants_changed_delete AFTER DELETE ON credit_grants
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_grants' AND row_key = json_array(OLD.grant_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_grants', json_array(OLD.grant_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_grants' AND row_key = json_array(OLD.grant_id));
END;

DROP TRIGGER billing_d1_credit_grants_reverse_delete;

CREATE TRIGGER billing_d1_credit_welcome_inboxes_changed_insert AFTER INSERT ON credit_welcome_inboxes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_welcome_inboxes' AND row_key = json_array(NEW.inbox)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_welcome_inboxes', json_array(NEW.inbox)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_welcome_inboxes' AND row_key = json_array(NEW.inbox));
END;

DROP TRIGGER billing_d1_credit_welcome_inboxes_reverse_insert;

CREATE TRIGGER billing_d1_credit_welcome_inboxes_changed_update AFTER UPDATE ON credit_welcome_inboxes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_welcome_inboxes' AND row_key = json_array(NEW.inbox)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_welcome_inboxes', json_array(NEW.inbox)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_welcome_inboxes' AND row_key = json_array(NEW.inbox));
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_welcome_inboxes' AND row_key = json_array(OLD.inbox)
    AND (OLD.inbox IS NOT NEW.inbox) AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_welcome_inboxes', json_array(OLD.inbox)
    WHERE (OLD.inbox IS NOT NEW.inbox) AND NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_welcome_inboxes' AND row_key = json_array(OLD.inbox));
END;

DROP TRIGGER billing_d1_credit_welcome_inboxes_reverse_update;

CREATE TRIGGER billing_d1_credit_welcome_inboxes_changed_delete AFTER DELETE ON credit_welcome_inboxes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_welcome_inboxes' AND row_key = json_array(OLD.inbox)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_welcome_inboxes', json_array(OLD.inbox)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_welcome_inboxes' AND row_key = json_array(OLD.inbox));
END;

DROP TRIGGER billing_d1_credit_welcome_inboxes_reverse_delete;

CREATE TRIGGER billing_d1_credit_holds_changed_insert AFTER INSERT ON credit_holds
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_holds' AND row_key = json_array(NEW.job_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_holds', json_array(NEW.job_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_holds' AND row_key = json_array(NEW.job_id));
END;

DROP TRIGGER billing_d1_credit_holds_reverse_insert;

CREATE TRIGGER billing_d1_credit_holds_changed_update AFTER UPDATE ON credit_holds
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_holds' AND row_key = json_array(NEW.job_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_holds', json_array(NEW.job_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_holds' AND row_key = json_array(NEW.job_id));
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_holds' AND row_key = json_array(OLD.job_id)
    AND (OLD.job_id IS NOT NEW.job_id) AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_holds', json_array(OLD.job_id)
    WHERE (OLD.job_id IS NOT NEW.job_id) AND NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_holds' AND row_key = json_array(OLD.job_id));
END;

DROP TRIGGER billing_d1_credit_holds_reverse_update;

CREATE TRIGGER billing_d1_credit_holds_changed_delete AFTER DELETE ON credit_holds
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_holds' AND row_key = json_array(OLD.job_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_holds', json_array(OLD.job_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_holds' AND row_key = json_array(OLD.job_id));
END;

DROP TRIGGER billing_d1_credit_holds_reverse_delete;

CREATE TRIGGER billing_d1_credit_ledger_changed_insert AFTER INSERT ON credit_ledger
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_ledger' AND row_key = json_array(NEW.entry_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_ledger', json_array(NEW.entry_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_ledger' AND row_key = json_array(NEW.entry_id));
END;

DROP TRIGGER billing_d1_credit_ledger_reverse_insert;

CREATE TRIGGER billing_d1_credit_ledger_changed_update AFTER UPDATE ON credit_ledger
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_ledger' AND row_key = json_array(NEW.entry_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_ledger', json_array(NEW.entry_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_ledger' AND row_key = json_array(NEW.entry_id));
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_ledger' AND row_key = json_array(OLD.entry_id)
    AND (OLD.entry_id IS NOT NEW.entry_id) AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_ledger', json_array(OLD.entry_id)
    WHERE (OLD.entry_id IS NOT NEW.entry_id) AND NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_ledger' AND row_key = json_array(OLD.entry_id));
END;

DROP TRIGGER billing_d1_credit_ledger_reverse_update;

CREATE TRIGGER billing_d1_credit_ledger_changed_delete AFTER DELETE ON credit_ledger
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_ledger' AND row_key = json_array(OLD.entry_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_ledger', json_array(OLD.entry_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_ledger' AND row_key = json_array(OLD.entry_id));
END;

DROP TRIGGER billing_d1_credit_ledger_reverse_delete;

CREATE TRIGGER billing_d1_credit_audit_changed_insert AFTER INSERT ON credit_audit
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_audit' AND row_key = json_array(NEW.audit_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_audit', json_array(NEW.audit_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_audit' AND row_key = json_array(NEW.audit_id));
END;

DROP TRIGGER billing_d1_credit_audit_reverse_insert;

CREATE TRIGGER billing_d1_credit_audit_changed_update AFTER UPDATE ON credit_audit
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_audit' AND row_key = json_array(NEW.audit_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_audit', json_array(NEW.audit_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_audit' AND row_key = json_array(NEW.audit_id));
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_audit' AND row_key = json_array(OLD.audit_id)
    AND (OLD.audit_id IS NOT NEW.audit_id) AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_audit', json_array(OLD.audit_id)
    WHERE (OLD.audit_id IS NOT NEW.audit_id) AND NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_audit' AND row_key = json_array(OLD.audit_id));
END;

DROP TRIGGER billing_d1_credit_audit_reverse_update;

CREATE TRIGGER billing_d1_credit_audit_changed_delete AFTER DELETE ON credit_audit
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_audit' AND row_key = json_array(OLD.audit_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_audit', json_array(OLD.audit_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_audit' AND row_key = json_array(OLD.audit_id));
END;

DROP TRIGGER billing_d1_credit_audit_reverse_delete;

CREATE TRIGGER billing_d1_credit_balance_snapshot_state_changed_insert AFTER INSERT ON credit_balance_snapshot_state
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshot_state' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_balance_snapshot_state', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshot_state' AND row_key = json_array(NEW.id));
END;

DROP TRIGGER billing_d1_credit_balance_snapshot_state_reverse_insert;

CREATE TRIGGER billing_d1_credit_balance_snapshot_state_changed_update AFTER UPDATE ON credit_balance_snapshot_state
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshot_state' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_balance_snapshot_state', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshot_state' AND row_key = json_array(NEW.id));
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshot_state' AND row_key = json_array(OLD.id)
    AND (OLD.id IS NOT NEW.id) AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_balance_snapshot_state', json_array(OLD.id)
    WHERE (OLD.id IS NOT NEW.id) AND NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshot_state' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER billing_d1_credit_balance_snapshot_state_reverse_update;

CREATE TRIGGER billing_d1_credit_balance_snapshot_state_changed_delete AFTER DELETE ON credit_balance_snapshot_state
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshot_state' AND row_key = json_array(OLD.id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_balance_snapshot_state', json_array(OLD.id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshot_state' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER billing_d1_credit_balance_snapshot_state_reverse_delete;

CREATE TRIGGER billing_d1_credit_balance_snapshots_changed_insert AFTER INSERT ON credit_balance_snapshots
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshots' AND row_key = json_array(NEW.user_id, NEW.server_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_balance_snapshots', json_array(NEW.user_id, NEW.server_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshots' AND row_key = json_array(NEW.user_id, NEW.server_id));
END;

DROP TRIGGER billing_d1_credit_balance_snapshots_reverse_insert;

CREATE TRIGGER billing_d1_credit_balance_snapshots_changed_update AFTER UPDATE ON credit_balance_snapshots
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshots' AND row_key = json_array(NEW.user_id, NEW.server_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_balance_snapshots', json_array(NEW.user_id, NEW.server_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshots' AND row_key = json_array(NEW.user_id, NEW.server_id));
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshots' AND row_key = json_array(OLD.user_id, OLD.server_id)
    AND (OLD.user_id IS NOT NEW.user_id OR OLD.server_id IS NOT NEW.server_id) AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_balance_snapshots', json_array(OLD.user_id, OLD.server_id)
    WHERE (OLD.user_id IS NOT NEW.user_id OR OLD.server_id IS NOT NEW.server_id) AND NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshots' AND row_key = json_array(OLD.user_id, OLD.server_id));
END;

DROP TRIGGER billing_d1_credit_balance_snapshots_reverse_update;

CREATE TRIGGER billing_d1_credit_balance_snapshots_changed_delete AFTER DELETE ON credit_balance_snapshots
WHEN (SELECT reverse = 1 AND bypass = 0 FROM billing_d1_state WHERE id = 1)
BEGIN
  DELETE FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshots' AND row_key = json_array(OLD.user_id, OLD.server_id)
    AND (SELECT lease_owner IS NOT NULL FROM billing_d1_state WHERE id = 1);
  INSERT INTO billing_d1_reverse_changes (table_name, row_key) SELECT 'credit_balance_snapshots', json_array(OLD.user_id, OLD.server_id)
    WHERE NOT EXISTS (SELECT 1 FROM billing_d1_reverse_changes WHERE table_name = 'credit_balance_snapshots' AND row_key = json_array(OLD.user_id, OLD.server_id));
END;

DROP TRIGGER billing_d1_credit_balance_snapshots_reverse_delete;
