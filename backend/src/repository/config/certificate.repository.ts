import type { Database } from 'better-sqlite3';

import type { CertificateUsage } from '../../../shared/model/domain/certificate.model';

import type { Certificate } from '../../model/certificate.model';
import type AuditService from '../../service/audit.service';
import { redactAuditSnapshots } from '../../service/audit.service';

const CERTIFICATES_TABLE = 'certificates';

/**
 * Repository used for managing certificates within OIBus
 */
/** The engine exports its logs to syslog over TLS */
const SYSLOG_OVER_TLS = "log_syslog_level != 'silent' AND log_syslog_protocol = 'tls' AND COALESCE(log_syslog_host, '') != ''";

export default class CertificateRepository {
  private readonly database: Database;
  private readonly auditService: AuditService;

  constructor(database: Database, auditService: AuditService) {
    this.database = database;
    this.auditService = auditService;
  }

  list(): Array<Certificate> {
    const query = `SELECT id,
                              name,
                              description,
                              kind,
                              format,
                              origin,
                              purposes,
                              status,
                              revoked_at,
                              revoked_by,
                              revocation_reason,
                              public_key,
                              private_key,
                              certificate,
                              certificate_chain,
                              expiry,
                              created_by,
                              updated_by,
                              created_at,
                              updated_at
                       FROM ${CERTIFICATES_TABLE};`;
    return this.database
      .prepare(query)
      .all()
      .map(result => this.toCertificate(result as Record<string, string>));
  }

  /**
   * What uses a certificate: the settings of the connectors and history queries refer to it by a `certificateId` key (or
   * `trustedCertificateId` for a trusted certificate, `trustedHostKeyId` for the host key of an SSH server), at any depth (as
   * their manifests name every certificate field), and
   * the web server and the proxy server by their HTTPS certificate, the forward proxy by the certificate it validates an
   * `https://` upstream proxy against, and the registration by the certificates it validates OIAnalytics and its `https://`
   * proxy against.
   * A connector authenticating with a certificate and trusting the same one is listed once by purpose.
   */
  findUsages(certificateId: string): Array<CertificateUsage> {
    return this.findAllUsages().get(certificateId) ?? [];
  }

  /**
   * What uses each certificate of the store (see `findUsages`), by certificate id: the certificates unused are absent.
   * With `activeOnly`, only what uses them now: not the connectors disabled, the history queries which are not running, nor the
   * web server without HTTPS.
   */
  findAllUsages(activeOnly = false): Map<string, Array<CertificateUsage>> {
    // a `certificateId` is the certificate a connector presents, a `trustedCertificateId` (or `trustedHostKeyId`) the one it trusts
    const referring = (type: string, table: string, column: string, active: string) =>
      `SELECT '${type}' AS type, t.id AS id, t.name AS name, ` +
      `CASE j.key WHEN 'certificateId' THEN 'client-authentication' ELSE 'trust' END AS purpose, j.atom AS certificate_id ` +
      `FROM ${table} t, json_tree(t.${column}) j WHERE j.key IN ('certificateId', 'trustedCertificateId', 'trustedHostKeyId') AND j.type = 'text'` +
      (activeOnly ? ` AND ${active}` : '');
    // UNION (not UNION ALL) counts a history query once when both of its sides use the certificate
    const query =
      `${referring('south', 'south_connectors', 'settings', 't.enabled = 1')} ` +
      `UNION ${referring('north', 'north_connectors', 'settings', 't.enabled = 1')} ` +
      `UNION ${referring('history-query', 'history_queries', 'south_settings', `t.status = 'RUNNING'`)} ` +
      `UNION ${referring('history-query', 'history_queries', 'north_settings', `t.status = 'RUNNING'`)} ` +
      `UNION SELECT 'web-server' AS type, NULL AS id, name, 'server-authentication' AS purpose, https_certificate_id AS certificate_id FROM engines ` +
      `WHERE https_certificate_id IS NOT NULL ${activeOnly ? 'AND https_enabled = 1 ' : ''}` +
      `UNION SELECT 'proxy-server' AS type, NULL AS id, name, 'server-authentication' AS purpose, proxy_https_certificate_id AS certificate_id ` +
      `FROM engines WHERE proxy_enabled = 1 AND proxy_https_enabled = 1 AND proxy_https_certificate_id IS NOT NULL ` +
      // without TLS (an http:// upstream proxy), the forward proxy validates no certificate
      `UNION SELECT 'forward-proxy' AS type, NULL AS id, name, 'trust' AS purpose, forward_proxy_trusted_certificate_id AS certificate_id ` +
      `FROM engines WHERE proxy_enabled = 1 AND forward_proxy_enabled = 1 AND forward_proxy_certificate_validation = 'trusted' ` +
      `AND forward_proxy_trusted_certificate_id IS NOT NULL AND forward_proxy_url LIKE 'https://%' ` +
      `UNION SELECT 'registration' AS type, NULL AS id, host AS name, 'trust' AS purpose, trusted_certificate_id AS certificate_id FROM registrations ` +
      // without TLS (an http:// host), the registration validates no certificate
      `WHERE certificate_validation = 'trusted' AND trusted_certificate_id IS NOT NULL AND host LIKE 'https://%' ` +
      // nor through an http:// proxy (UNION counts the registration once when it trusts the same certificate for both)
      `UNION SELECT 'registration' AS type, NULL AS id, host AS name, 'trust' AS purpose, proxy_trusted_certificate_id AS certificate_id ` +
      `FROM registrations WHERE use_proxy = 1 AND proxy_certificate_validation = 'trusted' AND proxy_trusted_certificate_id IS NOT NULL ` +
      `AND proxy_url LIKE 'https://%' ` +
      // the export of the logs to Loki validates no certificate without TLS (an http:// address), nor when it is off
      `UNION SELECT 'loki' AS type, NULL AS id, name, 'trust' AS purpose, log_loki_trusted_certificate_id AS certificate_id FROM engines ` +
      `WHERE log_loki_level != 'silent' AND log_loki_certificate_validation = 'trusted' AND log_loki_trusted_certificate_id IS NOT NULL ` +
      `AND log_loki_address LIKE 'https://%' ` +
      // nor the export of the logs to syslog over UDP or TCP
      `UNION SELECT 'syslog' AS type, NULL AS id, name, 'trust' AS purpose, log_syslog_trusted_certificate_id AS certificate_id ` +
      `FROM engines WHERE ${SYSLOG_OVER_TLS} AND log_syslog_certificate_validation = 'trusted' AND log_syslog_trusted_certificate_id IS NOT NULL ` +
      `UNION SELECT 'syslog' AS type, NULL AS id, name, 'client-authentication' AS purpose, log_syslog_client_certificate_id AS certificate_id ` +
      `FROM engines WHERE ${SYSLOG_OVER_TLS} AND log_syslog_client_certificate_id IS NOT NULL ` +
      `ORDER BY type, name;`;
    const usages = new Map<string, Array<CertificateUsage>>();
    for (const row of this.database.prepare(query).all() as Array<CertificateUsage & { certificate_id: string }>) {
      const { certificate_id: id, ...usage } = row;
      usages.set(id, [...(usages.get(id) ?? []), usage]);
    }
    return usages;
  }

  findById(id: string): Certificate | null {
    const query = `SELECT id,
                              name,
                              description,
                              kind,
                              format,
                              origin,
                              purposes,
                              status,
                              revoked_at,
                              revoked_by,
                              revocation_reason,
                              public_key,
                              private_key,
                              certificate,
                              certificate_chain,
                              expiry,
                              created_by,
                              updated_by,
                              created_at,
                              updated_at
                       FROM ${CERTIFICATES_TABLE}
                       WHERE id = ?;`;
    const result = this.database.prepare(query).get(id);
    return result ? this.toCertificate(result as Record<string, string>) : null;
  }

  create(certificate: Omit<Certificate, 'createdAt' | 'updatedAt'>): Certificate {
    const insertQuery =
      `INSERT INTO ${CERTIFICATES_TABLE} (id, name, description, kind, format, origin, purposes, status, revoked_at, revoked_by, revocation_reason, ` +
      `public_key, private_key, certificate, certificate_chain, expiry, created_by, updated_by, created_at, updated_at) ` +
      `VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));`;
    const result = this.database
      .prepare(insertQuery)
      .run(
        certificate.id,
        certificate.name,
        certificate.description,
        certificate.kind,
        certificate.format,
        certificate.origin,
        JSON.stringify(certificate.purposes),
        certificate.status,
        certificate.revokedAt,
        certificate.revokedBy,
        certificate.revocationReason,
        certificate.publicKey,
        certificate.privateKey,
        certificate.certificate,
        certificate.certificateChain,
        certificate.expiry,
        certificate.createdBy,
        certificate.updatedBy
      );

    const query = `SELECT id,
                              name,
                              description,
                              kind,
                              format,
                              origin,
                              purposes,
                              status,
                              revoked_at,
                              revoked_by,
                              revocation_reason,
                              public_key,
                              private_key,
                              certificate,
                              certificate_chain,
                              expiry,
                              created_by,
                              updated_by,
                              created_at,
                              updated_at
                       FROM ${CERTIFICATES_TABLE}
                       WHERE ROWID = ?;`;
    const created = this.toCertificate(this.database.prepare(query).get(result.lastInsertRowid) as Record<string, string>);
    this.auditService.record(
      'certificate',
      created.id,
      'CREATE',
      ...redactAuditSnapshots(null, created, c => this.redact(c)),
      created.createdBy
    );
    return created;
  }

  /** Replaces the certificate and its key, regenerated: its kind, format, origin and revocation are kept */
  update(
    certificate: Omit<
      Certificate,
      'kind' | 'format' | 'origin' | 'status' | 'revokedAt' | 'revokedBy' | 'revocationReason' | 'createdBy' | 'createdAt' | 'updatedAt'
    >
  ): void {
    const before = this.findById(certificate.id);
    const query =
      `UPDATE ${CERTIFICATES_TABLE} SET name = ?, description = ?, purposes = ?, public_key  = ?, private_key = ?, certificate = ?, certificate_chain = ?, ` +
      `expiry = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?;`;
    this.database
      .prepare(query)
      .run(
        certificate.name,
        certificate.description,
        JSON.stringify(certificate.purposes),
        certificate.publicKey,
        certificate.privateKey,
        certificate.certificate,
        certificate.certificateChain,
        certificate.expiry,
        certificate.updatedBy,
        certificate.id
      );
    const after = this.findById(certificate.id);
    this.auditService.record(
      'certificate',
      certificate.id,
      'UPDATE',
      ...redactAuditSnapshots(before, after, c => this.redact(c)),
      certificate.updatedBy
    );
  }

  updateNameDescriptionAndPurposes(
    certificateId: string,
    newName: string,
    newDescription: string,
    newPurposes: Certificate['purposes'],
    updatedBy: string
  ): void {
    const before = this.findById(certificateId);
    const query = `UPDATE ${CERTIFICATES_TABLE}
                       SET name        = ?,
                           description = ?,
                           purposes    = ?,
                           updated_by  = ?,
                           updated_at  = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
                       WHERE id = ?;`;
    this.database.prepare(query).run(newName, newDescription, JSON.stringify(newPurposes), updatedBy, certificateId);
    const after = this.findById(certificateId);
    this.auditService.record(
      'certificate',
      certificateId,
      'UPDATE',
      ...redactAuditSnapshots(before, after, c => this.redact(c)),
      updatedBy
    );
  }

  /**
   * Reinstates a revoked certificate, revoked by mistake: active again, without who revoked it, when and why (which the
   * audit trail keeps)
   */
  reinstate(certificateId: string, reinstatedBy: string): void {
    const before = this.findById(certificateId);
    const query = `UPDATE ${CERTIFICATES_TABLE}
                       SET status            = 'active',
                           revoked_at        = NULL,
                           revoked_by        = NULL,
                           revocation_reason = NULL,
                           updated_by        = ?,
                           updated_at        = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
                       WHERE id = ?;`;
    this.database.prepare(query).run(reinstatedBy, certificateId);
    const after = this.findById(certificateId);
    this.auditService.record(
      'certificate',
      certificateId,
      'UPDATE',
      ...redactAuditSnapshots(before, after, c => this.redact(c)),
      reinstatedBy
    );
  }

  /** Revokes a certificate: it stays in the store, with who revoked it, when and why */
  revoke(certificateId: string, reason: string | null, revokedBy: string): void {
    const before = this.findById(certificateId);
    const query = `UPDATE ${CERTIFICATES_TABLE}
                       SET status            = 'revoked',
                           revoked_at        = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
                           revoked_by        = ?,
                           revocation_reason = ?,
                           updated_by        = ?,
                           updated_at        = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
                       WHERE id = ?;`;
    this.database.prepare(query).run(revokedBy, reason, revokedBy, certificateId);
    const after = this.findById(certificateId);
    this.auditService.record(
      'certificate',
      certificateId,
      'UPDATE',
      ...redactAuditSnapshots(before, after, c => this.redact(c)),
      revokedBy
    );
  }

  delete(id: string, deletedBy: string): void {
    const before = this.findById(id);
    const query = `DELETE
                       FROM ${CERTIFICATES_TABLE}
                       WHERE id = ?;`;
    this.database.prepare(query).run(id);
    if (before) {
      this.auditService.record('certificate', id, 'DELETE', this.redact(before) as unknown as Record<string, unknown>, null, deletedBy);
    }
  }

  /**
   * Returns a shallow copy of the certificate with the private key redacted, so the raw PEM
   * private key material never ends up persisted in the audit trail.
   */
  private redact(certificate: Certificate | null): Record<string, unknown> | null {
    if (!certificate) return null;
    return { ...certificate, privateKey: '' };
  }

  private toCertificate(result: Record<string, string>): Certificate {
    return {
      id: result.id,
      name: result.name,
      description: result.description,
      kind: (result.kind as Certificate['kind'] | undefined) ?? 'key-pair',
      format: (result.format as Certificate['format'] | undefined) ?? 'x509',
      origin: (result.origin as Certificate['origin'] | undefined) ?? 'oibus',
      purposes: JSON.parse(result.purposes ?? '[]'),
      status: (result.status as Certificate['status'] | undefined) ?? 'active',
      revokedAt: result.revoked_at ?? null,
      revokedBy: result.revoked_by ?? null,
      revocationReason: result.revocation_reason ?? null,
      publicKey: result.public_key,
      privateKey: result.private_key,
      certificate: result.certificate,
      certificateChain: result.certificate_chain ?? null,
      expiry: result.expiry ?? null,
      createdBy: result.created_by,
      updatedBy: result.updated_by,
      createdAt: result.created_at,
      updatedAt: result.updated_at
    };
  }
}
