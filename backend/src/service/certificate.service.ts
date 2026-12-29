import type {
  CertificateAuthorityDTO,
  CertificateCommandDTO,
  CertificateDTO,
  CertificateExportFormat,
  CertificateOptions,
  SshHostKeyImportCommandDTO
} from '../../shared/model/api/certificate.model';
import type { GetUserInfo } from '../../shared/model/common/types';
import type { OIBusAttribute, OIBusCertificateAttribute, OIBusObjectAttribute } from '../../shared/model/connector/form.model';
import type { ProxySettings } from '../../shared/model/connector/proxy.model';
import { getApplicableProxyKeys, toProxyObjectAttribute } from '../../shared/model/connector/proxy.model';
import type {
  CertificateKeyType,
  CertificateOrigin,
  CertificatePurpose,
  CertificateUsage
} from '../../shared/model/domain/certificate.model';
import { KEY_PAIR_CERTIFICATE_PURPOSES } from '../../shared/model/domain/certificate.model';
import type {
  ServerIdentity,
  SshHostKeyServerIdentityDetails,
  X509ServerIdentityDetails
} from '../../shared/model/domain/server-identity.model';

import type { Certificate, CertificateChangeListener, CertificateImportCommand, CertificateKeyPair } from '../model/certificate.model';
import type { ILogger } from '../model/logger.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import type CertificateRepository from '../repository/config/certificate.repository';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';
import {
  certificateImportSchema,
  certificatePrivateKeyExportSchema,
  certificateRevokeSchema,
  certificateSchema,
  sshHostKeyImportSchema
} from '../web-server/controllers/validators/oibus-validation-schema';
import { encryptionService } from './encryption.service';
import type OIAnalyticsMessageService from './oia/oianalytics-message.service';
import { generateRandomId } from './utils';
import {
  assertKeyMatchesCertificate,
  certificateContentToPem,
  certificatePemToDer,
  certificationAuthorityKeyFingerprint,
  describeCertificate,
  describeCertificateSubject,
  describeSshPublicKey,
  fingerprintOfEntry,
  getCertificateValidity,
  keyTypeOf,
  parseSshPublicKey,
  privateKeyContentToPem,
  privateKeyToEncryptedPkcs8Pem,
  purposesFromExtendedKeyUsages,
  readCertificate,
  readTrustedCertificate,
  splitPemChain,
  toRevocationList
} from './utils-certificate';
import { getAppliedCertificateAuthorities, listCertificateAuthorities } from './utils-certificate-authorities';
import type { RevocationList } from './utils-server-identity';
import { sameFingerprint } from './utils-server-identity';
import { findServersReachedThrough } from './utils-tls';

export default class CertificateService {
  // restarts what uses a certificate revoked, reinstated or renewed, so that it stops or starts again presenting or trusting
  // it, or presents its new content (set by the engine, see `index.ts`)
  private changeListener: CertificateChangeListener | null = null;
  // the host name of OIAnalytics for the registration and the certification authorities through which it last reached it
  // (kept across restarts), `null` when OIBus is not registered (set in `index.ts`)
  private getRegistrationReach: () => { host: string; authorities: Array<string> } | null = () => null;

  protected readonly validator: JoiValidator;
  private certificateRepository: CertificateRepository;
  private oIAnalyticsMessageService: OIAnalyticsMessageService;
  private logger: ILogger;

  constructor(
    validator: JoiValidator,
    certificateRepository: CertificateRepository,
    oIAnalyticsMessageService: OIAnalyticsMessageService,
    logger: ILogger
  ) {
    this.validator = validator;
    this.certificateRepository = certificateRepository;
    this.oIAnalyticsMessageService = oIAnalyticsMessageService;
    this.logger = logger;
  }

  list(): Array<Certificate> {
    return this.certificateRepository.list();
  }

  /** What uses each certificate of the store, by certificate id (the ones unused are absent) */
  findAllUsages(): Map<string, Array<CertificateUsage>> {
    return this.certificateRepository.findAllUsages();
  }

  findUsages(certificateId: string): Array<CertificateUsage> {
    return this.certificateRepository.findUsages(certificateId);
  }

  /**
   * Logs the certificates in use which expired or will soon, with what uses them: the connections already open go on, so that
   * the first failure may come long after, without telling which certificate is to renew. Not the ones only used by what is
   * disabled.
   */
  logCertificatesToRenew(): void {
    const usages = this.certificateRepository.findAllUsages(true);
    for (const certificate of this.list()) {
      const usedBy = usages.get(certificate.id) ?? [];
      const validity = getCertificateValidity(certificate.expiry);
      if (certificate.status !== 'active' || usedBy.length === 0 || (validity !== 'expired' && validity !== 'expiring')) {
        continue;
      }
      this.logger.warn(
        `Certificate "${certificate.name}" (${certificate.id}) ${validity === 'expired' ? 'expired' : 'expires'} on ${certificate.expiry}: ` +
          `renew it, or select another one, for ${usedBy.map(describeUsage).join(', ')}`
      );
    }
  }

  setChangeListener(listener: CertificateChangeListener): void {
    this.changeListener = listener;
  }

  setRegistrationReach(getRegistrationReach: () => { host: string; authorities: Array<string> } | null): void {
    this.getRegistrationReach = getRegistrationReach;
  }

  /**
   * The certification authorities bundled with Node.js and the ones of the operating system, which the standard validation can
   * trust (see `listCertificateAuthorities`): whether it trusts each one now, the entry of the store revoking it, and the
   * servers reached through it since OIBus started. The ones revoked but no longer in these lists (removed from Node.js,
   * revoked in an imported configuration) are listed too, to be reinstated.
   */
  listAuthorities(): Array<CertificateAuthorityDTO> {
    const revocationList = this.getRevocationList();
    const revoked = this.certificateRepository
      .list()
      .filter(certificate => certificate.status === 'revoked' && certificate.format === 'x509');
    // the ones of the operating system are not trusted when they could not be applied
    const systemTrusted = !getAppliedCertificateAuthorities()?.error;
    const authorities = listCertificateAuthorities();
    const listed: Array<CertificateAuthorityDTO> = authorities.map(authority => {
      const revokedBy = revocationList.findRevoked(authority.fingerprint) ?? revocationList.findRevokedKey?.(authority.keyFingerprint);
      const revokingEntry = revokedBy
        ? (revoked.find(certificate => sameFingerprint(fingerprintOf(certificate), authority.fingerprint)) ??
          revoked.find(certificate => certificationAuthorityKeyFingerprint(certificate.certificate) === authority.keyFingerprint))
        : undefined;
      return {
        fingerprint: authority.fingerprint,
        subject: authority.subject,
        issuer: authority.issuer,
        expiry: authority.expiry,
        sources: authority.sources,
        trusted: !revokingEntry && (authority.sources.includes('nodejs') || systemTrusted),
        revokedCertificateId: revokingEntry?.id ?? null,
        reachedHosts: findServersReachedThrough(authority.fingerprint, authority.keyFingerprint)
      };
    });
    const orphans: Array<CertificateAuthorityDTO> = this.findOrphanRevocations(authorities).map(certificate => {
      const description = describeCertificateSubject(certificate.certificate, null);
      return {
        fingerprint: fingerprintOf(certificate),
        subject: description.subject ?? certificate.name,
        issuer: description.issuer ?? '',
        expiry: certificate.expiry ?? '',
        sources: [certificate.origin === 'nodejs' ? 'nodejs' : 'system'],
        trusted: false,
        revokedCertificateId: certificate.id,
        reachedHosts: []
      };
    });
    return [...listed, ...orphans].sort((a, b) => a.subject.localeCompare(b.subject));
  }

  /**
   * The entries revoking a certification authority of Node.js or of the operating system no longer in these lists (removed
   * from Node.js, or revoked in a configuration imported from another machine)
   */
  private findOrphanRevocations(authorities: Array<{ fingerprint: string }>): Array<Certificate> {
    return this.certificateRepository
      .list()
      .filter(
        certificate =>
          certificate.origin !== 'oibus' &&
          !authorities.some(authority => sameFingerprint(authority.fingerprint, fingerprintOf(certificate)))
      );
  }

  /** A certification authority of Node.js or of the operating system, by its fingerprint (see `listAuthorities`) */
  private findAuthority(fingerprint: string) {
    const authority = listCertificateAuthorities().find(entry => sameFingerprint(entry.fingerprint, fingerprint));
    if (!authority) {
      throw new NotFoundError(`Certification authority "${fingerprint}" not found in Node.js nor in the operating system`);
    }
    return authority;
  }

  /** A certification authority of Node.js or of the operating system (see `listAuthorities`), PEM */
  exportAuthority(fingerprint: string): string {
    const orphan = this.findOrphanRevocations(listCertificateAuthorities()).find(certificate =>
      sameFingerprint(fingerprintOf(certificate), fingerprint)
    );
    return orphan ? orphan.certificate : this.findAuthority(fingerprint).certificate;
  }

  /**
   * Revokes a certification authority of Node.js or of the operating system in OIBus: neither list changes, but an entry of
   * the store revokes it, so that the standard validation no longer trusts it and every validation refuses a server it issued
   * (by its fingerprint or by its key). Reinstating this entry removes it. When the store already holds this certificate, this
   * entry is revoked instead.
   */
  async revokeAuthority(fingerprint: string, reason: string | null, revokedBy: string): Promise<void> {
    await this.validator.validate(certificateRevokeSchema, { reason });
    const authority = this.findAuthority(fingerprint);
    const inStore = this.certificateRepository
      .list()
      .find(certificate => certificate.format === 'x509' && sameFingerprint(fingerprintOf(certificate), authority.fingerprint));
    if (inStore) {
      return this.revoke(inStore.id, reason, revokedBy);
    }
    this.assertNotCuttingRegistration(authority.fingerprint, authority.keyFingerprint);
    const origin: CertificateOrigin = authority.sources.includes('nodejs') ? 'nodejs' : 'system';
    const trusted = readTrustedCertificate(authority.certificate);
    const entry = this.createCertificate(
      {
        name: toCommonName(authority.subject),
        description:
          origin === 'nodejs'
            ? 'Certification authority bundled with Node.js, revoked in OIBus'
            : 'Certification authority of the operating system, revoked in OIBus',
        kind: 'trusted',
        format: 'x509',
        origin,
        purposes: ['trust'],
        status: 'revoked',
        revokedAt: null,
        revokedBy: null,
        revocationReason: null,
        publicKey: trusted.publicKeyPem,
        privateKey: '',
        certificate: trusted.pem,
        certificateChain: null,
        expiry: trusted.expiry
      },
      revokedBy
    );
    // when and by whom, as a revocation of the store
    this.certificateRepository.revoke(entry.id, reason?.trim() || null, revokedBy);
    this.logger.warn(
      `Certification authority "${authority.subject}" (${authority.fingerprint}) of ${origin === 'nodejs' ? 'Node.js' : 'the operating system'} ` +
        `revoked by ${revokedBy}: the servers it issued are refused`
    );
    if (this.changeListener) {
      await this.changeListener([], 'revoked', this.findById(entry.id));
    }
  }

  /**
   * Refuses to revoke a certification authority through which the registration reached OIAnalytics at its last connection,
   * since OIBus started or before: OIBus would be cut from OIAnalytics, which could then not reinstate it
   */
  private assertNotCuttingRegistration(fingerprint: string, keyFingerprint: string | null): void {
    const registration = this.getRegistrationReach();
    if (
      registration &&
      (findServersReachedThrough(fingerprint, keyFingerprint).includes(registration.host) ||
        registration.authorities.some(authority => sameFingerprint(authority, fingerprint) || authority === keyFingerprint))
    ) {
      throw new OIBusValidationError(
        `The registration reached OIAnalytics (${registration.host}) through this certification authority at its last connection: ` +
          'revoking it would cut OIBus from OIAnalytics'
      );
    }
  }

  /** The entry of the store with this id, `null` when there is none (a connector selecting an entry deleted since) */
  findEntry(certificateId: string): Certificate | null {
    return this.certificateRepository.findById(certificateId);
  }

  findById(certificateId: string): Certificate {
    const certificate = this.certificateRepository.findById(certificateId);
    if (!certificate) {
      throw new NotFoundError(`Certificate "${certificateId}" not found`);
    }
    return certificate;
  }

  /**
   * The certificate with its private key decrypted, for the connectors and the web server which authenticate with it:
   * they read the certificates of the store through this service only. A revoked certificate, or one without this purpose,
   * is refused.
   * @param purpose what the certificate is presented for: as a server (the web server), or as a client (the connectors)
   * @param keyTypes the types of key the usage accepts (OPC UA and the Azure authentication only accept RSA), with the name
   * of the usage for the error: any type when omitted
   */
  getKeyPair(
    certificateId: string,
    purpose: Exclude<CertificatePurpose, 'trust'>,
    keyTypes?: { accepted: ReadonlyArray<CertificateKeyType>; usage: string }
  ): CertificateKeyPair {
    const certificate = this.findById(certificateId);
    assertKeyPair(certificate, 'present it');
    assertCertificateUsable(certificate, purpose);
    if (keyTypes) {
      assertKeyType(certificate, keyTypes);
    }
    return {
      name: certificate.name,
      certificate: certificate.certificate,
      certificateChain: certificate.certificateChain,
      privateKey: encryptionService.decryptText(certificate.privateKey)
    };
  }

  /**
   * A certificate of the store a connector validates its server against: a revoked certificate, or one without the `trust`
   * purpose, is refused
   */
  getTrustedCertificate(certificateId: string): Certificate {
    const certificate = this.findById(certificateId);
    assertCertificateUsable(certificate, 'trust');
    return certificate;
  }

  /**
   * Checks the certificates the settings of a connector or of a history query select, as their manifest describes them
   * (`certificate` attributes, at any depth, while enabled): each one must exist, not be revoked, have the purpose and the
   * format of its attribute, and a key of the types it accepts. Otherwise, the connector could not present or trust it.
   * The certificates of the attributes disabled (a trusted certificate kept with the standard validation...) are cleared
   * from the settings first, so that a certificate the connector no longer uses is not one of its usages.
   * @param owner what the settings are of, for the errors: `South connector "MQTT"`...
   */
  checkSettingsCertificates(manifest: OIBusObjectAttribute, settings: object | null | undefined, owner: string): void {
    for (const { attribute, values, enabled } of findCertificateFields(manifest, settings, true)) {
      const certificateId = values[attribute.key];
      if (typeof certificateId !== 'string' || !certificateId) {
        continue;
      }
      if (!enabled) {
        values[attribute.key] = null;
        continue;
      }
      const certificate = this.certificateRepository.findById(certificateId);
      if (!certificate) {
        throw new OIBusValidationError(`${owner} selects the certificate "${certificateId}" in "${attribute.key}", which does not exist`);
      }
      assertSelectable(certificate, attribute.purpose, attribute.format ?? 'x509', `${owner} (${attribute.key})`);
      if (attribute.purpose !== 'trust' && attribute.keyTypes) {
        assertKeyType(certificate, { accepted: attribute.keyTypes, usage: owner });
      }
    }
  }

  async create(command: CertificateCommandDTO, createdBy: string): Promise<Certificate> {
    await this.validator.validate(certificateSchema, command);
    const purposes = command.purposes ?? [...KEY_PAIR_CERTIFICATE_PURPOSES];
    assertPurposes('key-pair', purposes);
    return this.createSelfSigned(command.name, command.description, command.options!, createdBy, purposes);
  }

  /**
   * Generates a self-signed certificate and adds it to the store, without validating the options: used by OIBus itself,
   * whose options may leave the subject fields empty.
   */
  async createSelfSigned(
    name: string,
    description: string,
    options: CertificateOptions,
    createdBy: string,
    purposes: Array<CertificatePurpose> = [...KEY_PAIR_CERTIFICATE_PURPOSES]
  ): Promise<Certificate> {
    const cert = await encryptionService.generateSelfSignedCertificate({
      commonName: options.commonName,
      organizationName: options.organizationName,
      countryName: options.countryName,
      localityName: options.localityName,
      stateOrProvinceName: options.stateOrProvinceName,
      daysBeforeExpiry: options.daysBeforeExpiry,
      keyType: options.keyType,
      keySize: options.keySize
    });

    const certificate = this.certificateRepository.create({
      id: generateRandomId(6),
      name,
      description,
      kind: 'key-pair',
      format: 'x509',
      origin: 'oibus',
      purposes,
      ...ACTIVE,
      publicKey: cert.public,
      privateKey: encryptionService.encryptText(cert.private),
      certificate: cert.cert,
      certificateChain: null,
      expiry: readCertificate(cert.cert).expiry,
      createdBy,
      updatedBy: createdBy
    });
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    return certificate;
  }

  /**
   * Renames a certificate, changes its purposes, or regenerates it in place (a key pair which is not revoked): what uses it
   * then restarts, to present the new certificate
   */
  async update(certificateId: string, command: CertificateCommandDTO, updatedBy: string): Promise<void> {
    await this.validator.validate(certificateSchema, command);
    const certificate = this.findById(certificateId);
    const purposes = command.purposes ?? certificate.purposes;
    assertPurposes(certificate.kind, purposes);
    const usedFor = this.certificateRepository.findUsages(certificate.id).filter(usage => !purposes.includes(usage.purpose));
    if (usedFor.length > 0) {
      throw new OIBusValidationError(
        `Certificate "${certificate.name}" is used by ${usedFor.map(describeUsage).join(', ')} for a purpose it would no longer have: ` +
          `select another certificate there first`
      );
    }
    if (command.regenerateCertificate) {
      assertKeyPair(certificate, 'regenerate it');
      if (certificate.status === 'revoked') {
        throw new OIBusValidationError(`Certificate "${certificate.name}" is revoked: create a new certificate instead of regenerating it`);
      }
      const cert = await encryptionService.generateSelfSignedCertificate({
        commonName: command.options!.commonName,
        organizationName: command.options!.organizationName,
        countryName: command.options!.countryName,
        localityName: command.options!.localityName,
        stateOrProvinceName: command.options!.stateOrProvinceName,
        daysBeforeExpiry: command.options!.daysBeforeExpiry,
        keyType: command.options!.keyType,
        keySize: command.options!.keySize
      });
      this.certificateRepository.update({
        id: certificate.id,
        name: command.name,
        description: command.description,
        purposes,
        publicKey: cert.public,
        privateKey: encryptionService.encryptText(cert.private),
        certificate: cert.cert,
        certificateChain: null,
        expiry: readCertificate(cert.cert).expiry,
        updatedBy
      });
      this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
      // what presents it would keep presenting the previous certificate until it reconnects: it restarts
      if (this.changeListener) {
        await this.changeListener(this.certificateRepository.findUsages(certificate.id), 'renewed', this.findById(certificate.id));
      }
    } else {
      this.certificateRepository.updateNameDescriptionAndPurposes(certificate.id, command.name, command.description, purposes, updatedBy);
      this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    }
  }

  /**
   * Imports a certificate OIBus presents, with its private key, or a certificate OIBus trusts (without private key): a
   * certification authority, or the certificate of a server trusted as is
   */
  async import(command: CertificateImportCommand, createdBy: string): Promise<Certificate> {
    await this.validator.validate(certificateImportSchema, { name: command.name, description: command.description });

    const certificatePem = certificateContentToPem(command.certificateContent);
    if (!command.privateKeyContent) {
      if (command.certificateChainContent) {
        throw new OIBusValidationError('A trusted certificate is imported without chain: import each certificate to trust');
      }
      if (command.purposes && command.purposes.some(purpose => purpose !== 'trust')) {
        throw new OIBusValidationError('A certificate imported without private key is trusted: it cannot be presented by OIBus');
      }
      const trusted = readTrustedCertificate(certificatePem);
      this.assertNotRevoked(describeCertificate(trusted.pem).fingerprint);
      return this.createCertificate(
        {
          name: command.name,
          description: command.description,
          kind: 'trusted',
          format: 'x509',
          purposes: ['trust'],
          ...ACTIVE,
          publicKey: trusted.publicKeyPem,
          privateKey: '',
          certificate: trusted.pem,
          certificateChain: null,
          expiry: trusted.expiry
        },
        createdBy
      );
    }

    const parsed = readCertificate(certificatePem);
    this.assertNotRevoked(describeCertificate(parsed.pem).fingerprint);
    const purposes = command.purposes?.length ? command.purposes : purposesFromExtendedKeyUsages(parsed.pem);
    assertPurposes('key-pair', purposes);
    const privateKeyPem = privateKeyContentToPem(command.privateKeyContent, command.privateKeyPassphrase);
    assertKeyMatchesCertificate(parsed.pem, privateKeyPem);
    const certificateChain = command.certificateChainContent
      ? splitPemChain(certificateContentToPem(command.certificateChainContent)).join('\n')
      : null;

    return this.createCertificate(
      {
        name: command.name,
        description: command.description,
        kind: 'key-pair',
        format: 'x509',
        purposes,
        ...ACTIVE,
        publicKey: parsed.publicKeyPem,
        privateKey: encryptionService.encryptText(privateKeyPem),
        certificate: parsed.pem,
        certificateChain,
        expiry: parsed.expiry
      },
      createdBy
    );
  }

  /**
   * Adds the host key of an SSH server to the store, as a trusted entry without expiry, unless it was revoked or the store
   * already has it
   */
  async importSshHostKey(command: SshHostKeyImportCommandDTO, createdBy: string): Promise<Certificate> {
    await this.validator.validate(sshHostKeyImportSchema, command);
    const parsed = parseSshPublicKey(command.publicKey);
    this.assertNotRevoked(parsed.fingerprint);
    const existing = this.certificateRepository
      .list()
      .find(certificate => certificate.format === 'ssh' && fingerprintOf(certificate) === parsed.fingerprint);
    if (existing) {
      throw new OIBusValidationError(`This SSH host key is already in the store, as "${existing.name}"`);
    }
    return this.createCertificate(
      {
        name: command.name,
        description: command.description,
        kind: 'trusted',
        format: 'ssh',
        purposes: ['trust'],
        ...ACTIVE,
        publicKey: parsed.publicKey,
        privateKey: '',
        certificate: '',
        certificateChain: null,
        expiry: null
      },
      createdBy
    );
  }

  /**
   * Revokes a certificate: it stays in the store, but is never presented nor trusted any more, and cannot be imported or
   * trusted again (until it is reinstated). What uses it is restarted, and refuses to connect until another certificate is
   * selected or it is reinstated; what checks the identity of its server reconnects, refusing a server presenting it.
   * Neither the web server, the proxy server nor the registration with OIAnalytics can lose their certificate this way (OIBus
   * would no longer serve HTTPS, or reach OIAnalytics, which could then not reinstate it): select another one there first.
   */
  async revoke(certificateId: string, reason: string | null, revokedBy: string): Promise<void> {
    await this.validator.validate(certificateRevokeSchema, { reason });
    const certificate = this.findById(certificateId);
    if (certificate.status === 'revoked') {
      throw new OIBusValidationError(`Certificate "${certificate.name}" is already revoked`);
    }
    const usages = this.certificateRepository.findUsages(certificate.id);
    if (usages.some(usage => usage.type === 'web-server')) {
      throw new OIBusValidationError(
        `Certificate "${certificate.name}" serves HTTPS: select another certificate for the web server before revoking it`
      );
    }
    if (usages.some(usage => usage.type === 'proxy-server')) {
      throw new OIBusValidationError(
        `Certificate "${certificate.name}" serves HTTPS: select another certificate for the proxy server before revoking it`
      );
    }
    if (usages.some(usage => usage.type === 'registration')) {
      throw new OIBusValidationError(
        `Certificate "${certificate.name}" validates OIAnalytics or its proxy for the registration: select another certificate for the registration ` +
          'before revoking it'
      );
    }
    if (certificate.format === 'x509') {
      this.assertNotCuttingRegistration(fingerprintOf(certificate), certificationAuthorityKeyFingerprint(certificate.certificate));
    }
    this.certificateRepository.revoke(certificate.id, reason?.trim() || null, revokedBy);
    this.logger.warn(
      `Certificate "${certificate.name}" (${certificate.id}) revoked by ${revokedBy}` +
        (usages.length > 0 ? `: ${usages.map(describeUsage).join(', ')} can no longer use it` : '')
    );
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    // what uses it, and what may be connected to a server presenting it
    if (this.changeListener) {
      await this.changeListener(usages, 'revoked', this.findById(certificate.id));
    }
  }

  /**
   * Reinstates a certificate revoked by mistake: it is active again, and what still selects it is restarted to use it. A
   * certification authority of Node.js or of the operating system is no longer revoked: its entry is removed from the store.
   */
  async reinstate(certificateId: string, reinstatedBy: string): Promise<void> {
    const certificate = this.findById(certificateId);
    if (certificate.status !== 'revoked') {
      throw new OIBusValidationError(`Certificate "${certificate.name}" is not revoked`);
    }
    const usages = this.certificateRepository.findUsages(certificate.id);
    this.certificateRepository.reinstate(certificate.id, reinstatedBy);
    if (certificate.origin !== 'oibus') {
      // recorded as reinstated, then removed: Node.js or the operating system trusts it again
      this.certificateRepository.delete(certificate.id, reinstatedBy);
    }
    this.logger.warn(
      `Certificate "${certificate.name}" (${certificate.id}), revoked on ${certificate.revokedAt} by ${certificate.revokedBy}, ` +
        `reinstated by ${reinstatedBy}`
    );
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    if (this.changeListener) {
      await this.changeListener(usages, 'reinstated', certificate);
    }
  }

  /**
   * Trusts the identity a server presents, as a connector trusting it reviewed it: its certificate (PEM) or its host key
   * (OpenSSH format) is added to the store as a trusted entry, unless the store already trusts this very certificate or
   * key, which is then reused. A revoked one is refused.
   */
  trustServerIdentity(identity: ServerIdentity, name: string, createdBy: string): Certificate {
    return this.trustIdentity(identity, name, createdBy).entry;
  }

  /**
   * Saves what `trustAndSave` saves, trusting the identities of servers it trusts (see `trustServerIdentity`): the entries
   * it added to the store are removed when it fails, so that a failed save leaves no certificate behind
   */
  async saveTrustingServerCertificates<T>(
    trustedBy: string,
    trustAndSave: (trustIdentity: (identity: ServerIdentity, name: string) => { id: string }) => T | Promise<T>
  ): Promise<T> {
    const added: Array<string> = [];
    try {
      return await trustAndSave((identity, name) => {
        const trusted = this.trustIdentity(identity, name, trustedBy);
        if (trusted.added) {
          added.push(trusted.entry.id);
        }
        return trusted.entry;
      });
    } catch (error: unknown) {
      for (const certificateId of added) {
        this.certificateRepository.delete(certificateId, trustedBy);
      }
      if (added.length > 0) {
        this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
      }
      throw error;
    }
  }

  /**
   * The entries of the store revoked now (certificates, host keys of SSH servers): a server presenting one is refused,
   * whatever the validation of the connector. Read once per check of a server.
   */
  getRevocationList(): RevocationList {
    return toRevocationList(this.certificateRepository.list().filter(certificate => certificate.status === 'revoked'));
  }

  /** Trusts the certificate or the host key an identity holds (see `trustServerIdentity`), telling whether it was added */
  private trustIdentity(identity: ServerIdentity, name: string, createdBy: string): { entry: Certificate; added: boolean } {
    const toTrust = toTrustedEntry(identity);
    if (!sameFingerprint(toTrust.fingerprint, identity.fingerprint)) {
      throw new OIBusValidationError(`The identity to trust does not hold the ${describeKind(toTrust.format)} ${identity.fingerprint}`);
    }
    this.assertNotRevoked(toTrust.fingerprint);
    const existing = this.findActiveTrusted(toTrust.format, toTrust.fingerprint);
    if (existing) {
      return { entry: existing, added: false };
    }
    const entry = this.createCertificate(
      {
        name,
        description:
          toTrust.format === 'ssh'
            ? 'Host key of an SSH server, trusted from its connector'
            : 'Certificate of a server, trusted from its connector',
        kind: 'trusted',
        format: toTrust.format,
        purposes: ['trust'],
        ...ACTIVE,
        publicKey: toTrust.publicKey,
        privateKey: '',
        certificate: toTrust.certificate,
        certificateChain: null,
        expiry: toTrust.expiry
      },
      createdBy
    );
    return { entry, added: true };
  }

  /** The active trusted entry of the store of this format with this fingerprint, if any */
  private findActiveTrusted(format: Certificate['format'], fingerprint: string): Certificate | undefined {
    return this.certificateRepository
      .list()
      .find(
        certificate =>
          certificate.kind === 'trusted' &&
          certificate.format === format &&
          certificate.status === 'active' &&
          fingerprintOf(certificate) === fingerprint
      );
  }

  /**
   * Refuses a certificate or a host key (by its fingerprint) which was revoked: a revocation is not undone by importing or
   * trusting it again, but by reinstating it
   */
  private assertNotRevoked(fingerprint: string): void {
    const revoked = this.certificateRepository
      .list()
      .find(certificate => certificate.status === 'revoked' && sameFingerprint(fingerprintOf(certificate), fingerprint));
    if (revoked) {
      throw new OIBusValidationError(
        `This ${describeKind(revoked.format)} was revoked in the store ("${revoked.name}", on ${revoked.revokedAt}): ` +
          'it cannot be trusted or imported again, reinstate it if it was revoked by mistake'
      );
    }
  }

  private createCertificate(
    certificate: Omit<Certificate, 'id' | 'origin' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'> & {
      origin?: CertificateOrigin;
    },
    createdBy: string
  ): Certificate {
    const created = this.certificateRepository.create({
      origin: 'oibus',
      ...certificate,
      id: generateRandomId(6),
      createdBy,
      updatedBy: createdBy
    });
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    return created;
  }

  exportCertificate(
    certificateId: string,
    format: CertificateExportFormat,
    includeChain: boolean
  ): { extension: string; content: string | Buffer } {
    const certificate = this.findById(certificateId);

    if (certificate.format === 'ssh') {
      if (includeChain) {
        throw new OIBusValidationError('An SSH host key has no chain');
      }
      // the OpenSSH format, as in a .pub file, whatever the format asked
      return { extension: 'pub', content: `${certificate.publicKey}\n` };
    }
    if (format === 'DER') {
      if (includeChain) {
        throw new OIBusValidationError('The CA chain cannot be exported in DER format');
      }
      return {
        extension: 'cer',
        content: certificatePemToDer(certificate.certificate)
      };
    }

    const content = [certificate.certificate, includeChain ? certificate.certificateChain : null].filter(Boolean).join('');
    return {
      extension: 'pem',
      content
    };
  }

  async exportPrivateKey(certificateId: string, passphrase: string, requestedBy: string): Promise<string> {
    await this.validator.validate(certificatePrivateKeyExportSchema, { passphrase });
    const certificate = this.findById(certificateId);
    assertKeyPair(certificate, 'export its private key');
    const privateKeyPem = encryptionService.decryptText(certificate.privateKey);
    const content = privateKeyToEncryptedPkcs8Pem(privateKeyPem, passphrase);
    this.logger.info(`Private key of certificate "${certificate.name}" (${certificate.id}) exported by ${requestedBy}`);
    return content;
  }

  /**
   * Delete a certificate, unless a connector, a history query or the web server uses it: they could no longer connect, or
   * serve HTTPS
   */
  async delete(certificateId: string, userId: string): Promise<void> {
    const certificate = this.findById(certificateId);
    if (certificate.status === 'revoked' && getCertificateValidity(certificate.expiry) !== 'expired') {
      throw new OIBusValidationError(
        `Certificate "${certificate.name}" is revoked: it stays in the store ${certificate.expiry ? 'until it expires' : 'for good'}, ` +
          'so that it cannot be trusted again (reinstate it first to delete it)'
      );
    }
    const usages = this.certificateRepository.findUsages(certificate.id);
    if (usages.length > 0) {
      throw new OIBusValidationError(
        `Certificate "${certificate.name}" is used by ${usages.map(describeUsage).join(', ')}: select another certificate there before deleting it`
      );
    }
    this.certificateRepository.delete(certificate.id, userId);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    // an expired certification authority revoked: the standard validation trusts it again as Node.js or the operating system do
    if (certificate.status === 'revoked' && this.changeListener) {
      await this.changeListener([], 'reinstated', certificate);
    }
  }
}

const USAGE_LABELS: Record<CertificateUsage['type'], string> = {
  south: 'the South connector',
  north: 'the North connector',
  'history-query': 'the history query',
  'web-server': 'the web server (HTTPS)',
  'proxy-server': 'the proxy server (HTTPS)',
  'forward-proxy': 'the forward proxy',
  registration: 'the registration with OIAnalytics',
  loki: 'the export of the logs to Loki',
  syslog: 'the export of the logs to syslog'
};

const PURPOSE_LABELS: Record<CertificatePurpose, string> = {
  trust: 'trusting a server',
  'server-authentication': 'authenticating OIBus as a server',
  'client-authentication': 'authenticating OIBus as a client'
};

const ACTIVE = { status: 'active', revokedAt: null, revokedBy: null, revocationReason: null } as const;

const describeUsage = (usage: CertificateUsage): string =>
  ['south', 'north', 'history-query'].includes(usage.type) ? `${USAGE_LABELS[usage.type]} "${usage.name}"` : USAGE_LABELS[usage.type];

/** How an entry of the store is named in the errors */
const describeKind = (format: Certificate['format']): string => (format === 'ssh' ? 'host key' : 'certificate');

/**
 * The entry of the store trusting the certificate (PEM) or the host key (OpenSSH format) an identity presented by a server
 * holds, as a connection test showed it
 */
const toTrustedEntry = (
  identity: ServerIdentity
): Pick<Certificate, 'format' | 'publicKey' | 'certificate' | 'expiry'> & { fingerprint: string } => {
  if (identity.type === 'ssh-host-key') {
    const publicKey = (identity.details as SshHostKeyServerIdentityDetails).publicKey;
    if (!publicKey) {
      throw new OIBusValidationError(`The host key ${identity.fingerprint} to trust is missing: test the connection again`);
    }
    const parsed = parseSshPublicKey(publicKey);
    return { format: 'ssh', publicKey: parsed.publicKey, certificate: '', expiry: null, fingerprint: parsed.fingerprint };
  }
  const certificate = (identity.details as X509ServerIdentityDetails).certificate;
  if (!certificate) {
    throw new OIBusValidationError(`The certificate ${identity.fingerprint} to trust is missing: test the connection again`);
  }
  const trusted = readTrustedCertificate(certificate);
  return {
    format: 'x509',
    publicKey: trusted.publicKeyPem,
    certificate: trusted.pem,
    expiry: trusted.expiry,
    fingerprint: describeCertificate(trusted.pem).fingerprint
  };
};

/** The fingerprint of an entry of the store, in the format of its kind */
const fingerprintOf = fingerprintOfEntry;

/** The common name of a distinguished name (most specific attribute first), the whole name without one */
const toCommonName = (distinguishedName: string): string => /(?:^|, )CN=([^,]+)/.exec(distinguishedName)?.[1] ?? distinguishedName;

export const toCertificateDTO = (
  certificate: Certificate,
  getUserInfo: GetUserInfo,
  usages: Array<CertificateUsage> = []
): CertificateDTO => {
  return {
    id: certificate.id,
    name: certificate.name,
    description: certificate.description,
    format: certificate.format,
    origin: certificate.origin,
    publicKey: certificate.publicKey,
    certificate: certificate.certificate,
    certificateChain: certificate.certificateChain,
    expiry: certificate.expiry,
    kind: certificate.kind,
    purposes: certificate.purposes,
    status: certificate.status,
    revokedAt: certificate.revokedAt,
    revokedBy: certificate.revokedBy ? getUserInfo(certificate.revokedBy) : null,
    revocationReason: certificate.revocationReason,
    validity: getCertificateValidity(certificate.expiry),
    usages,
    ...(certificate.format === 'ssh' ? describeSshPublicKey(certificate.publicKey) : describeCertificate(certificate.certificate)),
    ...(certificate.format === 'ssh'
      ? { subject: null, issuer: null, subjectAltNames: [], chain: [] }
      : describeCertificateSubject(certificate.certificate, certificate.certificateChain)),
    createdBy: getUserInfo(certificate.createdBy),
    updatedBy: getUserInfo(certificate.updatedBy),
    createdAt: certificate.createdAt,
    updatedAt: certificate.updatedAt
  };
};

/**
 * Refuses an operation needing the private key of a certificate on a trusted certificate, which has none
 */
const assertKeyPair = (certificate: Certificate, operation: string): void => {
  if (certificate.kind === 'trusted') {
    throw new OIBusValidationError(`Certificate "${certificate.name}" is a trusted certificate, without private key: cannot ${operation}`);
  }
};

/** Refuses a revoked certificate, or one without this purpose, as it is about to be presented or trusted */
export const assertCertificateUsable = (certificate: Certificate, purpose: CertificatePurpose): void => {
  if (certificate.status === 'revoked') {
    throw new OIBusValidationError(
      `Certificate "${certificate.name}" was revoked on ${certificate.revokedAt}` +
        (certificate.revocationReason ? ` (${certificate.revocationReason})` : '') +
        ': select another certificate'
    );
  }
  if (!certificate.purposes.includes(purpose)) {
    throw new OIBusValidationError(`Certificate "${certificate.name}" is not meant for ${PURPOSE_LABELS[purpose]}`);
  }
};

/**
 * Checks a certificate selected outside of the settings of a connector (the trusted certificate of the proxy of the
 * registration...), as `CertificateService.checkSettingsCertificates` checks theirs: it must exist, not be revoked, and be
 * an X.509 certificate with this purpose
 * @param owner what selects it, for the errors: `The proxy of the registration`...
 */
export const checkSelectedCertificate = (
  certificateRepository: CertificateRepository,
  certificateId: string,
  purpose: CertificatePurpose,
  owner: string
): void => {
  const certificate = certificateRepository.findById(certificateId);
  if (!certificate) {
    throw new OIBusValidationError(`${owner} selects the certificate "${certificateId}", which does not exist`);
  }
  assertSelectable(certificate, purpose, 'x509', owner);
};

/** Refuses selecting a certificate which is revoked, or of another purpose or format than the attribute selecting it */
const assertSelectable = (certificate: Certificate, purpose: CertificatePurpose, format: Certificate['format'], owner: string): void => {
  if (certificate.format !== format) {
    throw new OIBusValidationError(
      `${owner} selects "${certificate.name}", which is ${certificate.format === 'ssh' ? 'an SSH host key' : 'an X.509 certificate'}, ` +
        `not ${format === 'ssh' ? 'an SSH host key' : 'an X.509 certificate'}`
    );
  }
  if (certificate.status === 'revoked') {
    throw new OIBusValidationError(`${owner} selects "${certificate.name}", which was revoked on ${certificate.revokedAt}`);
  }
  if (!certificate.purposes.includes(purpose)) {
    throw new OIBusValidationError(`${owner} selects "${certificate.name}", which is not meant for ${PURPOSE_LABELS[purpose]}`);
  }
};

/** Refuses a certificate whose key is not of the types a usage accepts (OPC UA and the Azure authentication: RSA only) */
const assertKeyType = (certificate: Certificate, keyTypes: { accepted: ReadonlyArray<CertificateKeyType>; usage: string }): void => {
  const keyType = keyTypeOf(certificate.certificate);
  if (!keyType || !(keyTypes.accepted as ReadonlyArray<string>).includes(keyType)) {
    throw new OIBusValidationError(
      `Certificate "${certificate.name}" has ${keyType ? `an ${keyType.toUpperCase()}` : 'an unknown'} key: ${keyTypes.usage} ` +
        `only accepts ${keyTypes.accepted.map(accepted => accepted.toUpperCase()).join(' or ')} certificates`
    );
  }
};

/**
 * Refuses purposes a certificate of this kind cannot have: a trusted certificate only trusts, a key pair is presented as
 * a server, a client or both
 */
const assertPurposes = (kind: Certificate['kind'], purposes: Array<CertificatePurpose>): void => {
  if (purposes.length === 0) {
    throw new OIBusValidationError('A certificate must have at least one purpose');
  }
  if (kind === 'trusted' && purposes.some(purpose => purpose !== 'trust')) {
    throw new OIBusValidationError('A trusted certificate, without private key, can only be used to trust a server');
  }
  if (kind === 'key-pair' && purposes.includes('trust')) {
    throw new OIBusValidationError('A certificate with its private key is presented by OIBus: it cannot be used to trust a server');
  }
};

/** The certificate the certificate of an https:// proxy is validated against (see `toProxyObjectAttribute`) */
const PROXY_TRUSTED_CERTIFICATE_ATTRIBUTE = toProxyObjectAttribute({
  type: 'proxy',
  key: 'proxy',
  translationKey: '',
  validators: [],
  displayProperties: { visible: true, wrapInBox: false }
}).attributes.find(attribute => attribute.key === 'trustedCertificateId') as OIBusCertificateAttribute;

/**
 * The `certificate` attributes of the manifest the settings hold (and the trusted certificates of their proxies), in
 * objects and arrays, with the object holding each one and whether it is enabled: its enabling conditions, and the ones of
 * the objects holding it, hold
 */
const findCertificateFields = (
  manifest: OIBusObjectAttribute,
  settings: object | null | undefined,
  enabled: boolean
): Array<{ attribute: OIBusCertificateAttribute; values: Record<string, unknown>; enabled: boolean }> => {
  if (!settings || typeof settings !== 'object') {
    return [];
  }
  const values = settings as Record<string, unknown>;
  const isEnabled = (attribute: OIBusAttribute) =>
    enabled &&
    manifest.enablingConditions
      .filter(condition => condition.targetPathFromRoot === attribute.key)
      .every(condition => condition.values.includes(values[condition.referralPathFromRoot] as string | number | boolean | null));
  return manifest.attributes.flatMap(attribute => {
    const value = values[attribute.key];
    switch (attribute.type) {
      case 'certificate':
        return attribute.key in values ? [{ attribute, values, enabled: isEnabled(attribute) }] : [];
      case 'object':
        return findCertificateFields(attribute, value as object | null, isEnabled(attribute));
      case 'proxy': {
        // the trusted certificate of a proxy only applies to an https:// proxy validated against it
        if (!value || typeof value !== 'object' || !('trustedCertificateId' in value)) {
          return [];
        }
        const proxy = value as ProxySettings;
        return [
          {
            attribute: PROXY_TRUSTED_CERTIFICATE_ATTRIBUTE,
            values: value as Record<string, unknown>,
            enabled: isEnabled(attribute) && getApplicableProxyKeys(proxy).has('trustedCertificateId')
          }
        ];
      }
      case 'array':
        return Array.isArray(value)
          ? value.flatMap(element => findCertificateFields(attribute.rootAttribute, element as object, isEnabled(attribute)))
          : [];
      default:
        return [];
    }
  });
};
