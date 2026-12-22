import crypto, { type KeyObject, type webcrypto } from 'node:crypto';
import os from 'node:os';

import { DateTime } from 'luxon';

import type { CertificateOptions } from '../../shared/model/api/certificate.model';
import type { OIBusEnablingCondition, OIBusObjectAttribute } from '../../shared/model/connector/form.model';
import { withProxyAsObject } from '../../shared/model/connector/proxy.model';
import type { CryptoSettings } from '../../shared/model/domain/engine.model';
import type { OIAnalyticsEncryptedSecretDTO } from '../../shared/model/oia/command.model';

import { isSecretUsed, keepSavedSecret, matchSavedRows, sendsSecretsElsewhere, toSecretText } from './stored-secret.utils';

const SECRET_ENCRYPTION_ALGORITHM = 'aes-256-gcm';
// An encrypted secret is the base64 of nonce | ciphertext | authentication tag
const NONCE_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
/**
 * HKDF context of the AES-256-GCM key, derived from the stored key: before OIBus 4.0, the stored key itself encrypted the
 * secrets with AES-256-CBC, and a key must not be used with two modes
 */
const SECRET_KEY_INFO = 'oibus-secret-encryption-aes-256-gcm';

const PROXY_PASSWORD_CONDITION: OIBusEnablingCondition = {
  targetPathFromRoot: 'password',
  referralPathFromRoot: 'enabled',
  values: [true]
};

/**
 * Derive the AES-256-GCM key of the secrets from the key stored in crypto.db (base64)
 */
const deriveSecretKey = (securityKey: string): KeyObject =>
  crypto.createSecretKey(Buffer.from(crypto.hkdfSync('sha256', Buffer.from(securityKey, 'base64'), Buffer.alloc(0), SECRET_KEY_INFO, 32)));

/**
 * @peculiar/x509, loaded only once a certificate is generated: with the global polyfill it needs first (reflect-metadata),
 * not worth loading in every module using the encryption service. Required, not imported: the OIBus binary built by pkg
 * cannot run a dynamic import() of its own code
 */
const loadX509 = (): typeof import('@peculiar/x509') => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('reflect-metadata');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('@peculiar/x509') as typeof import('@peculiar/x509');
};

/**
 * The keys of the service. They are kept as `KeyObject`s, never as strings: they are not written by mistake in a log, a JSON or
 * a memory dump, and they can be given to another thread
 */
export interface EncryptionKeys {
  /** AES-256-GCM key of the secrets */
  key: KeyObject;
  /** HS256 secret signing the authentication tokens of the web server */
  tokenSecret: KeyObject;
}

/**
 * Service used to manage encryption and decryption of secrets in the config file, and to generate self-signed certificates
 */
export default class EncryptionService<TInitialized extends boolean = false> {
  private initialized = false;
  private _keys: EncryptionKeys | null = null;

  /**
   * The keys, to initialize the service of another thread (such as the OIAnalytics log transport, see `initWithKeys`)
   */
  get keys() {
    return this._keys as TInitialized extends true ? EncryptionKeys : EncryptionKeys | null;
  }

  isInitialized(): this is EncryptionService<true> {
    return this.initialized;
  }

  /**
   * @param cryptoSettings the settings read in crypto.db, not kept
   */
  init(cryptoSettings: CryptoSettings): void {
    this.initWithKeys({
      key: deriveSecretKey(cryptoSettings.securityKey),
      tokenSecret: crypto.createSecretKey(Buffer.from(cryptoSettings.tokenSecret, 'base64'))
    });
  }

  /**
   * @param keys the keys of the service of the main thread
   */
  initWithKeys(keys: EncryptionKeys): void {
    this._keys = keys;
    this.initialized = true;
  }

  /**
   * The HS256 secret signing the authentication tokens of the web server
   */
  getTokenSecret(): KeyObject {
    if (!this.isInitialized()) {
      throw Error('EncryptionService not initialized');
    }
    return this.keys.tokenSecret;
  }

  async generateSelfSignedCertificate(options: CertificateOptions): Promise<{ private: string; public: string; cert: string }> {
    // 1. Generate the key pair natively, off the event loop: RSA unless asked otherwise
    const ec = options.keyType === 'ec';
    const algorithm: webcrypto.RsaHashedKeyGenParams | (webcrypto.EcKeyGenParams & { hash: string }) = ec
      ? // the hash of the size of the curve, as TLS 1.3 pairs them (ecdsa_secp256r1_sha256, ecdsa_secp384r1_sha384)
        { name: 'ECDSA', namedCurve: `P-${options.keySize}`, hash: `SHA-${options.keySize}` }
      : {
          name: 'RSASSA-PKCS1-v1_5',
          hash: 'SHA-256', // SHA-256 is standard for OPC UA
          publicExponent: new Uint8Array([1, 0, 1]),
          modulusLength: options.keySize
        };
    const keys = await crypto.webcrypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);

    // 2. Subject & Issuer are the same for self-signed. @peculiar/x509 encodes each attribute as a PrintableString when it
    // only holds its characters, as a UTF8String otherwise (Chambéry)
    const name = [
      ['CN', options.commonName],
      ['C', options.countryName],
      ['ST', options.stateOrProvinceName],
      ['L', options.localityName],
      ['O', options.organizationName]
    ]
      .filter(([, value]) => value && value.trim() !== '')
      .map(([type, value]) => ({ [type]: [value] }));

    // 3. Create and self-sign the certificate (Node cannot build one)
    const x509 = loadX509();
    const certificate = await x509.X509CertificateGenerator.createSelfSigned(
      {
        serialNumber: '01' + crypto.randomBytes(19).toString('hex'),
        name,
        notBefore: new Date(),
        notAfter: DateTime.now().plus({ days: options.daysBeforeExpiry }).toJSDate(),
        signingAlgorithm: algorithm,
        keys,
        extensions: [
          new x509.BasicConstraintsExtension(false, undefined, true),
          new x509.KeyUsagesExtension(
            ec
              ? // an EC key only signs: it encrypts no key nor data
                x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.nonRepudiation
              : // the key usages of the self-signed application certificates of OPC UA
                x509.KeyUsageFlags.keyCertSign |
                  x509.KeyUsageFlags.digitalSignature |
                  x509.KeyUsageFlags.nonRepudiation |
                  x509.KeyUsageFlags.keyEncipherment |
                  x509.KeyUsageFlags.dataEncipherment
          ),
          new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth, x509.ExtendedKeyUsage.clientAuth]),
          new x509.SubjectAlternativeNameExtension([
            { type: 'url', value: `urn:${os.hostname()}:OIBus` },
            { type: 'dns', value: os.hostname() },
            // So that the web server can be reached locally with a certificate trusted by the browser
            { type: 'dns', value: 'localhost' },
            { type: 'ip', value: '127.0.0.1' },
            { type: 'ip', value: '::1' }
          ])
        ]
      },
      crypto.webcrypto as Crypto
    );

    // 4. Export to PEM: the private key in PKCS#1 (RSA) or PKCS#8 (EC, which PKCS#1 cannot hold), the public key in SPKI
    return {
      private: crypto.KeyObject.from(keys.privateKey)
        .export({ type: ec ? 'pkcs8' : 'pkcs1', format: 'pem' })
        .toString(),
      public: crypto.KeyObject.from(keys.publicKey).export({ type: 'spki', format: 'pem' }).toString(),
      cert: certificate.toString('pem')
    };
  }

  /**
   * Encrypt the secrets of settings. One left empty keeps the saved one (`oldSettings`), for the server it was saved for only
   * (see `keepSavedSecret`), and for the same row of an array (see `matchSavedRows`).
   * @param parentSentElsewhere whether the settings these ones are in name another server than the saved ones
   * @throws OIBusValidationError when a secret must be entered again
   */
  encryptConnectorSecrets<T>(newSettings: T, oldSettings: T | null, formSettings: OIBusObjectAttribute, parentSentElsewhere = false): T {
    const encryptedSettings: Record<string, string | object | Array<object>> = JSON.parse(JSON.stringify(newSettings)) as Record<
      string,
      string | object | Array<object>
    >;

    const previousSettings: Record<string, string | object | Array<object>> | null = oldSettings
      ? (JSON.parse(JSON.stringify(oldSettings)) as Record<string, string | object | Array<object>>)
      : null;
    const sentElsewhere =
      parentSentElsewhere || (previousSettings !== null && sendsSecretsElsewhere(encryptedSettings, previousSettings, formSettings));

    for (const attribute of formSettings.attributes) {
      const fieldSettings = withProxyAsObject(attribute);
      if (fieldSettings.type === 'secret') {
        const secret = toSecretText(fieldSettings.key, encryptedSettings[fieldSettings.key]);
        if (secret) {
          encryptedSettings[fieldSettings.key] = this.encryptText(secret);
        } else {
          encryptedSettings[fieldSettings.key] =
            keepSavedSecret(
              fieldSettings.key,
              (previousSettings?.[fieldSettings.key] as string | undefined) || '',
              sentElsewhere,
              isSecretUsed(fieldSettings.key, encryptedSettings, formSettings)
            ) ?? '';
        }
      } else if (fieldSettings.type === 'array' && encryptedSettings[fieldSettings.key]) {
        const rows = encryptedSettings[fieldSettings.key] as Array<Record<string, unknown>>;
        const previousRows = previousSettings?.[fieldSettings.key];
        const savedRows = matchSavedRows(
          rows,
          Array.isArray(previousRows) ? (previousRows as Array<Record<string, unknown>>) : [],
          fieldSettings.rootAttribute,
          row => this.filterSecrets(row, fieldSettings.rootAttribute)
        );
        encryptedSettings[fieldSettings.key] = rows.map((row, index) =>
          this.encryptConnectorSecrets<object>(row, savedRows[index], fieldSettings.rootAttribute, sentElsewhere)
        );
      } else if (fieldSettings.type === 'object' && encryptedSettings[fieldSettings.key]) {
        encryptedSettings[fieldSettings.key] = this.encryptConnectorSecrets<object>(
          encryptedSettings[fieldSettings.key] as object,
          previousSettings ? (previousSettings[fieldSettings.key] as object) || null : null,
          // The password of a proxy is only sent to the proxy, and is not used while the proxy is not
          attribute.type === 'proxy' ? { ...fieldSettings, enablingConditions: [PROXY_PASSWORD_CONDITION] } : fieldSettings,
          attribute.type !== 'proxy' && sentElsewhere
        );
      }
    }
    return encryptedSettings as T;
  }

  decryptConnectorSecrets<T>(newSettings: T, formSettings: OIBusObjectAttribute): T {
    const decryptedSettings: Record<string, string | object | Array<object>> = JSON.parse(JSON.stringify(newSettings)) as Record<
      string,
      string | object | Array<object>
    >;

    for (const fieldSettings of formSettings.attributes.map(withProxyAsObject)) {
      if (fieldSettings.type === 'secret') {
        decryptedSettings[fieldSettings.key] = decryptedSettings[fieldSettings.key]
          ? this.decryptText(decryptedSettings[fieldSettings.key] as string)
          : '';
      } else if (fieldSettings.type === 'array' && decryptedSettings[fieldSettings.key]) {
        for (let i = 0; i < (decryptedSettings[fieldSettings.key] as Array<object>).length; i++) {
          (decryptedSettings[fieldSettings.key] as Array<object>)[i] = this.decryptConnectorSecrets<object>(
            (decryptedSettings[fieldSettings.key] as Array<object>)[i],
            fieldSettings.rootAttribute
          );
        }
      } else if (fieldSettings.type === 'object' && decryptedSettings[fieldSettings.key]) {
        decryptedSettings[fieldSettings.key] = this.decryptConnectorSecrets<object>(
          decryptedSettings[fieldSettings.key] as object,
          fieldSettings
        );
      }
    }
    return decryptedSettings as T;
  }

  filterSecrets<T>(connectorSettings: T, formSettings: OIBusObjectAttribute): T {
    const previousSettings: Record<string, string | object | Array<object>> | null = JSON.parse(
      JSON.stringify(connectorSettings)
    ) as Record<string, string | object | Array<object>>;
    for (const fieldSettings of formSettings.attributes.map(withProxyAsObject)) {
      if (fieldSettings.type === 'secret') {
        previousSettings[fieldSettings.key] = '';
      } else if (fieldSettings.type === 'array' && previousSettings[fieldSettings.key]) {
        for (let i = 0; i < (previousSettings[fieldSettings.key] as Array<object>).length; i++) {
          (previousSettings[fieldSettings.key] as Array<object>)[i] = this.filterSecrets(
            (previousSettings[fieldSettings.key] as Array<object>)[i],
            fieldSettings.rootAttribute
          );
        }
      } else if (fieldSettings.type === 'object' && previousSettings[fieldSettings.key]) {
        previousSettings[fieldSettings.key] = this.filterSecrets<object>(previousSettings[fieldSettings.key] as object, fieldSettings);
      }
    }
    return previousSettings as T;
  }

  /**
   * Returns the text encrypted with AES-256-GCM and a random nonce, or an empty string when the parameter is falsy
   */
  encryptText(plainText?: string | null): string {
    if (!this.isInitialized()) {
      throw Error('EncryptionService not initialized');
    }

    // Manage empty strings
    if (!plainText) {
      return '';
    }

    const nonce = crypto.randomBytes(NONCE_LENGTH);
    const cipher = crypto.createCipheriv(SECRET_ENCRYPTION_ALGORITHM, this.keys.key, nonce, { authTagLength: AUTH_TAG_LENGTH });
    const encryptedData = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, encryptedData, cipher.getAuthTag()]).toString('base64');
  }

  /**
   * Returns the decrypted text or an empty string when the parameter is falsy. Throws when the text was altered.
   */
  decryptText(encryptedText?: string | null): string {
    if (!this.isInitialized()) {
      throw Error('EncryptionService not initialized');
    }

    // Manage empty strings
    if (!encryptedText) {
      return '';
    }

    const data = Buffer.from(encryptedText, 'base64');
    if (data.length < NONCE_LENGTH + AUTH_TAG_LENGTH) {
      throw Error('Invalid encrypted text');
    }
    const decipher = crypto.createDecipheriv(SECRET_ENCRYPTION_ALGORITHM, this.keys.key, data.subarray(0, NONCE_LENGTH), {
      authTagLength: AUTH_TAG_LENGTH
    });
    decipher.setAuthTag(data.subarray(data.length - AUTH_TAG_LENGTH));
    return Buffer.concat([decipher.update(data.subarray(NONCE_LENGTH, data.length - AUTH_TAG_LENGTH)), decipher.final()]).toString('utf8');
  }

  /**
   * Decrypt a text encrypted by OIAnalytics with the public key of OIBus. The private keys are tried in turn: the text may
   * have been encrypted with the public key replaced by the last key rotation.
   * @param privateKeys the current private key, then the previous one if any
   */
  decryptTextWithPrivateKey(encryptedText: string, privateKeys: Array<string>): string {
    return this.privateDecrypt(Buffer.from(encryptedText, 'base64'), privateKeys).toString();
  }

  /**
   * Decrypt a secret too large for RSA-OAEP (a private key in PEM format), encrypted by OIAnalytics with the public key of
   * OIBus: its AES-256-GCM key is decrypted with the private key of OIBus, then the secret with this AES key.
   * @param privateKeys the current private key, then the previous one if any
   */
  decryptSecretWithPrivateKey(secret: OIAnalyticsEncryptedSecretDTO, privateKeys: Array<string>): string {
    const key = this.privateDecrypt(Buffer.from(secret.encryptedKey, 'base64'), privateKeys);
    const iv = Buffer.from(secret.iv, 'base64');
    const data = Buffer.from(secret.ciphertext, 'base64');
    if (key.length !== 32 || iv.length !== NONCE_LENGTH || data.length < AUTH_TAG_LENGTH) {
      throw new Error('Invalid encrypted secret');
    }
    const decipher = crypto.createDecipheriv(SECRET_ENCRYPTION_ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
    decipher.setAuthTag(data.subarray(data.length - AUTH_TAG_LENGTH));
    return Buffer.concat([decipher.update(data.subarray(0, data.length - AUTH_TAG_LENGTH)), decipher.final()]).toString('utf8');
  }

  /**
   * Decrypt data encrypted with the public key of OIBus (RSA-OAEP, SHA-256), trying the private keys in turn.
   */
  private privateDecrypt(data: Buffer, privateKeys: Array<string>): Buffer {
    let lastError: unknown = new Error('No private key to decrypt the text');
    for (const privateKey of privateKeys) {
      try {
        return crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, data);
      } catch (error: unknown) {
        lastError = error;
      }
    }
    throw lastError;
  }

  decryptSecretsWithPrivateKey<T>(newSettings: T, formSettings: OIBusObjectAttribute, privateKeys: Array<string>): T {
    const encryptedSettings: Record<string, string | object | Array<object>> = JSON.parse(JSON.stringify(newSettings)) as Record<
      string,
      string | object | Array<object>
    >;

    for (const fieldSettings of formSettings.attributes.map(withProxyAsObject)) {
      if (fieldSettings.type === 'secret') {
        if (encryptedSettings[fieldSettings.key]) {
          encryptedSettings[fieldSettings.key] = this.decryptTextWithPrivateKey(
            encryptedSettings[fieldSettings.key] as string,
            privateKeys
          );
        } else {
          encryptedSettings[fieldSettings.key] = '';
        }
      } else if (fieldSettings.type === 'array' && encryptedSettings[fieldSettings.key]) {
        for (let i = 0; i < (encryptedSettings[fieldSettings.key] as Array<object>).length; i++) {
          (encryptedSettings[fieldSettings.key] as Array<object>)[i] = this.decryptSecretsWithPrivateKey<object>(
            (encryptedSettings[fieldSettings.key] as Array<object>)[i],
            fieldSettings.rootAttribute,
            privateKeys
          );
        }
      } else if (fieldSettings.type === 'object' && encryptedSettings[fieldSettings.key]) {
        encryptedSettings[fieldSettings.key] = this.decryptSecretsWithPrivateKey<object>(
          encryptedSettings[fieldSettings.key] as object,
          fieldSettings,
          privateKeys
        );
      }
    }
    return encryptedSettings as T;
  }
}

/**
 * The service of the application: imported where it is used, never passed as a parameter (a module is loaded once, so
 * this constant is the only instance). Another thread (a pino transport) loads the module again, and must init its own.
 */
export const encryptionService = new EncryptionService();
