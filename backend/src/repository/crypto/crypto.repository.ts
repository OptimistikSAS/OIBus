import crypto from 'node:crypto';

import type { Database } from 'better-sqlite3';

import type { CryptoSettings } from '../../../shared/model/domain/engine.model';

export const CRYPTO_TABLE = 'crypto';

/**
 * Repository used for engine settings
 */
export default class CryptoRepository {
  private readonly database: Database;

  constructor(database: Database) {
    this.database = database;
  }

  getCryptoSettings(oibusId: string): CryptoSettings | null {
    const query = `SELECT security_key, token_secret FROM ${CRYPTO_TABLE} WHERE id = ?;`;

    const result = this.database.prepare(query).get(oibusId);
    if (!result) return null;
    return this.toCryptoSettings(result as Record<string, string>);
  }

  /**
   * Create engine settings in the database.
   */
  createCryptoSettings(oibusId: string): void {
    if (this.getCryptoSettings(oibusId)) {
      return;
    }

    // 32 bytes of random data each: the key of the secrets, and the secret signing the authentication tokens
    const securityKey = crypto.randomBytes(32);
    const tokenSecret = crypto.randomBytes(32);

    const query = `INSERT INTO ${CRYPTO_TABLE} (id, security_key, token_secret) VALUES (?, ?, ?);`;
    this.database.prepare(query).run(oibusId, securityKey.toString('base64'), tokenSecret.toString('base64'));
  }

  private toCryptoSettings(result: Record<string, string>): CryptoSettings {
    return {
      securityKey: result.security_key,
      tokenSecret: result.token_secret
    };
  }
}
