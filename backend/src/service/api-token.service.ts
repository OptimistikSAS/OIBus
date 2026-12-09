import crypto from 'node:crypto';

import { API_TOKEN_PREFIX, API_TOKEN_SCOPES } from '../../shared/model/domain/api-token.model';
import type { ApiTokenCommandDTO, ApiTokenDTO } from '../../shared/model/internal/api-token.model';

import type { ApiToken } from '../model/api-token.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import type { User } from '../model/user.model';
import type ApiTokenRepository from '../repository/config/api-token.repository';
import type UserRepository from '../repository/config/user.repository';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';
import { apiTokenSchema } from '../web-server/controllers/validators/oibus-validation-schema';

/** The random bytes of a secret: 256 bits, so that its hash can be stored without a slow, salted hashing */
const SECRET_BYTES = 32;
/** The characters of the secret kept to tell the tokens apart, after the prefix */
const SHOWN_SECRET_CHARACTERS = 6;
/** The last use of a token is recorded once a minute at most, or when it is used from another address */
const LAST_USE_RECORDING_INTERVAL = 60_000;

const hashSecret = (secret: string): string => crypto.createHash('sha256').update(secret).digest('hex');

/** What an API token authenticates: the token, and the user it acts as */
export interface ApiTokenAuthentication {
  token: ApiToken;
  user: User;
}

export default class ApiTokenService {
  private readonly validator: JoiValidator;
  private readonly apiTokenRepository: ApiTokenRepository;
  private readonly userRepository: UserRepository;

  constructor(validator: JoiValidator, apiTokenRepository: ApiTokenRepository, userRepository: UserRepository) {
    this.validator = validator;
    this.apiTokenRepository = apiTokenRepository;
    this.userRepository = userRepository;
  }

  /** The tokens of a user */
  list(userId: string): Array<ApiToken> {
    return this.apiTokenRepository.findAllByUser(userId);
  }

  /**
   * Creates a token for a user, and returns it with its secret: the only time it is known, since only its hash is stored
   */
  async create(command: ApiTokenCommandDTO, userId: string): Promise<{ token: ApiToken; secret: string }> {
    await this.validator.validate(apiTokenSchema, command);
    const name = command.name.trim();
    if (command.expiresAt !== null && new Date(command.expiresAt).getTime() <= Date.now()) {
      throw new OIBusValidationError('The expiry date of the API token must be in the future');
    }
    if (this.apiTokenRepository.findAllByUser(userId).some(token => token.name === name)) {
      throw new OIBusValidationError(`An API token named "${name}" already exists`);
    }
    const secret = `${API_TOKEN_PREFIX}${crypto.randomBytes(SECRET_BYTES).toString('base64url')}`;
    const token = this.apiTokenRepository.create(
      {
        name,
        // Stored in the order of the scopes, whatever the order of the command
        scopes: API_TOKEN_SCOPES.filter(scope => command.scopes.includes(scope)),
        expiresAt: command.expiresAt !== null ? new Date(command.expiresAt).toISOString() : null,
        prefix: secret.slice(0, API_TOKEN_PREFIX.length + SHOWN_SECRET_CHARACTERS),
        secretHash: hashSecret(secret)
      },
      userId
    );
    return { token, secret };
  }

  /** Revokes a token of a user, who can only revoke their own tokens: it is refused from the next request on */
  delete(tokenId: string, userId: string): void {
    const token = this.apiTokenRepository.findById(tokenId);
    if (!token || token.userId !== userId) {
      throw new NotFoundError(`API token "${tokenId}" not found`);
    }
    this.apiTokenRepository.delete(token.id, userId);
  }

  /**
   * Finds the valid token of a secret, and the user it acts as, recording its use. Returns null when the secret is not
   * the one of a token, or when its token has expired.
   */
  authenticate(secret: string, address: string | null): ApiTokenAuthentication | null {
    if (!secret.startsWith(API_TOKEN_PREFIX)) {
      return null;
    }
    const token = this.apiTokenRepository.findBySecretHash(hashSecret(secret));
    const now = Date.now();
    if (!token || (token.expiresAt !== null && new Date(token.expiresAt).getTime() <= now)) {
      return null;
    }
    const user = this.userRepository.findById(token.userId);
    if (!user) {
      return null;
    }
    if (
      token.lastUsedAt === null ||
      now - new Date(token.lastUsedAt).getTime() >= LAST_USE_RECORDING_INTERVAL ||
      token.lastUsedAddress !== address
    ) {
      this.apiTokenRepository.recordUse(token.id, new Date(now).toISOString(), address);
    }
    return { token, user };
  }
}

export const toApiTokenDTO = (token: ApiToken): ApiTokenDTO => ({
  id: token.id,
  name: token.name,
  prefix: token.prefix,
  scopes: token.scopes,
  expiresAt: token.expiresAt,
  lastUsedAt: token.lastUsedAt,
  lastUsedAddress: token.lastUsedAddress,
  createdAt: token.createdAt
});
