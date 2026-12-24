CREATE TRIGGER host_d1_remote_hosts_changed_insert AFTER INSERT ON remote_hosts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_hosts' AND row_key = json_array(NEW.host_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_hosts', json_array(NEW.host_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_hosts' AND row_key = json_array(NEW.host_id));
END;

DROP TRIGGER host_d1_remote_hosts_reverse_insert;

CREATE TRIGGER host_d1_remote_hosts_changed_update AFTER UPDATE ON remote_hosts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_hosts' AND row_key = json_array(NEW.host_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_hosts', json_array(NEW.host_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_hosts' AND row_key = json_array(NEW.host_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_hosts' AND row_key = json_array(OLD.host_id)
    AND (OLD.host_id IS NOT NEW.host_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_hosts', json_array(OLD.host_id)
    WHERE (OLD.host_id IS NOT NEW.host_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_hosts' AND row_key = json_array(OLD.host_id));
END;

DROP TRIGGER host_d1_remote_hosts_reverse_update;

CREATE TRIGGER host_d1_remote_hosts_changed_delete AFTER DELETE ON remote_hosts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_hosts' AND row_key = json_array(OLD.host_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_hosts', json_array(OLD.host_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_hosts' AND row_key = json_array(OLD.host_id));
END;

DROP TRIGGER host_d1_remote_hosts_reverse_delete;

CREATE TRIGGER host_d1_remote_memberships_changed_insert AFTER INSERT ON remote_memberships
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_memberships' AND row_key = json_array(NEW.membership_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_memberships', json_array(NEW.membership_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_memberships' AND row_key = json_array(NEW.membership_id));
END;

DROP TRIGGER host_d1_remote_memberships_reverse_insert;

CREATE TRIGGER host_d1_remote_memberships_changed_update AFTER UPDATE ON remote_memberships
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_memberships' AND row_key = json_array(NEW.membership_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_memberships', json_array(NEW.membership_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_memberships' AND row_key = json_array(NEW.membership_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_memberships' AND row_key = json_array(OLD.membership_id)
    AND (OLD.membership_id IS NOT NEW.membership_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_memberships', json_array(OLD.membership_id)
    WHERE (OLD.membership_id IS NOT NEW.membership_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_memberships' AND row_key = json_array(OLD.membership_id));
END;

DROP TRIGGER host_d1_remote_memberships_reverse_update;

CREATE TRIGGER host_d1_remote_memberships_changed_delete AFTER DELETE ON remote_memberships
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_memberships' AND row_key = json_array(OLD.membership_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_memberships', json_array(OLD.membership_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_memberships' AND row_key = json_array(OLD.membership_id));
END;

DROP TRIGGER host_d1_remote_memberships_reverse_delete;

CREATE TRIGGER host_d1_remote_invites_changed_insert AFTER INSERT ON remote_invites
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_invites' AND row_key = json_array(NEW.invite_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_invites', json_array(NEW.invite_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_invites' AND row_key = json_array(NEW.invite_id));
END;

DROP TRIGGER host_d1_remote_invites_reverse_insert;

CREATE TRIGGER host_d1_remote_invites_changed_update AFTER UPDATE ON remote_invites
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_invites' AND row_key = json_array(NEW.invite_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_invites', json_array(NEW.invite_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_invites' AND row_key = json_array(NEW.invite_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_invites' AND row_key = json_array(OLD.invite_id)
    AND (OLD.invite_id IS NOT NEW.invite_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_invites', json_array(OLD.invite_id)
    WHERE (OLD.invite_id IS NOT NEW.invite_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_invites' AND row_key = json_array(OLD.invite_id));
END;

DROP TRIGGER host_d1_remote_invites_reverse_update;

CREATE TRIGGER host_d1_remote_invites_changed_delete AFTER DELETE ON remote_invites
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_invites' AND row_key = json_array(OLD.invite_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_invites', json_array(OLD.invite_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_invites' AND row_key = json_array(OLD.invite_id));
END;

DROP TRIGGER host_d1_remote_invites_reverse_delete;

CREATE TRIGGER host_d1_remote_owner_transfers_changed_insert AFTER INSERT ON remote_owner_transfers
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_owner_transfers' AND row_key = json_array(NEW.transfer_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_owner_transfers', json_array(NEW.transfer_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_owner_transfers' AND row_key = json_array(NEW.transfer_id));
END;

DROP TRIGGER host_d1_remote_owner_transfers_reverse_insert;

CREATE TRIGGER host_d1_remote_owner_transfers_changed_update AFTER UPDATE ON remote_owner_transfers
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_owner_transfers' AND row_key = json_array(NEW.transfer_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_owner_transfers', json_array(NEW.transfer_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_owner_transfers' AND row_key = json_array(NEW.transfer_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_owner_transfers' AND row_key = json_array(OLD.transfer_id)
    AND (OLD.transfer_id IS NOT NEW.transfer_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_owner_transfers', json_array(OLD.transfer_id)
    WHERE (OLD.transfer_id IS NOT NEW.transfer_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_owner_transfers' AND row_key = json_array(OLD.transfer_id));
END;

DROP TRIGGER host_d1_remote_owner_transfers_reverse_update;

CREATE TRIGGER host_d1_remote_owner_transfers_changed_delete AFTER DELETE ON remote_owner_transfers
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_owner_transfers' AND row_key = json_array(OLD.transfer_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_owner_transfers', json_array(OLD.transfer_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_owner_transfers' AND row_key = json_array(OLD.transfer_id));
END;

DROP TRIGGER host_d1_remote_owner_transfers_reverse_delete;

CREATE TRIGGER host_d1_remote_host_key_handovers_changed_insert AFTER INSERT ON remote_host_key_handovers
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_host_key_handovers' AND row_key = json_array(NEW.handover_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_host_key_handovers', json_array(NEW.handover_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_host_key_handovers' AND row_key = json_array(NEW.handover_id));
END;

DROP TRIGGER host_d1_remote_host_key_handovers_reverse_insert;

CREATE TRIGGER host_d1_remote_host_key_handovers_changed_update AFTER UPDATE ON remote_host_key_handovers
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_host_key_handovers' AND row_key = json_array(NEW.handover_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_host_key_handovers', json_array(NEW.handover_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_host_key_handovers' AND row_key = json_array(NEW.handover_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_host_key_handovers' AND row_key = json_array(OLD.handover_id)
    AND (OLD.handover_id IS NOT NEW.handover_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_host_key_handovers', json_array(OLD.handover_id)
    WHERE (OLD.handover_id IS NOT NEW.handover_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_host_key_handovers' AND row_key = json_array(OLD.handover_id));
END;

DROP TRIGGER host_d1_remote_host_key_handovers_reverse_update;

CREATE TRIGGER host_d1_remote_host_key_handovers_changed_delete AFTER DELETE ON remote_host_key_handovers
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_host_key_handovers' AND row_key = json_array(OLD.handover_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_host_key_handovers', json_array(OLD.handover_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_host_key_handovers' AND row_key = json_array(OLD.handover_id));
END;

DROP TRIGGER host_d1_remote_host_key_handovers_reverse_delete;

CREATE TRIGGER host_d1_remote_sessions_changed_insert AFTER INSERT ON remote_sessions
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_sessions' AND row_key = json_array(NEW.session_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_sessions', json_array(NEW.session_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_sessions' AND row_key = json_array(NEW.session_id));
END;

DROP TRIGGER host_d1_remote_sessions_reverse_insert;

CREATE TRIGGER host_d1_remote_sessions_changed_update AFTER UPDATE ON remote_sessions
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_sessions' AND row_key = json_array(NEW.session_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_sessions', json_array(NEW.session_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_sessions' AND row_key = json_array(NEW.session_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_sessions' AND row_key = json_array(OLD.session_id)
    AND (OLD.session_id IS NOT NEW.session_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_sessions', json_array(OLD.session_id)
    WHERE (OLD.session_id IS NOT NEW.session_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_sessions' AND row_key = json_array(OLD.session_id));
END;

DROP TRIGGER host_d1_remote_sessions_reverse_update;

CREATE TRIGGER host_d1_remote_sessions_changed_delete AFTER DELETE ON remote_sessions
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'remote_sessions' AND row_key = json_array(OLD.session_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'remote_sessions', json_array(OLD.session_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'remote_sessions' AND row_key = json_array(OLD.session_id));
END;

DROP TRIGGER host_d1_remote_sessions_reverse_delete;

CREATE TRIGGER host_d1_mobile_connect_links_changed_insert AFTER INSERT ON mobile_connect_links
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'mobile_connect_links' AND row_key = json_array(NEW.link_hash)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'mobile_connect_links', json_array(NEW.link_hash)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'mobile_connect_links' AND row_key = json_array(NEW.link_hash));
END;

DROP TRIGGER host_d1_mobile_connect_links_reverse_insert;

CREATE TRIGGER host_d1_mobile_connect_links_changed_update AFTER UPDATE ON mobile_connect_links
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'mobile_connect_links' AND row_key = json_array(NEW.link_hash)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'mobile_connect_links', json_array(NEW.link_hash)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'mobile_connect_links' AND row_key = json_array(NEW.link_hash));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'mobile_connect_links' AND row_key = json_array(OLD.link_hash)
    AND (OLD.link_hash IS NOT NEW.link_hash) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'mobile_connect_links', json_array(OLD.link_hash)
    WHERE (OLD.link_hash IS NOT NEW.link_hash) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'mobile_connect_links' AND row_key = json_array(OLD.link_hash));
END;

DROP TRIGGER host_d1_mobile_connect_links_reverse_update;

CREATE TRIGGER host_d1_mobile_connect_links_changed_delete AFTER DELETE ON mobile_connect_links
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'mobile_connect_links' AND row_key = json_array(OLD.link_hash)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'mobile_connect_links', json_array(OLD.link_hash)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'mobile_connect_links' AND row_key = json_array(OLD.link_hash));
END;

DROP TRIGGER host_d1_mobile_connect_links_reverse_delete;

CREATE TRIGGER host_d1_company_sign_in_connections_changed_insert AFTER INSERT ON company_sign_in_connections
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_connections' AND row_key = json_array(NEW.host_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'company_sign_in_connections', json_array(NEW.host_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_connections' AND row_key = json_array(NEW.host_id));
END;

DROP TRIGGER host_d1_company_sign_in_connections_reverse_insert;

CREATE TRIGGER host_d1_company_sign_in_connections_changed_update AFTER UPDATE ON company_sign_in_connections
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_connections' AND row_key = json_array(NEW.host_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'company_sign_in_connections', json_array(NEW.host_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_connections' AND row_key = json_array(NEW.host_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_connections' AND row_key = json_array(OLD.host_id)
    AND (OLD.host_id IS NOT NEW.host_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'company_sign_in_connections', json_array(OLD.host_id)
    WHERE (OLD.host_id IS NOT NEW.host_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_connections' AND row_key = json_array(OLD.host_id));
END;

DROP TRIGGER host_d1_company_sign_in_connections_reverse_update;

CREATE TRIGGER host_d1_company_sign_in_connections_changed_delete AFTER DELETE ON company_sign_in_connections
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_connections' AND row_key = json_array(OLD.host_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'company_sign_in_connections', json_array(OLD.host_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_connections' AND row_key = json_array(OLD.host_id));
END;

DROP TRIGGER host_d1_company_sign_in_connections_reverse_delete;

CREATE TRIGGER host_d1_company_sign_in_domains_changed_insert AFTER INSERT ON company_sign_in_domains
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_domains' AND row_key = json_array(NEW.domain)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'company_sign_in_domains', json_array(NEW.domain)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_domains' AND row_key = json_array(NEW.domain));
END;

DROP TRIGGER host_d1_company_sign_in_domains_reverse_insert;

CREATE TRIGGER host_d1_company_sign_in_domains_changed_update AFTER UPDATE ON company_sign_in_domains
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_domains' AND row_key = json_array(NEW.domain)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'company_sign_in_domains', json_array(NEW.domain)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_domains' AND row_key = json_array(NEW.domain));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_domains' AND row_key = json_array(OLD.domain)
    AND (OLD.domain IS NOT NEW.domain) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'company_sign_in_domains', json_array(OLD.domain)
    WHERE (OLD.domain IS NOT NEW.domain) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_domains' AND row_key = json_array(OLD.domain));
END;

DROP TRIGGER host_d1_company_sign_in_domains_reverse_update;

CREATE TRIGGER host_d1_company_sign_in_domains_changed_delete AFTER DELETE ON company_sign_in_domains
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_domains' AND row_key = json_array(OLD.domain)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'company_sign_in_domains', json_array(OLD.domain)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_domains' AND row_key = json_array(OLD.domain));
END;

DROP TRIGGER host_d1_company_sign_in_domains_reverse_delete;

CREATE TRIGGER host_d1_company_sign_in_users_changed_insert AFTER INSERT ON company_sign_in_users
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_users' AND row_key = json_array(NEW.host_id, NEW.user_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'company_sign_in_users', json_array(NEW.host_id, NEW.user_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_users' AND row_key = json_array(NEW.host_id, NEW.user_id));
END;

DROP TRIGGER host_d1_company_sign_in_users_reverse_insert;

CREATE TRIGGER host_d1_company_sign_in_users_changed_update AFTER UPDATE ON company_sign_in_users
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_users' AND row_key = json_array(NEW.host_id, NEW.user_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'company_sign_in_users', json_array(NEW.host_id, NEW.user_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_users' AND row_key = json_array(NEW.host_id, NEW.user_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_users' AND row_key = json_array(OLD.host_id, OLD.user_id)
    AND (OLD.host_id IS NOT NEW.host_id OR OLD.user_id IS NOT NEW.user_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'company_sign_in_users', json_array(OLD.host_id, OLD.user_id)
    WHERE (OLD.host_id IS NOT NEW.host_id OR OLD.user_id IS NOT NEW.user_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_users' AND row_key = json_array(OLD.host_id, OLD.user_id));
END;

DROP TRIGGER host_d1_company_sign_in_users_reverse_update;

CREATE TRIGGER host_d1_company_sign_in_users_changed_delete AFTER DELETE ON company_sign_in_users
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_users' AND row_key = json_array(OLD.host_id, OLD.user_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'company_sign_in_users', json_array(OLD.host_id, OLD.user_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'company_sign_in_users' AND row_key = json_array(OLD.host_id, OLD.user_id));
END;

DROP TRIGGER host_d1_company_sign_in_users_reverse_delete;

CREATE TRIGGER host_d1_slack_workspace_routes_changed_insert AFTER INSERT ON slack_workspace_routes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'slack_workspace_routes' AND row_key = json_array(NEW.team_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'slack_workspace_routes', json_array(NEW.team_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'slack_workspace_routes' AND row_key = json_array(NEW.team_id));
END;

DROP TRIGGER host_d1_slack_workspace_routes_reverse_insert;

CREATE TRIGGER host_d1_slack_workspace_routes_changed_update AFTER UPDATE ON slack_workspace_routes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'slack_workspace_routes' AND row_key = json_array(NEW.team_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'slack_workspace_routes', json_array(NEW.team_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'slack_workspace_routes' AND row_key = json_array(NEW.team_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'slack_workspace_routes' AND row_key = json_array(OLD.team_id)
    AND (OLD.team_id IS NOT NEW.team_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'slack_workspace_routes', json_array(OLD.team_id)
    WHERE (OLD.team_id IS NOT NEW.team_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'slack_workspace_routes' AND row_key = json_array(OLD.team_id));
END;

DROP TRIGGER host_d1_slack_workspace_routes_reverse_update;

CREATE TRIGGER host_d1_slack_workspace_routes_changed_delete AFTER DELETE ON slack_workspace_routes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'slack_workspace_routes' AND row_key = json_array(OLD.team_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'slack_workspace_routes', json_array(OLD.team_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'slack_workspace_routes' AND row_key = json_array(OLD.team_id));
END;

DROP TRIGGER host_d1_slack_workspace_routes_reverse_delete;

CREATE TRIGGER host_d1_discord_guild_routes_changed_insert AFTER INSERT ON discord_guild_routes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'discord_guild_routes' AND row_key = json_array(NEW.guild_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'discord_guild_routes', json_array(NEW.guild_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'discord_guild_routes' AND row_key = json_array(NEW.guild_id));
END;

DROP TRIGGER host_d1_discord_guild_routes_reverse_insert;

CREATE TRIGGER host_d1_discord_guild_routes_changed_update AFTER UPDATE ON discord_guild_routes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'discord_guild_routes' AND row_key = json_array(NEW.guild_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'discord_guild_routes', json_array(NEW.guild_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'discord_guild_routes' AND row_key = json_array(NEW.guild_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'discord_guild_routes' AND row_key = json_array(OLD.guild_id)
    AND (OLD.guild_id IS NOT NEW.guild_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'discord_guild_routes', json_array(OLD.guild_id)
    WHERE (OLD.guild_id IS NOT NEW.guild_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'discord_guild_routes' AND row_key = json_array(OLD.guild_id));
END;

DROP TRIGGER host_d1_discord_guild_routes_reverse_update;

CREATE TRIGGER host_d1_discord_guild_routes_changed_delete AFTER DELETE ON discord_guild_routes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'discord_guild_routes' AND row_key = json_array(OLD.guild_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'discord_guild_routes', json_array(OLD.guild_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'discord_guild_routes' AND row_key = json_array(OLD.guild_id));
END;

DROP TRIGGER host_d1_discord_guild_routes_reverse_delete;

CREATE TRIGGER host_d1_telegram_chat_routes_changed_insert AFTER INSERT ON telegram_chat_routes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'telegram_chat_routes' AND row_key = json_array(NEW.bot_id, NEW.chat_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'telegram_chat_routes', json_array(NEW.bot_id, NEW.chat_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'telegram_chat_routes' AND row_key = json_array(NEW.bot_id, NEW.chat_id));
END;

DROP TRIGGER host_d1_telegram_chat_routes_reverse_insert;

CREATE TRIGGER host_d1_telegram_chat_routes_changed_update AFTER UPDATE ON telegram_chat_routes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'telegram_chat_routes' AND row_key = json_array(NEW.bot_id, NEW.chat_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'telegram_chat_routes', json_array(NEW.bot_id, NEW.chat_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'telegram_chat_routes' AND row_key = json_array(NEW.bot_id, NEW.chat_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'telegram_chat_routes' AND row_key = json_array(OLD.bot_id, OLD.chat_id)
    AND (OLD.bot_id IS NOT NEW.bot_id OR OLD.chat_id IS NOT NEW.chat_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'telegram_chat_routes', json_array(OLD.bot_id, OLD.chat_id)
    WHERE (OLD.bot_id IS NOT NEW.bot_id OR OLD.chat_id IS NOT NEW.chat_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'telegram_chat_routes' AND row_key = json_array(OLD.bot_id, OLD.chat_id));
END;

DROP TRIGGER host_d1_telegram_chat_routes_reverse_update;

CREATE TRIGGER host_d1_telegram_chat_routes_changed_delete AFTER DELETE ON telegram_chat_routes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'telegram_chat_routes' AND row_key = json_array(OLD.bot_id, OLD.chat_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'telegram_chat_routes', json_array(OLD.bot_id, OLD.chat_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'telegram_chat_routes' AND row_key = json_array(OLD.bot_id, OLD.chat_id));
END;

DROP TRIGGER host_d1_telegram_chat_routes_reverse_delete;

CREATE TRIGGER host_d1_telegram_link_codes_changed_insert AFTER INSERT ON telegram_link_codes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'telegram_link_codes' AND row_key = json_array(NEW.code_hash)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'telegram_link_codes', json_array(NEW.code_hash)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'telegram_link_codes' AND row_key = json_array(NEW.code_hash));
END;

DROP TRIGGER host_d1_telegram_link_codes_reverse_insert;

CREATE TRIGGER host_d1_telegram_link_codes_changed_update AFTER UPDATE ON telegram_link_codes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'telegram_link_codes' AND row_key = json_array(NEW.code_hash)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'telegram_link_codes', json_array(NEW.code_hash)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'telegram_link_codes' AND row_key = json_array(NEW.code_hash));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'telegram_link_codes' AND row_key = json_array(OLD.code_hash)
    AND (OLD.code_hash IS NOT NEW.code_hash) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'telegram_link_codes', json_array(OLD.code_hash)
    WHERE (OLD.code_hash IS NOT NEW.code_hash) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'telegram_link_codes' AND row_key = json_array(OLD.code_hash));
END;

DROP TRIGGER host_d1_telegram_link_codes_reverse_update;

CREATE TRIGGER host_d1_telegram_link_codes_changed_delete AFTER DELETE ON telegram_link_codes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'telegram_link_codes' AND row_key = json_array(OLD.code_hash)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'telegram_link_codes', json_array(OLD.code_hash)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'telegram_link_codes' AND row_key = json_array(OLD.code_hash));
END;

DROP TRIGGER host_d1_telegram_link_codes_reverse_delete;

CREATE TRIGGER host_d1_webhook_routes_changed_insert AFTER INSERT ON webhook_routes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'webhook_routes' AND row_key = json_array(NEW.route_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'webhook_routes', json_array(NEW.route_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'webhook_routes' AND row_key = json_array(NEW.route_id));
END;

DROP TRIGGER host_d1_webhook_routes_reverse_insert;

CREATE TRIGGER host_d1_webhook_routes_changed_update AFTER UPDATE ON webhook_routes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'webhook_routes' AND row_key = json_array(NEW.route_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'webhook_routes', json_array(NEW.route_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'webhook_routes' AND row_key = json_array(NEW.route_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'webhook_routes' AND row_key = json_array(OLD.route_id)
    AND (OLD.route_id IS NOT NEW.route_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'webhook_routes', json_array(OLD.route_id)
    WHERE (OLD.route_id IS NOT NEW.route_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'webhook_routes' AND row_key = json_array(OLD.route_id));
END;

DROP TRIGGER host_d1_webhook_routes_reverse_update;

CREATE TRIGGER host_d1_webhook_routes_changed_delete AFTER DELETE ON webhook_routes
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'webhook_routes' AND row_key = json_array(OLD.route_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'webhook_routes', json_array(OLD.route_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'webhook_routes' AND row_key = json_array(OLD.route_id));
END;

DROP TRIGGER host_d1_webhook_routes_reverse_delete;

CREATE TRIGGER host_d1_hosted_servers_changed_insert AFTER INSERT ON hosted_servers
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosted_servers' AND row_key = json_array(NEW.server_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosted_servers', json_array(NEW.server_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosted_servers' AND row_key = json_array(NEW.server_id));
END;

DROP TRIGGER host_d1_hosted_servers_reverse_insert;

CREATE TRIGGER host_d1_hosted_servers_changed_update AFTER UPDATE ON hosted_servers
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosted_servers' AND row_key = json_array(NEW.server_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosted_servers', json_array(NEW.server_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosted_servers' AND row_key = json_array(NEW.server_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosted_servers' AND row_key = json_array(OLD.server_id)
    AND (OLD.server_id IS NOT NEW.server_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosted_servers', json_array(OLD.server_id)
    WHERE (OLD.server_id IS NOT NEW.server_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosted_servers' AND row_key = json_array(OLD.server_id));
END;

DROP TRIGGER host_d1_hosted_servers_reverse_update;

CREATE TRIGGER host_d1_hosted_servers_changed_delete AFTER DELETE ON hosted_servers
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosted_servers' AND row_key = json_array(OLD.server_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosted_servers', json_array(OLD.server_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosted_servers' AND row_key = json_array(OLD.server_id));
END;

DROP TRIGGER host_d1_hosted_servers_reverse_delete;

CREATE TRIGGER host_d1_hosting_webhook_deliveries_changed_insert AFTER INSERT ON hosting_webhook_deliveries
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosting_webhook_deliveries' AND row_key = json_array(NEW.delivery_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosting_webhook_deliveries', json_array(NEW.delivery_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosting_webhook_deliveries' AND row_key = json_array(NEW.delivery_id));
END;

DROP TRIGGER host_d1_hosting_webhook_deliveries_reverse_insert;

CREATE TRIGGER host_d1_hosting_webhook_deliveries_changed_update AFTER UPDATE ON hosting_webhook_deliveries
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosting_webhook_deliveries' AND row_key = json_array(NEW.delivery_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosting_webhook_deliveries', json_array(NEW.delivery_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosting_webhook_deliveries' AND row_key = json_array(NEW.delivery_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosting_webhook_deliveries' AND row_key = json_array(OLD.delivery_id)
    AND (OLD.delivery_id IS NOT NEW.delivery_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosting_webhook_deliveries', json_array(OLD.delivery_id)
    WHERE (OLD.delivery_id IS NOT NEW.delivery_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosting_webhook_deliveries' AND row_key = json_array(OLD.delivery_id));
END;

DROP TRIGGER host_d1_hosting_webhook_deliveries_reverse_update;

CREATE TRIGGER host_d1_hosting_webhook_deliveries_changed_delete AFTER DELETE ON hosting_webhook_deliveries
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosting_webhook_deliveries' AND row_key = json_array(OLD.delivery_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosting_webhook_deliveries', json_array(OLD.delivery_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosting_webhook_deliveries' AND row_key = json_array(OLD.delivery_id));
END;

DROP TRIGGER host_d1_hosting_webhook_deliveries_reverse_delete;

CREATE TRIGGER host_d1_operator_hosts_changed_insert AFTER INSERT ON operator_hosts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'operator_hosts' AND row_key = json_array(NEW.host_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'operator_hosts', json_array(NEW.host_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'operator_hosts' AND row_key = json_array(NEW.host_id));
END;

DROP TRIGGER host_d1_operator_hosts_reverse_insert;

CREATE TRIGGER host_d1_operator_hosts_changed_update AFTER UPDATE ON operator_hosts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'operator_hosts' AND row_key = json_array(NEW.host_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'operator_hosts', json_array(NEW.host_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'operator_hosts' AND row_key = json_array(NEW.host_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'operator_hosts' AND row_key = json_array(OLD.host_id)
    AND (OLD.host_id IS NOT NEW.host_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'operator_hosts', json_array(OLD.host_id)
    WHERE (OLD.host_id IS NOT NEW.host_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'operator_hosts' AND row_key = json_array(OLD.host_id));
END;

DROP TRIGGER host_d1_operator_hosts_reverse_update;

CREATE TRIGGER host_d1_operator_hosts_changed_delete AFTER DELETE ON operator_hosts
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'operator_hosts' AND row_key = json_array(OLD.host_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'operator_hosts', json_array(OLD.host_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'operator_hosts' AND row_key = json_array(OLD.host_id));
END;

DROP TRIGGER host_d1_operator_hosts_reverse_delete;

CREATE TRIGGER host_d1_hosted_server_archives_changed_insert AFTER INSERT ON hosted_server_archives
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosted_server_archives' AND row_key = json_array(NEW.object_key)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosted_server_archives', json_array(NEW.object_key)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosted_server_archives' AND row_key = json_array(NEW.object_key));
END;

DROP TRIGGER host_d1_hosted_server_archives_reverse_insert;

CREATE TRIGGER host_d1_hosted_server_archives_changed_update AFTER UPDATE ON hosted_server_archives
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosted_server_archives' AND row_key = json_array(NEW.object_key)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosted_server_archives', json_array(NEW.object_key)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosted_server_archives' AND row_key = json_array(NEW.object_key));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosted_server_archives' AND row_key = json_array(OLD.object_key)
    AND (OLD.object_key IS NOT NEW.object_key) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosted_server_archives', json_array(OLD.object_key)
    WHERE (OLD.object_key IS NOT NEW.object_key) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosted_server_archives' AND row_key = json_array(OLD.object_key));
END;

DROP TRIGGER host_d1_hosted_server_archives_reverse_update;

CREATE TRIGGER host_d1_hosted_server_archives_changed_delete AFTER DELETE ON hosted_server_archives
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosted_server_archives' AND row_key = json_array(OLD.object_key)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosted_server_archives', json_array(OLD.object_key)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosted_server_archives' AND row_key = json_array(OLD.object_key));
END;

DROP TRIGGER host_d1_hosted_server_archives_reverse_delete;

CREATE TRIGGER host_d1_hosted_pool_refill_lease_changed_insert AFTER INSERT ON hosted_pool_refill_lease
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosted_pool_refill_lease' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosted_pool_refill_lease', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosted_pool_refill_lease' AND row_key = json_array(NEW.id));
END;

DROP TRIGGER host_d1_hosted_pool_refill_lease_reverse_insert;

CREATE TRIGGER host_d1_hosted_pool_refill_lease_changed_update AFTER UPDATE ON hosted_pool_refill_lease
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosted_pool_refill_lease' AND row_key = json_array(NEW.id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosted_pool_refill_lease', json_array(NEW.id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosted_pool_refill_lease' AND row_key = json_array(NEW.id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosted_pool_refill_lease' AND row_key = json_array(OLD.id)
    AND (OLD.id IS NOT NEW.id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosted_pool_refill_lease', json_array(OLD.id)
    WHERE (OLD.id IS NOT NEW.id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosted_pool_refill_lease' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER host_d1_hosted_pool_refill_lease_reverse_update;

CREATE TRIGGER host_d1_hosted_pool_refill_lease_changed_delete AFTER DELETE ON hosted_pool_refill_lease
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'hosted_pool_refill_lease' AND row_key = json_array(OLD.id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'hosted_pool_refill_lease', json_array(OLD.id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'hosted_pool_refill_lease' AND row_key = json_array(OLD.id));
END;

DROP TRIGGER host_d1_hosted_pool_refill_lease_reverse_delete;

CREATE TRIGGER host_d1_custom_server_offers_changed_insert AFTER INSERT ON custom_server_offers
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'custom_server_offers' AND row_key = json_array(NEW.host_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'custom_server_offers', json_array(NEW.host_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'custom_server_offers' AND row_key = json_array(NEW.host_id));
END;

DROP TRIGGER host_d1_custom_server_offers_reverse_insert;

CREATE TRIGGER host_d1_custom_server_offers_changed_update AFTER UPDATE ON custom_server_offers
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'custom_server_offers' AND row_key = json_array(NEW.host_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'custom_server_offers', json_array(NEW.host_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'custom_server_offers' AND row_key = json_array(NEW.host_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'custom_server_offers' AND row_key = json_array(OLD.host_id)
    AND (OLD.host_id IS NOT NEW.host_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'custom_server_offers', json_array(OLD.host_id)
    WHERE (OLD.host_id IS NOT NEW.host_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'custom_server_offers' AND row_key = json_array(OLD.host_id));
END;

DROP TRIGGER host_d1_custom_server_offers_reverse_update;

CREATE TRIGGER host_d1_custom_server_offers_changed_delete AFTER DELETE ON custom_server_offers
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'custom_server_offers' AND row_key = json_array(OLD.host_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'custom_server_offers', json_array(OLD.host_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'custom_server_offers' AND row_key = json_array(OLD.host_id));
END;

DROP TRIGGER host_d1_custom_server_offers_reverse_delete;

CREATE TRIGGER host_d1_server_member_limits_changed_insert AFTER INSERT ON server_member_limits
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'server_member_limits' AND row_key = json_array(NEW.server_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'server_member_limits', json_array(NEW.server_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'server_member_limits' AND row_key = json_array(NEW.server_id));
END;

DROP TRIGGER host_d1_server_member_limits_reverse_insert;

CREATE TRIGGER host_d1_server_member_limits_changed_update AFTER UPDATE ON server_member_limits
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'server_member_limits' AND row_key = json_array(NEW.server_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'server_member_limits', json_array(NEW.server_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'server_member_limits' AND row_key = json_array(NEW.server_id));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'server_member_limits' AND row_key = json_array(OLD.server_id)
    AND (OLD.server_id IS NOT NEW.server_id) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'server_member_limits', json_array(OLD.server_id)
    WHERE (OLD.server_id IS NOT NEW.server_id) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'server_member_limits' AND row_key = json_array(OLD.server_id));
END;

DROP TRIGGER host_d1_server_member_limits_reverse_update;

CREATE TRIGGER host_d1_server_member_limits_changed_delete AFTER DELETE ON server_member_limits
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'server_member_limits' AND row_key = json_array(OLD.server_id)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'server_member_limits', json_array(OLD.server_id)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'server_member_limits' AND row_key = json_array(OLD.server_id));
END;

DROP TRIGGER host_d1_server_member_limits_reverse_delete;

CREATE TRIGGER host_d1_host_truth_sweep_changed_insert AFTER INSERT ON host_truth_sweep
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'host_truth_sweep' AND row_key = json_array(NEW.slot)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'host_truth_sweep', json_array(NEW.slot)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'host_truth_sweep' AND row_key = json_array(NEW.slot));
END;

DROP TRIGGER host_d1_host_truth_sweep_reverse_insert;

CREATE TRIGGER host_d1_host_truth_sweep_changed_update AFTER UPDATE ON host_truth_sweep
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'host_truth_sweep' AND row_key = json_array(NEW.slot)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'host_truth_sweep', json_array(NEW.slot)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'host_truth_sweep' AND row_key = json_array(NEW.slot));
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'host_truth_sweep' AND row_key = json_array(OLD.slot)
    AND (OLD.slot IS NOT NEW.slot) AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'host_truth_sweep', json_array(OLD.slot)
    WHERE (OLD.slot IS NOT NEW.slot) AND NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'host_truth_sweep' AND row_key = json_array(OLD.slot));
END;

DROP TRIGGER host_d1_host_truth_sweep_reverse_update;

CREATE TRIGGER host_d1_host_truth_sweep_changed_delete AFTER DELETE ON host_truth_sweep
WHEN (SELECT reverse = 1 AND bypass = 0 FROM host_d1_state WHERE id = 1)
BEGIN
  DELETE FROM host_d1_reverse_changes WHERE table_name = 'host_truth_sweep' AND row_key = json_array(OLD.slot)
    AND (SELECT lease_owner IS NOT NULL FROM host_d1_state WHERE id = 1);
  INSERT INTO host_d1_reverse_changes (table_name, row_key) SELECT 'host_truth_sweep', json_array(OLD.slot)
    WHERE NOT EXISTS (SELECT 1 FROM host_d1_reverse_changes WHERE table_name = 'host_truth_sweep' AND row_key = json_array(OLD.slot));
END;

DROP TRIGGER host_d1_host_truth_sweep_reverse_delete;
