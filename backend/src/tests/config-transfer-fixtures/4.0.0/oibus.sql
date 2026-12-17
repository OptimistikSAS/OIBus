PRAGMA foreign_keys = OFF;
BEGIN TRANSACTION;
CREATE TABLE `migrations` (`id` integer not null primary key autoincrement, `name` varchar(255), `batch` integer, `migration_time` datetime);
CREATE TABLE `migrations_lock` (`index` integer not null primary key autoincrement, `is_locked` integer);
CREATE TABLE `scan_modes` (`id` char(36), `name` varchar(255) not null, `description` varchar(255), `cron` varchar(255) not null, `created_at` datetime, `updated_at` datetime, `created_by` varchar(255), `updated_by` varchar(255), `type` varchar(255), `interval` varchar(255), `activation_window` varchar(255), primary key (`id`));
CREATE TABLE "engines" (
    id char(36) PRIMARY KEY,
    created_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    updated_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    name varchar(255) NOT NULL DEFAULT 'OIBus' UNIQUE,
    port integer NOT NULL DEFAULT 2223,
    log_console_level varchar(255) NOT NULL DEFAULT 'silent',
    log_file_level varchar(255) NOT NULL DEFAULT 'silent',
    log_file_max_file_size integer NOT NULL DEFAULT 50,
    log_file_number_of_files integer NOT NULL DEFAULT 5,
    log_database_level varchar(255) NOT NULL DEFAULT 'silent',
    log_loki_level varchar(255) NOT NULL DEFAULT 'silent',
    log_loki_interval integer NOT NULL DEFAULT 60,
    log_loki_address varchar(255),
    log_loki_username varchar(255),
    log_loki_password varchar(255),
    log_oia_level varchar(255) NOT NULL DEFAULT 'silent',
    log_oia_interval integer NOT NULL DEFAULT 10,
    proxy_enabled boolean DEFAULT 0,
    proxy_port integer DEFAULT 9000,
    oibus_version varchar(255) NOT NULL,
    oibus_launcher_version varchar(255)
  , `created_by` varchar(255), `updated_by` varchar(255), `log_syslog_level` varchar(255), `log_syslog_host` varchar(255), `log_syslog_port` integer, `log_syslog_protocol` varchar(255), `forward_proxy_url` varchar(255) null, `forward_proxy_username` varchar(255) null, `forward_proxy_password` varchar(255) null, `proxy_username` varchar(255) null, `proxy_password` varchar(255) null, `auth_token_duration` varchar(255), `forward_proxy_enabled` integer, `audit_retention_duration` integer null, `https_enabled` boolean not null default '0', `https_certificate_id` varchar(255), `proxy_https_enabled` boolean not null default '0', `proxy_https_certificate_id` varchar(255), `forward_proxy_certificate_validation` varchar(255) not null default 'standard', `forward_proxy_trusted_certificate_id` varchar(255), `enable_content_endpoint` boolean not null default '0', `allowed_addresses` text not null default '[]', `content_endpoint_allowed_addresses` text not null default '[]', `proxy_allowed_addresses` text not null default '[]', `description` text null, `metrics_retention_duration` integer null, `log_database_error_retention` integer not null default '90', `log_database_info_retention` integer not null default '30', `log_database_debug_retention` integer not null default '7', `log_database_trace_retention` integer not null default '1', `content_endpoint_max_file_size` integer not null default '1024', `content_endpoint_max_content_size` integer not null default '20', `transformation_large_file_size` integer not null default '16', `transformation_max_concurrent_large_files` integer not null default '2', `transformation_max_concurrent_custom_transformers` integer not null default '3', `transformation_custom_transformer_memory` integer not null default '256', `proxy_allowed_destinations` text not null default '[]', `strict_transport_security` boolean not null default '0', `log_loki_certificate_validation` varchar(255) not null default 'standard', `log_loki_trusted_certificate_id` varchar(255), `log_syslog_certificate_validation` varchar(255) not null default 'standard', `log_syslog_trusted_certificate_id` varchar(255), `log_syslog_client_certificate_id` varchar(255), `standard_certificate_authorities` varchar(255) not null default 'bundled');
CREATE TABLE "users" (
    id char(36) PRIMARY KEY,
    created_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    updated_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    login varchar(255) NOT NULL UNIQUE,
    password varchar(255) NOT NULL,
    first_name varchar(255),
    last_name varchar(255),
    email varchar(255),
    language varchar(255),
    timezone varchar(255)
  , `created_by` varchar(255), `updated_by` varchar(255), `must_change_password` boolean not null default '0', `theme` text check (`theme` in ('light', 'dark', 'system')) not null default 'light');
CREATE TABLE "certificates" (
    id char(36) PRIMARY KEY,
    created_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    updated_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    name varchar(255) NOT NULL,
    description varchar(255),
    public_key varchar NOT NULL,
    private_key varchar NOT NULL,
    expiry varchar,
    certificate varchar NOT NULL
  , `created_by` varchar(255), `updated_by` varchar(255), `certificate_chain` varchar(255) null, `kind` varchar(255) not null default 'key-pair', `format` varchar(255) not null default 'x509', `purposes` text not null default '[]', `status` varchar(255) not null default 'active', `revoked_at` varchar(255) null, `revoked_by` varchar(255) null, `revocation_reason` text null, `origin` varchar(255) not null default 'oibus');
CREATE TABLE "registrations" (
    id char(36) PRIMARY KEY,
    created_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    updated_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    host varchar(255) NOT NULL UNIQUE,
    use_proxy boolean DEFAULT 0,
    proxy_url varchar(255),
    proxy_username varchar(255),
    proxy_password varchar(255),
    activation_code varchar(255) UNIQUE,
    check_url varchar(255) UNIQUE,
    activation_date varchar(255),
    activation_expiration_date varchar(255),
    token varchar(255),
    status varchar(255) NOT NULL DEFAULT 'NOT_REGISTERED',
    public_key varchar(255),
    private_key varchar(255),
    command_retry_interval integer,
    message_retry_interval integer,
    command_refresh_interval integer,
    `use_api_gateway` boolean, `api_gateway_header_key` varchar(255), `api_gateway_header_value` varchar(255), `api_gateway_base_endpoint` varchar(255), `created_by` varchar(255), `updated_by` varchar(255), `refresh_token` text null, `token_expiration_date` varchar(255) null, `refresh_token_expiration_date` varchar(255) null, `previous_private_key` text null, `cipher_key_rotation_date` varchar(255) null, `certificate_validation` varchar(255) not null default 'standard', `trusted_certificate_id` varchar(255) null, `proxy_certificate_validation` varchar(255) not null default 'standard', `proxy_trusted_certificate_id` varchar(255) null, `reached_authorities` text null);
CREATE TABLE "commands" (
    id char(36) PRIMARY KEY,
    created_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    updated_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    type varchar(255) NOT NULL,
    status varchar(255) NOT NULL,
    ack boolean DEFAULT 0 NOT NULL,
    retrieved_date varchar(255),
    completed_date varchar(255),
    result varchar(255),
    command_content text,
    target_version text NOT NULL,
    south_connector_id varchar(255),
    north_connector_id varchar(255),
    scan_mode_id varchar(255),
    certificate_id varchar(255),
    history_id varchar(255),
    item_id varchar(255)
  , `created_by` varchar(255), `updated_by` varchar(255), `transformer_id` varchar(255));
CREATE TABLE "oianalytics_messages" (
    id char(36) PRIMARY KEY,
    created_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    updated_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    type varchar(255) NOT NULL,
    completed_date datetime,
    error varchar(255),
    status varchar(255) NOT NULL DEFAULT 'PENDING',
    history_id varchar(255)
  , `created_by` varchar(255), `updated_by` varchar(255), "workflow_run_id" varchar(36) REFERENCES "workflow_runs" ("id") ON DELETE CASCADE, "payload" text);
CREATE TABLE "transformers" (
    id char(36) PRIMARY KEY,
    created_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    updated_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    type varchar(255) NOT NULL,
    input_type varchar(255) NOT NULL,
    output_type varchar(255) NOT NULL,
    function_name varchar(255),
    name varchar(255),
    description varchar(255),
    custom_manifest varchar(255),
    custom_code varchar(255)
  , `created_by` varchar(255), `updated_by` varchar(255), `language` varchar(255), `timeout` integer, `max_input_size` integer);
CREATE TABLE "south_connectors" (
    id char(36) PRIMARY KEY,
    created_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    updated_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    name varchar(255) NOT NULL UNIQUE,
    type varchar(255) NOT NULL,
    description varchar(255),
    enabled boolean NOT NULL,
    settings json NOT NULL
  , `created_by` varchar(255), `updated_by` varchar(255));
CREATE TABLE "north_connectors" (
    id char(36) PRIMARY KEY,
    created_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    updated_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    name varchar(255) NOT NULL UNIQUE,
    type varchar(255) NOT NULL,
    description varchar(255),
    enabled boolean NOT NULL,
    settings json NOT NULL,
    caching_trigger_schedule varchar(255) NOT NULL,
    caching_trigger_number_of_elements integer NOT NULL,
    caching_trigger_number_of_files integer NOT NULL,
    caching_throttling_run_min_delay integer,
    caching_throttling_cache_max_size integer NOT NULL,
    caching_throttling_max_number_of_elements integer NOT NULL,
    caching_error_retry_interval integer NOT NULL,
    caching_error_retry_count integer NOT NULL,
    caching_error_retention_duration integer,
    caching_archive_enabled integer NOT NULL,
    caching_archive_retention_duration integer NOT NULL, `created_by` varchar(255), `updated_by` varchar(255), `caching_error_max_size` integer not null default '0', `caching_archive_max_size` integer not null default '0', `caching_throttling_max_queued_contents` integer not null default '100', `caching_throttling_max_queued_content_size` integer not null default '64',
    FOREIGN KEY (caching_trigger_schedule) REFERENCES scan_modes(id)
  );
CREATE TABLE "history_queries" (
    id char(36) PRIMARY KEY,
    created_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    updated_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    status text DEFAULT 'PENDING' NOT NULL,
    name varchar(255) NOT NULL UNIQUE,
    description varchar(255),
    start_time datetime NOT NULL,
    end_time datetime NOT NULL,
    south_type varchar(255) NOT NULL,
    north_type varchar(255) NOT NULL,
    south_settings json NOT NULL,
    north_settings json NOT NULL,
    caching_trigger_schedule varchar(255) NOT NULL,
    caching_trigger_number_of_elements integer NOT NULL,
    caching_trigger_number_of_files integer NOT NULL,
    caching_throttling_run_min_delay integer,
    caching_throttling_cache_max_size integer NOT NULL,
    caching_throttling_max_number_of_elements integer NOT NULL,
    caching_error_retry_interval integer NOT NULL,
    caching_error_retry_count integer NOT NULL,
    caching_error_retention_duration integer,
    caching_archive_enabled integer NOT NULL,
    caching_archive_retention_duration integer NOT NULL, `created_by` varchar(255), `updated_by` varchar(255), `throttling_max_read_interval` integer, `throttling_read_delay` integer, `caching_error_max_size` integer not null default '0', `caching_archive_max_size` integer not null default '0',
    FOREIGN KEY (caching_trigger_schedule) REFERENCES scan_modes(id)
  );
CREATE TABLE history_items (
    id char(36) PRIMARY KEY,
    created_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    updated_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    history_id char(36) NOT NULL,
    name varchar(255) NOT NULL,
    enabled boolean NOT NULL,
    settings json NOT NULL, `created_by` varchar(255), `updated_by` varchar(255), `description` text null,
    FOREIGN KEY (history_id) REFERENCES history_queries(id)
  );
CREATE TABLE "south_items" (
      id char(36) PRIMARY KEY,
      created_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
      updated_at datetime DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
      connector_id char(36) NOT NULL,
      scan_mode_id char(36),
      name varchar(255) NOT NULL,
      enabled boolean NOT NULL,
      settings json NOT NULL, `created_by` varchar(255), `updated_by` varchar(255), `max_read_interval` integer, `read_delay` integer, `recovery_strategy` varchar(255) null, `start_time_offset` integer null, `end_time_offset` integer null, "created_by_workflow_id" varchar(36) REFERENCES "configuration_workflows" ("id") ON DELETE SET NULL, "disabled_reason" text, `caching_strategy` varchar(255) null, `threshold_type` varchar(255) null, `threshold` float null, `range_low` float null, `range_high` float null, `max_caching_interval` integer null, `description` text null, `empty_interval_strategy` varchar(255) null,
      FOREIGN KEY (connector_id) REFERENCES south_connectors(id),
      FOREIGN KEY (scan_mode_id) REFERENCES scan_modes(id)
    );
CREATE TABLE `_migration_v380_file_connector_hints` (`connector_id` varchar(255) not null, `item_id` varchar(255) not null, `preserve_files` integer not null, `regex` varchar(255) not null);
CREATE TABLE `south_item_groups` (`id` varchar(36), `created_at` datetime not null, `updated_at` datetime not null, `created_by` varchar(255), `updated_by` varchar(255), `name` varchar(255) not null, `south_id` varchar(36) not null, `scan_mode_id` varchar(36) not null, `max_read_interval` integer, `read_delay` integer, `recovery_strategy` varchar(255) null, `start_time_offset` integer null, `end_time_offset` integer null, `caching_strategy` varchar(255) null, `empty_interval_strategy` varchar(255) null, `threshold_type` varchar(255) null, `threshold` float null, `range_low` float null, `range_high` float null, `max_caching_interval` integer null, foreign key(`south_id`) references `south_connectors`(`id`) on delete CASCADE, foreign key(`scan_mode_id`) references `scan_modes`(`id`), primary key (`id`));
CREATE TABLE `history_query_transformers` (`id` char(36) not null, `history_id` char(36) not null, `transformer_id` char(36) not null, `options` varchar(255), foreign key(`history_id`) references `history_queries`(`id`) on delete CASCADE, foreign key(`transformer_id`) references `transformers`(`id`) on delete CASCADE, primary key (`id`));
CREATE TABLE `north_transformers` (`id` char(36) not null, `north_id` char(36) not null, `transformer_id` char(36) not null, `source_type` varchar(255), `source_api_data_source_id` varchar(255), `source_south_south_id` varchar(255) null, `source_south_group_id` varchar(255) null, `options` varchar(255), foreign key(`north_id`) references `north_connectors`(`id`) on delete CASCADE, foreign key(`transformer_id`) references `transformers`(`id`) on delete CASCADE, foreign key(`source_south_south_id`) references `south_connectors`(`id`) on delete SET NULL, foreign key(`source_south_group_id`) references `south_item_groups`(`id`) on delete SET NULL, primary key (`id`));
CREATE TABLE `group_items` (`group_id` char(36) not null, `item_id` char(36) not null, foreign key(`group_id`) references `south_item_groups`(`id`) on delete CASCADE, foreign key(`item_id`) references `south_items`(`id`) on delete CASCADE, primary key (`group_id`, `item_id`));
CREATE TABLE `north_transformers_items` (`id` char(36), `item_id` varchar(255), `group_id` varchar(255) null, `excluded` boolean not null default '0', foreign key(`id`) references `north_transformers`(`id`), foreign key(`item_id`) references `south_items`(`id`), foreign key(`group_id`) references `south_item_groups`(`id`) on delete SET NULL);
CREATE TABLE `history_query_transformers_items` (`id` char(36), `item_id` varchar(255), foreign key(`id`) references `history_query_transformers`(`id`), foreign key(`item_id`) references `history_items`(`id`));
CREATE TABLE `audit_logs` (`id` varchar(255), `entity_type` varchar(255) not null, `entity_id` varchar(255) not null, `action` varchar(255) not null, `previous_state` text null, `new_state` text null, `user_id` varchar(255) not null, `created_at` varchar(255) not null, primary key (`id`));
CREATE TABLE `configuration_workflows` (`id` varchar(36), `created_at` datetime not null, `updated_at` datetime not null, `created_by` varchar(255), `updated_by` varchar(255), `name` varchar(255) not null, `south_id` varchar(36) not null, `discovery_scope` text not null, `identity_key_fields` text not null, `field_processes` text not null default '[]', `added_fields` text not null default '[]', `eligibility_filter` text not null, `item_field_mapping` text null, `push_to_oi_analytics` boolean not null default '0', `pushed_fields` text not null default '[]', `scan_mode_id` varchar(36) null, `enabled` boolean not null default '1', `description` text null, foreign key(`south_id`) references `south_connectors`(`id`) on delete CASCADE, foreign key(`scan_mode_id`) references `scan_modes`(`id`) on delete SET NULL, primary key (`id`));
CREATE TABLE `workflow_runs` (`id` varchar(36), `workflow_id` varchar(36) not null, `trigger_type` varchar(255) not null, `status` varchar(255) not null, `started_at` datetime not null, `completed_at` datetime null, `discovered_count` integer not null default '0', `eligible_count` integer not null default '0', `created_count` integer not null default '0', `updated_count` integer not null default '0', `disabled_count` integer not null default '0', `pushed_count` integer not null default '0', `payload` text null, `error` text null, `triggered_by` varchar(255) null, foreign key(`workflow_id`) references `configuration_workflows`(`id`) on delete CASCADE, primary key (`id`));
CREATE TABLE `item_point_metadata` (`id` varchar(36), `workflow_id` varchar(36) not null, `south_item_id` varchar(36) not null, `discovered_entry_key` text not null, `discovered_metadata` text not null, `status` varchar(255) not null default 'active', `orphaned_at` datetime null, foreign key(`workflow_id`) references `configuration_workflows`(`id`) on delete CASCADE, foreign key(`south_item_id`) references `south_items`(`id`) on delete CASCADE, primary key (`id`));
CREATE TABLE `registration_command_permissions` (`registration_id` varchar(36) not null, `command_type` varchar(255) not null, `allowed` boolean not null, foreign key(`registration_id`) references `registrations`(`id`) on delete CASCADE, primary key (`registration_id`, `command_type`));
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (1, 'v3.0-initial-setup.ts', 1, 1796992986697);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (2, 'v3.1.0-initial-setup-fix.ts', 1, 1796992986700);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (3, 'v3.1.1-add-certificates-table.ts', 1, 1796992986700);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (4, 'v3.1.1-add-history-overlap.ts', 1, 1796992986700);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (5, 'v3.2.0-oia-registration.ts', 1, 1796992986708);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (6, 'v3.2.1-oracle-thick-mode.ts', 1, 1796992986708);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (7, 'v3.3.1-oia-registration.ts', 1, 1796992986708);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (8, 'v3.3.5-add-opcua-read-timeout.ts', 1, 1796992986709);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (9, 'v3.3.7-add-oia-message.ts', 1, 1796992986709);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (10, 'v3.3.12-add-azure-blob-proxy.ts', 1, 1796992986709);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (11, 'v3.5.0.ts', 1, 1796992986736);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (12, 'v3.6.0.ts', 1, 1796992986752);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (13, 'v3.6.3.ts', 1, 1796992986752);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (14, 'v3.6.8.ts', 1, 1796992986752);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (15, 'v3.7.0.ts', 1, 1796992986755);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (16, 'v3.7.1.ts', 1, 1796992986791);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (17, 'v3.7.2.ts', 1, 1796992986791);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (18, 'v3.7.4.ts', 1, 1796992986791);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (19, 'v3.7.8.ts', 1, 1796992986805);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (20, 'v3.7.9.ts', 1, 1796992986805);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (21, 'v3.7.11.ts', 1, 1796992986805);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (22, 'v3.8.0.ts', 1, 1796992986840);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (23, 'v3.8.0_1.ts', 1, 1796992986840);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (24, 'v3.8.3_1.ts', 1, 1796992986841);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (25, 'v3.9.0.ts', 1, 1796992986847);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (26, 'v3.9.0_1.ts', 1, 1796992986847);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (27, 'v3.9.0_2.ts', 1, 1796992986847);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (28, 'v3.9.2.ts', 1, 1796992986848);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (29, 'v3.9.5.ts', 1, 1796992986848);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (30, 'v4.0.0.ts', 1, 1796992986924);
INSERT INTO "migrations" ("id", "name", "batch", "migration_time") VALUES (31, 'v4.0.0_1.ts', 1, 1796992986927);
INSERT INTO "migrations_lock" ("index", "is_locked") VALUES (1, 0);
INSERT INTO "scan_modes" ("id", "name", "description", "cron", "created_at", "updated_at", "created_by", "updated_by", "type", "interval", "activation_window") VALUES ('scanModeId1', 'scanMode1', 'my first scanMode', '* * * * * *', '', '', '', '', NULL, NULL, NULL);
INSERT INTO "scan_modes" ("id", "name", "description", "cron", "created_at", "updated_at", "created_by", "updated_by", "type", "interval", "activation_window") VALUES ('scanModeId2', 'scanMode2', 'my second scanMode', '0 * * * * *', '', '', '', '', NULL, NULL, NULL);
INSERT INTO "scan_modes" ("id", "name", "description", "cron", "created_at", "updated_at", "created_by", "updated_by", "type", "interval", "activation_window") VALUES ('subscription', 'Subscription', 'Subscription', 'subscription', '', '', '', '', NULL, NULL, NULL);
INSERT INTO "engines" ("id", "created_at", "updated_at", "name", "port", "log_console_level", "log_file_level", "log_file_max_file_size", "log_file_number_of_files", "log_database_level", "log_loki_level", "log_loki_interval", "log_loki_address", "log_loki_username", "log_loki_password", "log_oia_level", "log_oia_interval", "proxy_enabled", "proxy_port", "oibus_version", "oibus_launcher_version", "created_by", "updated_by", "log_syslog_level", "log_syslog_host", "log_syslog_port", "log_syslog_protocol", "forward_proxy_url", "forward_proxy_username", "forward_proxy_password", "proxy_username", "proxy_password", "auth_token_duration", "forward_proxy_enabled", "audit_retention_duration", "https_enabled", "https_certificate_id", "proxy_https_enabled", "proxy_https_certificate_id", "forward_proxy_certificate_validation", "forward_proxy_trusted_certificate_id", "enable_content_endpoint", "allowed_addresses", "content_endpoint_allowed_addresses", "proxy_allowed_addresses", "description", "metrics_retention_duration", "log_database_error_retention", "log_database_info_retention", "log_database_debug_retention", "log_database_trace_retention", "content_endpoint_max_file_size", "content_endpoint_max_content_size", "transformation_large_file_size", "transformation_max_concurrent_large_files", "transformation_max_concurrent_custom_transformers", "transformation_custom_transformer_memory", "proxy_allowed_destinations", "strict_transport_security", "log_loki_certificate_validation", "log_loki_trusted_certificate_id", "log_syslog_certificate_validation", "log_syslog_trusted_certificate_id", "log_syslog_client_certificate_id") VALUES ('oibusId1', '', '', 'OIBus', 2223, 'info', 'info', 50, 5, 'info', 'info', 60, 'http://localhost:8080', '', 'test', 'info', 10, 1, 9000, '3.4.9', '3.4.9', '', '', 'info', 'syslog.example.com', 514, 'udp4', 'http://forward-proxy:3128', 'proxy-user', 'encrypted-proxy-password', 'proxy-server-user', 'encrypted-proxy-server-password', '7d', 1, NULL, 0, NULL, 0, NULL, 'standard', NULL, 1, '[{"address":"192.168.1.0/24","description":"Plant network"}]', '[{"address":"10.0.0.12","description":"MES"}]', '[{"address":"192.168.2.0/24","description":"Devices"}]', 'OIBus of the test plant', 30, 90, 30, 7, 1, 512, 50, 32, 4, 6, 512, '[{"host":"*","port":null,"description":"Every destination, allowed by the upgrade to OIBus 4.0"}]', 0, 'standard', NULL, 'standard', NULL, NULL);
INSERT INTO "users" ("id", "created_at", "updated_at", "login", "password", "first_name", "last_name", "email", "language", "timezone", "created_by", "updated_by", "must_change_password", "theme") VALUES ('user1', '', '', 'admin', 'password', NULL, NULL, NULL, 'en', 'Europe/Paris', '', '', 0, 'light');
INSERT INTO "users" ("id", "created_at", "updated_at", "login", "password", "first_name", "last_name", "email", "language", "timezone", "created_by", "updated_by", "must_change_password", "theme") VALUES ('user2', '', '', 'secondUser', 'password', 'first name', 'last name', 'email', 'fr', 'Europe/Paris', '', '', 0, 'dark');
INSERT INTO "certificates" ("id", "created_at", "updated_at", "name", "description", "public_key", "private_key", "expiry", "certificate", "created_by", "updated_by", "certificate_chain", "kind", "format", "purposes", "status", "revoked_at", "revoked_by", "revocation_reason") VALUES ('certificate1', '', '', 'Certificate 1', '', 'public key', 'private key', '2020-03-15T00:00:00.000Z', 'certificate', '', '', NULL, 'key-pair', 'x509', '["server-authentication","client-authentication"]', 'active', NULL, NULL, NULL);
INSERT INTO "certificates" ("id", "created_at", "updated_at", "name", "description", "public_key", "private_key", "expiry", "certificate", "created_by", "updated_by", "certificate_chain", "kind", "format", "purposes", "status", "revoked_at", "revoked_by", "revocation_reason") VALUES ('certificate2', '', '', 'Certificate 2', '', 'public key', 'private key', '2020-03-20T00:00:00.000Z', 'certificate', '', '', NULL, 'key-pair', 'x509', '["server-authentication","client-authentication"]', 'active', NULL, NULL, NULL);
INSERT INTO "registrations" ("id", "created_at", "updated_at", "host", "use_proxy", "proxy_url", "proxy_username", "proxy_password", "activation_code", "check_url", "activation_date", "activation_expiration_date", "token", "status", "public_key", "private_key", "command_retry_interval", "message_retry_interval", "command_refresh_interval", "use_api_gateway", "api_gateway_header_key", "api_gateway_header_value", "api_gateway_base_endpoint", "created_by", "updated_by", "refresh_token", "token_expiration_date", "refresh_token_expiration_date", "previous_private_key", "cipher_key_rotation_date", "certificate_validation", "trusted_certificate_id", "proxy_certificate_validation", "proxy_trusted_certificate_id") VALUES ('registrationId1', '', '', 'http://localhost:4200', 0, NULL, NULL, NULL, '123ABC', '', '2020-03-20T00:00:00.000Z', '2020-03-15T00:00:00.000Z', 'token', 'REGISTERED', 'public key', 'private key', 5, 5, 10, 0, NULL, NULL, NULL, '', '', 'refresh token', '2020-03-25T00:00:00.000Z', '2021-01-02T00:00:00.000Z', NULL, '2021-04-02T00:00:00.000Z', 'standard', NULL, 'standard', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId1', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'update-version', 'RUNNING', 0, '2020-03-15T00:00:00.000Z', '', 'ok', '{"version":"v3.5.0-beta","assetId":"assetId","backupFolders":"cache/*","updateLauncher":false}', '3.4.9', NULL, NULL, NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId2', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'update-engine-general', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', '{"name":"updated OIBus","description":"updated description"}', '3.4.9', NULL, NULL, NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId3', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'restart-engine', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', NULL, '3.4.9', NULL, NULL, NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId4', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'update-scan-mode', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', '{"name":"my new scan mode","description":"another scan mode","type":"cron","cron":"0 * * * * *","interval":null,"activationWindow":null}', '3.4.9', NULL, NULL, 'scanModeId1', NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId5', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'update-south', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', '{"name":"South 1","type":"folder-scanner","description":"my folder scanner","enabled":true,"settings":{"inputFolder":"input","username":null,"password":null,"domain":null},"items":[{"id":"newSouthItemFromConnectorId","name":"my new item from south connector","description":null,"enabled":true,"settings":{"regex":"*","minAge":100,"preserveFiles":true,"ignoreModifiedDate":false,"maxFiles":0,"maxSize":0,"recursive":false},"scanModeId":"scanModeId2","scanModeName":null,"groupId":null,"groupName":null,"maxReadInterval":null,"readDelay":null,"startTimeOffset":0,"endTimeOffset":0,"recoveryStrategy":null,"emptyIntervalStrategy":null,"cachingStrategy":null,"thresholdType":null,"threshold":null,"rangeLow":null,"rangeHigh":null,"maxCachingInterval":null}],"groups":[],"configurationWorkflows":[]}', '3.4.9', 'southId1', NULL, NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId6', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'update-north', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', '{"name":"North 1","type":"file-writer","description":"my file writer","enabled":true,"settings":{"outputFolder":"output-folder","username":null,"password":null,"domain":null},"caching":{"trigger":{"scanModeId":"scanModeId1","scanModeName":null,"numberOfElements":1000,"numberOfFiles":1},"throttling":{"runMinDelay":200,"maxSize":30,"maxNumberOfElements":10000,"maxQueuedContents":100,"maxQueuedContentSize":64},"error":{"retryInterval":1000,"retryCount":3,"retentionDuration":24,"maxSize":0},"archive":{"enabled":false,"retentionDuration":0,"maxSize":0}},"transformers":[{"id":"northTransformerId4","transformerId":"transformerId1","options":{},"source":{"type":"south","southId":"southId1","items":[{"id":"southItemId1","name":"item1","enabled":true}]}},{"id":"northTransformerId5","transformerId":"transformerId2","options":{},"source":{"type":"oibus-api","dataSourceId":"dataSourceId"}}]}', '3.4.9', NULL, 'northId1', NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId7', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'delete-scan-mode', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', NULL, '3.4.9', NULL, NULL, 'scanModeId1', NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId8', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'delete-south', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', NULL, '3.4.9', 'southId1', NULL, NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId9', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'delete-north', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', NULL, '3.4.9', NULL, 'northId1', NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId10', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'create-scan-mode', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', '{"name":"my new scan mode","description":"another scan mode","type":"cron","cron":"0 * * * * *","interval":null,"activationWindow":null}', '3.4.9', NULL, NULL, NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId11', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'create-south', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', '{"name":"South 1","type":"folder-scanner","description":"my folder scanner","enabled":true,"settings":{"inputFolder":"input","username":null,"password":null,"domain":null},"items":[{"id":"newSouthItemFromConnectorId","name":"my new item from south connector","description":null,"enabled":true,"settings":{"regex":"*","minAge":100,"preserveFiles":true,"ignoreModifiedDate":false,"maxFiles":0,"maxSize":0,"recursive":false},"scanModeId":"scanModeId2","scanModeName":null,"groupId":null,"groupName":null,"maxReadInterval":null,"readDelay":null,"startTimeOffset":0,"endTimeOffset":0,"recoveryStrategy":null,"emptyIntervalStrategy":null,"cachingStrategy":null,"thresholdType":null,"threshold":null,"rangeLow":null,"rangeHigh":null,"maxCachingInterval":null}],"groups":[],"configurationWorkflows":[]}', '3.4.9', NULL, NULL, NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId12', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'create-north', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', '{"name":"North 1","type":"file-writer","description":"my file writer","enabled":true,"settings":{"outputFolder":"output-folder","username":null,"password":null,"domain":null},"caching":{"trigger":{"scanModeId":"scanModeId1","scanModeName":null,"numberOfElements":1000,"numberOfFiles":1},"throttling":{"runMinDelay":200,"maxSize":30,"maxNumberOfElements":10000,"maxQueuedContents":100,"maxQueuedContentSize":64},"error":{"retryInterval":1000,"retryCount":3,"retentionDuration":24,"maxSize":0},"archive":{"enabled":false,"retentionDuration":0,"maxSize":0}},"transformers":[{"id":"northTransformerId4","transformerId":"transformerId1","options":{},"source":{"type":"south","southId":"southId1","items":[{"id":"southItemId1","name":"item1","enabled":true}]}},{"id":"northTransformerId5","transformerId":"transformerId2","options":{},"source":{"type":"oibus-api","dataSourceId":"dataSourceId"}}]}', '3.4.9', NULL, NULL, NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId13', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'restart-engine', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', NULL, '3.4.9', NULL, NULL, NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId14', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'restart-engine', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', NULL, '3.4.9', NULL, NULL, NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('commandId15', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'create-or-update-south-items-from-csv', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', '{"deleteItemsNotPresent":false,"csvContent":"","delimiter":","}', '3.4.9', 'southId1', NULL, NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "commands" ("id", "created_at", "updated_at", "type", "status", "ack", "retrieved_date", "completed_date", "result", "command_content", "target_version", "south_connector_id", "north_connector_id", "scan_mode_id", "certificate_id", "history_id", "item_id", "created_by", "updated_by", "transformer_id") VALUES ('newCommandId16', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'update-registration-settings', 'RETRIEVED', 0, '2020-03-15T00:00:00.000Z', '', 'ok', '{"commandRefreshInterval":15,"commandRetryInterval":5,"messageRetryInterval":5,"commandPermissions":{"updateVersion":true,"operate":true,"configureEngine":true,"configureDataFlow":true,"configureCustomCode":true,"manageAccess":true,"manageRegistration":true,"connectToDataSources":true,"manageCache":true,"diagnostics":true,"setpoint":true}}', '3.4.9', NULL, NULL, NULL, NULL, NULL, NULL, '', '', NULL);
INSERT INTO "oianalytics_messages" ("id", "created_at", "updated_at", "type", "completed_date", "error", "status", "history_id", "created_by", "updated_by", "workflow_run_id", "payload") VALUES ('messageId1', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'full-config', NULL, NULL, 'PENDING', NULL, 'system', 'system', NULL, NULL);
INSERT INTO "oianalytics_messages" ("id", "created_at", "updated_at", "type", "completed_date", "error", "status", "history_id", "created_by", "updated_by", "workflow_run_id", "payload") VALUES ('messageId2', '2021-01-02T00:00:00.000Z', '2021-01-02T00:00:00.000Z', 'full-config', NULL, NULL, 'PENDING', NULL, 'system', 'system', NULL, NULL);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('scS2uY', '2026-12-11T12:43:06.831Z', '2026-12-11T12:43:06.831Z', 'standard', 'file', 'mqtt', 'file-to-mqtt', NULL, NULL, NULL, NULL, 'system', 'system', NULL, NULL, NULL);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('jbYCPT', '2026-12-11T12:43:06.831Z', '2026-12-11T12:43:06.831Z', 'standard', 'file', 'record-list', 'file-to-record-list', NULL, NULL, NULL, NULL, 'system', 'system', NULL, NULL, NULL);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('x4QVaE', '2026-12-11T12:43:06.831Z', '2026-12-11T12:43:06.831Z', 'standard', 'file', 'file', 'file-to-file', NULL, NULL, NULL, NULL, 'system', 'system', NULL, NULL, NULL);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('xezeKT', '2026-12-11T12:43:06.831Z', '2026-12-11T12:43:06.831Z', 'standard', 'record-list', 'modbus', 'record-list-to-modbus', NULL, NULL, NULL, NULL, 'system', 'system', NULL, NULL, NULL);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('Gq7329', '2026-12-11T12:43:06.831Z', '2026-12-11T12:43:06.831Z', 'standard', 'record-list', 'mqtt', 'record-list-to-mqtt', NULL, NULL, NULL, NULL, 'system', 'system', NULL, NULL, NULL);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('9qhUTf', '2026-12-11T12:43:06.831Z', '2026-12-11T12:43:06.831Z', 'standard', 'record-list', 'oianalytics', 'record-list-to-oianalytics', NULL, NULL, NULL, NULL, 'system', 'system', NULL, NULL, NULL);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('MJPlBK', '2026-12-11T12:43:06.831Z', '2026-12-11T12:43:06.831Z', 'standard', 'record-list', 'opcua', 'record-list-to-opcua', NULL, NULL, NULL, NULL, 'system', 'system', NULL, NULL, NULL);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('gjjOsB', '2026-12-11T12:43:06.849Z', '2026-12-11T12:43:06.849Z', 'standard', 'record-list', 'file', 'record-list-to-file', NULL, NULL, NULL, NULL, 'system', 'system', NULL, NULL, NULL);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('transformerId1', '2026-12-11T12:43:06.946Z', '2026-12-11T12:43:06.946Z', 'custom', 'record-list', 'file', NULL, 'my transformer 1', 'description', '{"type":"object","key":"transformers.options","translationKey":"","attributes":[],"enablingConditions":[],"validators":[],"displayProperties":{"visible":true,"wrapInBox":false}}', 'console.log("Hello World");', NULL, NULL, 'javascript', 2000, 64);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('transformerId2', '2026-12-11T12:43:06.947Z', '2026-12-11T12:43:06.947Z', 'custom', 'file', 'file', NULL, 'my transformer 2', 'description', '{"type":"object","key":"transformers.options","translationKey":"","attributes":[],"enablingConditions":[],"validators":[],"displayProperties":{"visible":true,"wrapInBox":false}}', 'console.log("Hello World");', NULL, NULL, 'javascript', 2000, 64);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('transformerId3', '2026-12-11T12:43:06.947Z', '2026-12-11T12:43:06.947Z', 'custom', 'record-list', 'mqtt', NULL, 'my transformer 3', 'description', '{"type":"object","key":"transformers.options","translationKey":"","attributes":[],"enablingConditions":[],"validators":[],"displayProperties":{"visible":true,"wrapInBox":false}}', 'console.log("Hello World");', NULL, NULL, 'javascript', 2000, 64);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('V6xl4y', '2026-12-11T12:43:06.975Z', '2026-12-11T12:43:06.975Z', 'standard', 'file', 'modbus', 'file-to-modbus', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('AkXnou', '2026-12-11T12:43:06.976Z', '2026-12-11T12:43:06.976Z', 'standard', 'file', 'opcua', 'file-to-opcua', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
INSERT INTO "transformers" ("id", "created_at", "updated_at", "type", "input_type", "output_type", "function_name", "name", "description", "custom_manifest", "custom_code", "created_by", "updated_by", "language", "timeout", "max_input_size") VALUES ('wF9bvw', '2026-12-11T12:43:06.977Z', '2026-12-11T12:43:06.977Z', 'standard', 'file', 'oianalytics', 'file-to-oianalytics', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
INSERT INTO "south_connectors" ("id", "created_at", "updated_at", "name", "type", "description", "enabled", "settings", "created_by", "updated_by") VALUES ('southId1', '2026-12-11T12:43:06.948Z', '2026-12-11T12:43:06.948Z', 'South 1', 'folder-scanner', 'my folder scanner', 1, '{"inputFolder":"input","username":null,"password":null,"domain":null}', NULL, NULL);
INSERT INTO "south_connectors" ("id", "created_at", "updated_at", "name", "type", "description", "enabled", "settings", "created_by", "updated_by") VALUES ('southId2', '2026-12-11T12:43:06.951Z', '2026-12-11T12:43:06.951Z', 'South 2', 'mssql', 'my MSSQL south connector', 0, '{"connectionSettings":{"host":"host","port":1433,"connectionTimeout":1000,"database":"database","username":"oibus","password":"pass","domain":"domain","encryption":true,"trustServerCertificate":true,"idleTimeout":30000},"maxParallelRun":1}', NULL, NULL);
INSERT INTO "south_connectors" ("id", "created_at", "updated_at", "name", "type", "description", "enabled", "settings", "created_by", "updated_by") VALUES ('southId3', '2026-12-11T12:43:06.952Z', '2026-12-11T12:43:06.952Z', 'South 3', 'opcua', 'my OPCUA south connector', 1, '{"url":"opc.tcp://localhost:666/OPCUA/SimulationServer","connectionTimeout":15000,"retryInterval":10000,"readTimeout":15000,"maxParallelRun":1,"subscription":{"publishingInterval":150,"maxKeepAliveCount":10,"numberOfMessageBeforeFlush":1000,"delayBetweenFlush":1000},"authentication":{"type":"none"},"securityMode":"none","securityPolicy":"none","keepSessionAlive":false}', NULL, NULL);
INSERT INTO "north_connectors" ("id", "created_at", "updated_at", "name", "type", "description", "enabled", "settings", "caching_trigger_schedule", "caching_trigger_number_of_elements", "caching_trigger_number_of_files", "caching_throttling_run_min_delay", "caching_throttling_cache_max_size", "caching_throttling_max_number_of_elements", "caching_error_retry_interval", "caching_error_retry_count", "caching_error_retention_duration", "caching_archive_enabled", "caching_archive_retention_duration", "created_by", "updated_by", "caching_error_max_size", "caching_archive_max_size", "caching_throttling_max_queued_contents", "caching_throttling_max_queued_content_size") VALUES ('northId1', '2026-12-11T12:43:06.955Z', '2026-12-11T12:43:06.955Z', 'North 1', 'file-writer', 'my file writer', 1, '{"outputFolder":"output-folder","username":null,"password":null,"domain":null}', 'scanModeId1', 250, 1, 200, 30, 10000, 1000, 3, 24, 0, 72, NULL, NULL, 0, 0, 100, 64);
INSERT INTO "north_connectors" ("id", "created_at", "updated_at", "name", "type", "description", "enabled", "settings", "caching_trigger_schedule", "caching_trigger_number_of_elements", "caching_trigger_number_of_files", "caching_throttling_run_min_delay", "caching_throttling_cache_max_size", "caching_throttling_max_number_of_elements", "caching_error_retry_interval", "caching_error_retry_count", "caching_error_retention_duration", "caching_archive_enabled", "caching_archive_retention_duration", "created_by", "updated_by", "caching_error_max_size", "caching_archive_max_size", "caching_throttling_max_queued_contents", "caching_throttling_max_queued_content_size") VALUES ('northId2', '2026-12-11T12:43:06.959Z', '2026-12-11T12:43:06.959Z', 'North 2', 'oianalytics', 'my oianalytics', 0, '{"useOiaModule":true,"timeout":5000,"compress":true}', 'scanModeId2', 1000, 1, 200, 30, 10000, 1000, 1, 24, 0, 72, NULL, NULL, 0, 0, 100, 64);
INSERT INTO "history_queries" ("id", "created_at", "updated_at", "status", "name", "description", "start_time", "end_time", "south_type", "north_type", "south_settings", "north_settings", "caching_trigger_schedule", "caching_trigger_number_of_elements", "caching_trigger_number_of_files", "caching_throttling_run_min_delay", "caching_throttling_cache_max_size", "caching_throttling_max_number_of_elements", "caching_error_retry_interval", "caching_error_retry_count", "caching_error_retention_duration", "caching_archive_enabled", "caching_archive_retention_duration", "created_by", "updated_by", "throttling_max_read_interval", "throttling_read_delay", "caching_error_max_size", "caching_archive_max_size") VALUES ('historyId1', '2026-12-11T12:43:06.959Z', '2026-12-11T12:43:06.959Z', 'RUNNING', 'my first History Query', 'description', '2020-03-15T00:00:00.000Z', '2020-03-20T00:00:00.000Z', 'mssql', 'oianalytics', '{"connectionSettings":{"host":"host","port":1433,"connectionTimeout":1000,"database":"database","username":"oibus","password":"pass","domain":"domain","encryption":true,"trustServerCertificate":true,"idleTimeout":30000},"maxParallelRun":1}', '{"useOiaModule":true,"timeout":5000,"compress":true}', 'scanModeId1', 100, 1, 200, 10000, 1000, 1000, 3, 24, 1, 1000, NULL, NULL, 3600, 200, 0, 0);
INSERT INTO "history_queries" ("id", "created_at", "updated_at", "status", "name", "description", "start_time", "end_time", "south_type", "north_type", "south_settings", "north_settings", "caching_trigger_schedule", "caching_trigger_number_of_elements", "caching_trigger_number_of_files", "caching_throttling_run_min_delay", "caching_throttling_cache_max_size", "caching_throttling_max_number_of_elements", "caching_error_retry_interval", "caching_error_retry_count", "caching_error_retention_duration", "caching_archive_enabled", "caching_archive_retention_duration", "created_by", "updated_by", "throttling_max_read_interval", "throttling_read_delay", "caching_error_max_size", "caching_archive_max_size") VALUES ('historyId2', '2026-12-11T12:43:06.963Z', '2026-12-11T12:43:06.963Z', 'PENDING', 'My second History Query', 'description', '2020-03-15T00:00:00.000Z', '2020-03-20T00:00:00.000Z', 'mssql', 'file-writer', '{"connectionSettings":{"host":"host","port":1433,"connectionTimeout":1000,"database":"database","username":"oibus","password":"pass","domain":"domain","encryption":true,"trustServerCertificate":true,"idleTimeout":30000},"maxParallelRun":1}', '{"outputFolder":"output-folder","username":null,"password":null,"domain":null}', 'scanModeId1', 100, 0, 200, 10000, 1000, 1000, 3, 24, 1, 1000, NULL, NULL, 3600, 200, 0, 0);
INSERT INTO "history_items" ("id", "created_at", "updated_at", "history_id", "name", "enabled", "settings", "created_by", "updated_by", "description") VALUES ('historyQueryItem1', '2026-12-11T12:43:06.960Z', '2026-12-11T12:43:06.960Z', 'historyId1', 'item1', 1, '{"query":"SELECT * FROM table1","requestTimeout":5000,"trackingInstant":{"trackInstant":false}}', NULL, NULL, NULL);
INSERT INTO "history_items" ("id", "created_at", "updated_at", "history_id", "name", "enabled", "settings", "created_by", "updated_by", "description") VALUES ('historyQueryItem2', '2026-12-11T12:43:06.960Z', '2026-12-11T12:43:06.960Z', 'historyId1', 'item2', 1, '{"query":"SELECT * FROM table2","requestTimeout":5000,"trackingInstant":{"trackInstant":false}}', NULL, NULL, NULL);
INSERT INTO "history_items" ("id", "created_at", "updated_at", "history_id", "name", "enabled", "settings", "created_by", "updated_by", "description") VALUES ('historyQueryItem3', '2026-12-11T12:43:06.964Z', '2026-12-11T12:43:06.964Z', 'historyId2', 'item3', 1, '{"query":"SELECT * FROM table3","requestTimeout":5000,"trackingInstant":{"trackInstant":false}}', NULL, NULL, 'Flow of the reactor outlet');
INSERT INTO "south_items" ("id", "created_at", "updated_at", "connector_id", "scan_mode_id", "name", "enabled", "settings", "created_by", "updated_by", "max_read_interval", "read_delay", "recovery_strategy", "start_time_offset", "end_time_offset", "created_by_workflow_id", "disabled_reason", "caching_strategy", "threshold_type", "threshold", "range_low", "range_high", "max_caching_interval", "description", "empty_interval_strategy") VALUES ('southItemId1', '2026-12-11T12:43:06.949Z', '2026-12-11T12:43:06Z', 'southId1', 'scanModeId1', 'item1', 0, '{}', NULL, 'fixture', NULL, NULL, NULL, 0, 0, 'fixtureLocalWorkflow', 'Not found by the last discovery', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
INSERT INTO "south_items" ("id", "created_at", "updated_at", "connector_id", "scan_mode_id", "name", "enabled", "settings", "created_by", "updated_by", "max_read_interval", "read_delay", "recovery_strategy", "start_time_offset", "end_time_offset", "created_by_workflow_id", "disabled_reason", "caching_strategy", "threshold_type", "threshold", "range_low", "range_high", "max_caching_interval", "description", "empty_interval_strategy") VALUES ('southItemId2', '2026-12-11T12:43:06.950Z', '2026-12-11T12:43:06Z', 'southId1', 'scanModeId1', 'item2', 1, '{}', NULL, 'fixture', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
INSERT INTO "south_items" ("id", "created_at", "updated_at", "connector_id", "scan_mode_id", "name", "enabled", "settings", "created_by", "updated_by", "max_read_interval", "read_delay", "recovery_strategy", "start_time_offset", "end_time_offset", "created_by_workflow_id", "disabled_reason", "caching_strategy", "threshold_type", "threshold", "range_low", "range_high", "max_caching_interval", "description", "empty_interval_strategy") VALUES ('southItemId3', '2026-12-11T12:43:06.951Z', '2026-12-11T12:43:06.951Z', 'southId2', 'scanModeId1', 'item3', 1, '{"query":"SELECT * FROM table","requestTimeout":5000,"trackingInstant":{"trackInstant":false}}', NULL, NULL, 3600, 200, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Temperature of the reactor inlet', NULL);
INSERT INTO "south_items" ("id", "created_at", "updated_at", "connector_id", "scan_mode_id", "name", "enabled", "settings", "created_by", "updated_by", "max_read_interval", "read_delay", "recovery_strategy", "start_time_offset", "end_time_offset", "created_by_workflow_id", "disabled_reason", "caching_strategy", "threshold_type", "threshold", "range_low", "range_high", "max_caching_interval", "description", "empty_interval_strategy") VALUES ('southItemId4', '2026-12-11T12:43:06.952Z', '2026-12-11T12:43:06.952Z', 'southId2', 'scanModeId1', 'item4', 1, '{"query":"SELECT * FROM table","requestTimeout":5000,"trackingInstant":{"trackInstant":false}}', NULL, NULL, 3600, 200, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
INSERT INTO "south_items" ("id", "created_at", "updated_at", "connector_id", "scan_mode_id", "name", "enabled", "settings", "created_by", "updated_by", "max_read_interval", "read_delay", "recovery_strategy", "start_time_offset", "end_time_offset", "created_by_workflow_id", "disabled_reason", "caching_strategy", "threshold_type", "threshold", "range_low", "range_high", "max_caching_interval", "description", "empty_interval_strategy") VALUES ('southItemId5', '2026-12-11T12:43:06.953Z', '2026-12-11T12:43:06.953Z', 'southId3', 'scanModeId1', 'opcua ha', 1, '{"mode":"ha"}', NULL, NULL, 3600, 200, NULL, 10, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
INSERT INTO "south_items" ("id", "created_at", "updated_at", "connector_id", "scan_mode_id", "name", "enabled", "settings", "created_by", "updated_by", "max_read_interval", "read_delay", "recovery_strategy", "start_time_offset", "end_time_offset", "created_by_workflow_id", "disabled_reason", "caching_strategy", "threshold_type", "threshold", "range_low", "range_high", "max_caching_interval", "description", "empty_interval_strategy") VALUES ('southItemId6', '2026-12-11T12:43:06.953Z', '2026-12-11T12:43:06.953Z', 'southId3', 'subscription', 'opcua sub', 1, '{"mode":"da"}', NULL, NULL, 3600, 200, NULL, 10, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
INSERT INTO "south_items" ("id", "created_at", "updated_at", "connector_id", "scan_mode_id", "name", "enabled", "settings", "created_by", "updated_by", "max_read_interval", "read_delay", "recovery_strategy", "start_time_offset", "end_time_offset", "created_by_workflow_id", "disabled_reason", "caching_strategy", "threshold_type", "threshold", "range_low", "range_high", "max_caching_interval", "description", "empty_interval_strategy") VALUES ('southItemId7', '2026-12-11T12:43:06.954Z', '2026-12-11T12:43:06.954Z', 'southId3', 'scanModeId2', 'opcua da', 1, '{"mode":"da"}', NULL, NULL, 3600, 200, NULL, 10, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
INSERT INTO "south_items" ("id", "created_at", "updated_at", "connector_id", "scan_mode_id", "name", "enabled", "settings", "created_by", "updated_by", "max_read_interval", "read_delay", "recovery_strategy", "start_time_offset", "end_time_offset", "created_by_workflow_id", "disabled_reason", "caching_strategy", "threshold_type", "threshold", "range_low", "range_high", "max_caching_interval", "description", "empty_interval_strategy") VALUES ('southItemId8', '2026-12-11T12:43:06.954Z', '2026-12-11T12:43:06.954Z', 'southId3', 'scanModeId1', 'opcua ha 2', 1, '{"mode":"ha"}', NULL, NULL, 3600, 200, NULL, 10, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
INSERT INTO "south_item_groups" ("id", "created_at", "updated_at", "created_by", "updated_by", "name", "south_id", "scan_mode_id", "max_read_interval", "read_delay", "recovery_strategy", "start_time_offset", "end_time_offset", "caching_strategy", "empty_interval_strategy", "threshold_type", "threshold", "range_low", "range_high", "max_caching_interval") VALUES ('fixtureGroup', '2026-12-11T12:43:06Z', '2026-12-11T12:43:06Z', 'fixture', 'fixture', 'Fixture group', 'southId1', 'scanModeId1', 3600, 200, 'oldest', 0, 0, 'threshold', 'keep', 'absolute', 1, NULL, NULL, 60000);
INSERT INTO "history_query_transformers" ("id", "history_id", "transformer_id", "options") VALUES ('historyTransformerId1', 'historyId1', 'transformerId1', '{}');
INSERT INTO "history_query_transformers" ("id", "history_id", "transformer_id", "options") VALUES ('historyTransformerId2', 'historyId1', 'transformerId2', '{}');
INSERT INTO "north_transformers" ("id", "north_id", "transformer_id", "source_type", "source_api_data_source_id", "source_south_south_id", "source_south_group_id", "options") VALUES ('northTransformerId1', 'northId1', 'transformerId1', 'south', NULL, 'southId1', NULL, '{}');
INSERT INTO "north_transformers" ("id", "north_id", "transformer_id", "source_type", "source_api_data_source_id", "source_south_south_id", "source_south_group_id", "options") VALUES ('northTransformerId2', 'northId1', 'transformerId2', 'oibus-api', 'dataSourceId1', NULL, NULL, '{}');
INSERT INTO "north_transformers" ("id", "north_id", "transformer_id", "source_type", "source_api_data_source_id", "source_south_south_id", "source_south_group_id", "options") VALUES ('northTransformerId3', 'northId1', 'transformerId3', 'south', NULL, 'southId2', NULL, '{}');
INSERT INTO "group_items" ("group_id", "item_id") VALUES ('fixtureGroup', 'southItemId2');
INSERT INTO "north_transformers_items" ("id", "item_id", "group_id", "excluded") VALUES ('northTransformerId1', 'southItemId1', NULL, 0);
INSERT INTO "north_transformers_items" ("id", "item_id", "group_id", "excluded") VALUES ('northTransformerId3', 'southItemId3', NULL, 1);
INSERT INTO "history_query_transformers_items" ("id", "item_id") VALUES ('historyTransformerId1', 'historyQueryItem2');
INSERT INTO "configuration_workflows" ("id", "created_at", "updated_at", "created_by", "updated_by", "name", "south_id", "discovery_scope", "identity_key_fields", "field_processes", "added_fields", "eligibility_filter", "item_field_mapping", "push_to_oi_analytics", "pushed_fields", "scan_mode_id", "enabled", "description") VALUES ('fixtureLocalWorkflow', '2026-12-11T12:43:06Z', '2026-12-11T12:43:06Z', 'fixture', 'fixture', 'Local discovery', 'southId1', '{"rootNodeId":"ns=1;s=Root"}', '["nodeId"]', '[{"field":"name","operations":[{"type":"lowercase"},{"type":"add-to-string","prefix":"plant1.","suffix":""}]}]', '[{"field":"reference","value":"plant1.{{nodeId}}"}]', '[{"field":"type","operator":"equals","value":"Variable"}]', '{"name":"{{name}}","settings.nodeId":"{{nodeId}}"}', 0, '[]', 'scanModeId1', 1, 'Creates an item for each variable');
INSERT INTO "configuration_workflows" ("id", "created_at", "updated_at", "created_by", "updated_by", "name", "south_id", "discovery_scope", "identity_key_fields", "field_processes", "added_fields", "eligibility_filter", "item_field_mapping", "push_to_oi_analytics", "pushed_fields", "scan_mode_id", "enabled", "description") VALUES ('fixtureRemoteWorkflow', '2026-12-11T12:43:06Z', '2026-12-11T12:43:06Z', 'fixture', 'fixture', 'Remote discovery', 'southId2', '{"query":"SELECT tag_name, unit FROM tags"}', '[]', '[]', '[]', '[]', NULL, 1, '["tag_name","unit"]', NULL, 0, NULL);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-version', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'restart-engine', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-engine-general', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-engine-web-server', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-engine-proxy', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-engine-logger', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-engine-transformation', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'import-configuration', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'open-interactive-session', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'dump-memory', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'retrieve-logs-database', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-registration-settings', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'create-scan-mode', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-scan-mode', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'delete-scan-mode', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'create-certificate', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'import-certificate', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-certificate', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'delete-certificate', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'revoke-certificate', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'reinstate-certificate', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'create-south', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-south', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'delete-south', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'test-south-connection', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'test-south-item', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-south-status', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'create-north', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-north', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'delete-north', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'test-north-connection', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-north-status', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'create-or-update-south-items-from-csv', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'create-history-query', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-history-query', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'delete-history-query', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'test-history-query-north-connection', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'test-history-query-south-connection', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'test-history-query-south-item', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'create-or-update-history-query-south-items-from-csv', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-history-query-status', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'setpoint', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'search-north-cache-content', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'search-history-cache-content', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'get-north-cache-file-content', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'get-history-cache-file-content', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-north-cache-content', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-history-cache-content', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'create-custom-transformer', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'update-custom-transformer', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'delete-custom-transformer', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'test-custom-transformer', 1);
INSERT INTO "registration_command_permissions" ("registration_id", "command_type", "allowed") VALUES ('registrationId1', 'test-transformer', 1);
INSERT INTO "sqlite_sequence" ("name", "seq") VALUES ('migrations_lock', 1);
INSERT INTO "sqlite_sequence" ("name", "seq") VALUES ('migrations', 31);
CREATE UNIQUE INDEX `scan_modes_name_unique` on `scan_modes` (`name`);
CREATE UNIQUE INDEX engines_name_unique ON engines (name);
CREATE UNIQUE INDEX users_login_unique ON users (login);
CREATE UNIQUE INDEX registrations_host_unique ON registrations (host);
CREATE UNIQUE INDEX south_connectors_name_unique ON south_connectors (name);
CREATE UNIQUE INDEX north_connectors_name_unique ON north_connectors (name);
CREATE UNIQUE INDEX history_queries_name_unique ON history_queries (name);
CREATE UNIQUE INDEX history_items_history_id_name_unique ON history_items (history_id, name);
CREATE UNIQUE INDEX south_items_connector_id_name_unique ON south_items (connector_id, name);
CREATE UNIQUE INDEX `south_item_groups_name_south_id_unique` on `south_item_groups` (`name`, `south_id`);
CREATE UNIQUE INDEX `north_transformers_items_id_item_id_group_id_unique` on `north_transformers_items` (`id`, `item_id`, `group_id`);
CREATE UNIQUE INDEX `history_query_transformers_items_id_item_id_unique` on `history_query_transformers_items` (`id`, `item_id`);
CREATE INDEX `group_items_item_id_idx` on `group_items` (`item_id`);
CREATE INDEX `audit_logs_entity_type_entity_id_index` on `audit_logs` (`entity_type`, `entity_id`);
CREATE INDEX `audit_logs_created_at_index` on `audit_logs` (`created_at`);
CREATE UNIQUE INDEX `configuration_workflows_south_id_name_unique` on `configuration_workflows` (`south_id`, `name`);
CREATE INDEX `workflow_runs_workflow_id_started_at_index` on `workflow_runs` (`workflow_id`, `started_at`);
CREATE UNIQUE INDEX `item_point_metadata_workflow_id_discovered_entry_key_unique` on `item_point_metadata` (`workflow_id`, `discovered_entry_key`);
CREATE INDEX `item_point_metadata_south_item_id_index` on `item_point_metadata` (`south_item_id`);
COMMIT;
PRAGMA foreign_keys = ON;
