import fs from 'node:fs/promises';

import {
  Body,
  Controller,
  Delete,
  FormField,
  Get,
  Path,
  Post,
  Put,
  Query,
  Request,
  Route,
  Security,
  SuccessResponse,
  Tags,
  UploadedFile
} from '@tsoa/runtime';

import type {
  CertificateAuthorityDTO,
  CertificateCommandDTO,
  CertificateDTO,
  CertificateExportFormat,
  CertificatePrivateKeyExportCommandDTO,
  CertificateRevokeCommandDTO,
  SshHostKeyImportCommandDTO
} from '../../../shared/model/api/certificate.model';
import type { CertificatePurpose } from '../../../shared/model/domain/certificate.model';
import { CERTIFICATE_PURPOSES } from '../../../shared/model/domain/certificate.model';

import { OIBusValidationError } from '../../model/types';
import type CertificateService from '../../service/certificate.service';
import { toCertificateDTO } from '../../service/certificate.service';
import { sanitizeFilename } from '../../service/utils';
import { SECURITY_SCHEME } from '../authentication';
import type { CustomExpressRequest } from '../express';

@Route('/api/certificates')
@Tags('Certificates')
/**
 * Certificate Management API
 * @description Endpoints for managing SSL/TLS certificates used for secure communication
 */
export class CertificateController extends Controller {
  /**
   * Retrieves the certificates of the store (X.509 certificates and host keys of SSH servers, revoked ones included), with
   * their validity and what uses them
   * @summary List all certificates
   * @returns {Array<CertificateDTO>} Array of certificate objects
   */
  @Get('/')
  @Security(SECURITY_SCHEME, ['read:config'])
  list(@Request() request: CustomExpressRequest): Array<CertificateDTO> {
    const certificateService: CertificateService = request.services.certificateService;
    const usages = certificateService.findAllUsages();
    return certificateService
      .list()
      .map(certificate =>
        toCertificateDTO(certificate, id => request.services.userService.getUserInfo(id), usages.get(certificate.id) ?? [])
      );
  }

  /**
   * Retrieves the certification authorities the standard validation of the certificate of a server can trust: the ones bundled
   * with Node.js and the ones of the operating system, whether it trusts each one now (see the engine general settings), and
   * the entry of the store revoking it. OIBus never changes these lists: it can only revoke one of them.
   * @summary List the certification authorities of Node.js and of the operating system
   * @returns {Array<CertificateAuthorityDTO>} The certification authorities, sorted by subject
   */
  @Get('/authorities')
  @Security(SECURITY_SCHEME, ['read:config'])
  listAuthorities(@Request() request: CustomExpressRequest): Array<CertificateAuthorityDTO> {
    const certificateService: CertificateService = request.services.certificateService;
    return certificateService.listAuthorities(request.services.oIBusService.getEngineSettings().general.standardCertificateAuthorities);
  }

  /**
   * Revokes a certification authority of Node.js or of the operating system in OIBus: the standard validation no longer trusts
   * it, and every validation refuses a server it issued. Neither list changes: an entry of the store revokes it, and
   * reinstating this entry trusts it again. Refused for the certification authority through which the registration reached
   * OIAnalytics at its last connection.
   * @summary Revoke a certification authority of Node.js or of the operating system
   * @param fingerprint The SHA-256 fingerprint of the certification authority, colon-separated hexadecimal
   */
  @Post('/authorities/{fingerprint}/revoke')
  @Security(SECURITY_SCHEME, ['write:certificates'])
  @SuccessResponse(204, 'Certification authority revoked successfully')
  async revokeAuthority(
    @Path() fingerprint: string,
    @Body() command: CertificateRevokeCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const certificateService: CertificateService = request.services.certificateService;
    await certificateService.revokeAuthority(fingerprint, command.reason, request.user.id);
  }

  /**
   * Exports a certification authority of Node.js or of the operating system, in the PEM format
   * @summary Export a certification authority of Node.js or of the operating system
   * @param fingerprint The SHA-256 fingerprint of the certification authority, colon-separated hexadecimal
   * @responseHeader Content-Type application/x-pem-file
   * @responseHeader Content-Disposition attachment; filename=certification-authority.pem
   */
  @Get('/authorities/{fingerprint}/export')
  @Security(SECURITY_SCHEME, ['read:config'])
  @SuccessResponse(200, 'Certification authority exported successfully')
  exportAuthority(@Path() fingerprint: string, @Request() request: CustomExpressRequest): void {
    const certificateService: CertificateService = request.services.certificateService;
    const content = certificateService.exportAuthority(fingerprint);
    request.res!.attachment(`${fingerprint.replace(/:/g, '').slice(0, 16).toLowerCase()}.pem`);
    request.res!.contentType('application/x-pem-file');
    request.res!.status(200).send(content);
  }

  /**
   * Retrieves a specific certificate by its unique identifier
   * @summary Get certificate by ID
   * @returns {CertificateDTO} The certificate object
   */
  @Get('/{certificateId}')
  @Security(SECURITY_SCHEME, ['read:config'])
  findById(@Path() certificateId: string, @Request() request: CustomExpressRequest): CertificateDTO {
    const certificateService: CertificateService = request.services.certificateService;
    return toCertificateDTO(
      certificateService.findById(certificateId),
      id => request.services.userService.getUserInfo(id),
      certificateService.findUsages(certificateId)
    );
  }

  /**
   * Creates a new certificate with the provided details
   * @summary Create certificate
   * @returns {CertificateDTO} The created certificate
   */
  @Post('/')
  @Security(SECURITY_SCHEME, ['write:certificates'])
  @SuccessResponse(201, 'Certificate created successfully')
  async create(@Body() command: CertificateCommandDTO, @Request() request: CustomExpressRequest): Promise<CertificateDTO> {
    const certificateService: CertificateService = request.services.certificateService;
    return toCertificateDTO(await certificateService.create(command, request.user.id), id => request.services.userService.getUserInfo(id));
  }

  /**
   * Imports an externally-issued certificate together with its private key, and optionally its CA chain. Without private
   * key, imports a trusted certificate: a certification authority, or the certificate of a server trusted as is, which the
   * certificate a server presents is validated against.
   * @summary Import certificate
   * @param name Certificate name
   * @param description Certificate description
   * @param certificateFile The certificate file, PEM or DER encoded
   * @param privateKeyFile The private key file, PEM (PKCS#1, PKCS#8, optionally encrypted) or DER encoded, omitted for a trusted certificate
   * @param privateKeyPassphrase The passphrase used to decrypt the private key, if it is encrypted
   * @param certificateChainFile The optional CA chain bundle (intermediate/root certificates), PEM encoded
   * @param purposes The purposes of a certificate imported with its private key, comma-separated (`server-authentication`,
   * `client-authentication`): read from its extended key usages when omitted
   * @returns {CertificateDTO} The imported certificate
   */
  @Post('/import')
  @Security(SECURITY_SCHEME, ['write:certificates'])
  @SuccessResponse(201, 'Certificate imported successfully')
  async import(
    @FormField() name: string,
    @FormField() description: string,
    @FormField() privateKeyPassphrase: string | undefined = undefined,
    @FormField() purposes: string | undefined = undefined,
    @UploadedFile('certificate') certificateFile: Express.Multer.File,
    @UploadedFile('privateKey') privateKeyFile: Express.Multer.File | undefined,
    @UploadedFile('certificateChain') certificateChainFile: Express.Multer.File | undefined,
    @Request() request: CustomExpressRequest
  ): Promise<CertificateDTO> {
    if (!certificateFile || !certificateFile.path) {
      throw new OIBusValidationError('Missing file "certificate"');
    }
    const certificateService: CertificateService = request.services.certificateService;
    try {
      const certificateContent = await fs.readFile(certificateFile.path);
      const privateKeyContent = privateKeyFile?.path ? await fs.readFile(privateKeyFile.path) : null;
      const certificateChainContent =
        certificateChainFile && certificateChainFile.path ? await fs.readFile(certificateChainFile.path) : null;
      const certificate = await certificateService.import(
        {
          name,
          description,
          certificateContent,
          privateKeyContent,
          privateKeyPassphrase: privateKeyPassphrase || null,
          certificateChainContent,
          purposes: parsePurposes(purposes)
        },
        request.user.id
      );
      return toCertificateDTO(certificate, id => request.services.userService.getUserInfo(id));
    } finally {
      try {
        await fs.unlink(certificateFile.path);
      } catch {
        // catch the error but don't fail the request
      }
      if (privateKeyFile?.path) {
        try {
          await fs.unlink(privateKeyFile.path);
        } catch {
          // catch the error but don't fail the request
        }
      }
      if (certificateChainFile && certificateChainFile.path) {
        try {
          await fs.unlink(certificateChainFile.path);
        } catch {
          // catch the error but don't fail the request
        }
      }
    }
  }

  /**
   * Adds the host key of an SSH server to the store, as a trusted entry: the SFTP connectors validate their server against
   * it
   * @summary Import SSH host key
   * @returns {CertificateDTO} The host key added
   */
  @Post('/ssh-host-keys')
  @Security(SECURITY_SCHEME, ['write:certificates'])
  @SuccessResponse(201, 'SSH host key imported successfully')
  async importSshHostKey(@Body() command: SshHostKeyImportCommandDTO, @Request() request: CustomExpressRequest): Promise<CertificateDTO> {
    const certificateService: CertificateService = request.services.certificateService;
    return toCertificateDTO(await certificateService.importSshHostKey(command, request.user.id), id =>
      request.services.userService.getUserInfo(id)
    );
  }

  /**
   * Revokes a certificate: it stays in the store, but is never presented nor trusted any more, and cannot be imported or
   * trusted again. The connectors and history queries using it are restarted, and refuse to connect until another
   * certificate is selected. A certificate revoked by mistake can be reinstated.
   * @summary Revoke certificate
   */
  @Post('/{certificateId}/revoke')
  @Security(SECURITY_SCHEME, ['write:certificates'])
  @SuccessResponse(204, 'Certificate revoked successfully')
  async revoke(
    @Path() certificateId: string,
    @Body() command: CertificateRevokeCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const certificateService: CertificateService = request.services.certificateService;
    await certificateService.revoke(certificateId, command.reason, request.user.id);
  }

  /**
   * Reinstates a certificate revoked by mistake: it is active again, and the connectors and history queries still selecting
   * it are restarted to use it.
   * @summary Reinstate certificate
   */
  @Post('/{certificateId}/reinstate')
  @Security(SECURITY_SCHEME, ['write:certificates'])
  @SuccessResponse(204, 'Certificate reinstated successfully')
  async reinstate(@Path() certificateId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const certificateService: CertificateService = request.services.certificateService;
    await certificateService.reinstate(certificateId, request.user.id);
  }

  /**
   * Exports a certificate, optionally including its CA chain. The host key of an SSH server is exported in the OpenSSH
   * format, whatever the format asked.
   * @summary Export certificate
   * @param certificateId Certificate ID
   * @param format Export format (PEM or DER)
   * @param includeChain Whether to include the CA chain (PEM only)
   * @responseHeader Content-Type application/x-pem-file
   * @responseHeader Content-Disposition attachment; filename=certificate.pem
   */
  @Get('/{certificateId}/export')
  @Security(SECURITY_SCHEME, ['read:config'])
  @SuccessResponse(200, 'Certificate exported successfully')
  exportCertificate(
    @Path() certificateId: string,
    @Query() format: CertificateExportFormat = 'PEM',
    @Query() includeChain = false,
    @Request() request: CustomExpressRequest
  ): void {
    const certificateService: CertificateService = request.services.certificateService;
    const certificate = certificateService.findById(certificateId);
    const { extension, content } = certificateService.exportCertificate(certificateId, format, includeChain);
    request.res!.attachment(`${sanitizeFilename(certificate.name)}.${extension}`);
    request.res!.contentType(extension === 'cer' ? 'application/pkix-cert' : extension === 'pub' ? 'text/plain' : 'application/x-pem-file');
    request.res!.status(200).send(content);
  }

  /**
   * Exports the private key of a certificate, re-encrypted with the given passphrase
   * @summary Export certificate private key
   * @param certificateId Certificate ID
   * @param command Passphrase used to encrypt the exported private key
   * @responseHeader Content-Type application/x-pem-file
   * @responseHeader Content-Disposition attachment; filename=private-key.pem
   */
  @Post('/{certificateId}/export/private-key')
  @Security(SECURITY_SCHEME, ['write:certificates'])
  @SuccessResponse(200, 'Private key exported successfully')
  async exportPrivateKey(
    @Path() certificateId: string,
    @Body() command: CertificatePrivateKeyExportCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const certificateService: CertificateService = request.services.certificateService;
    const certificate = certificateService.findById(certificateId);
    const content = await certificateService.exportPrivateKey(certificateId, command.passphrase, request.user.id);
    request.res!.attachment(`${sanitizeFilename(certificate.name)}-private-key.pem`);
    request.res!.contentType('application/x-pem-file');
    request.res!.status(200).send(content);
  }

  /**
   * Updates an existing certificate with new details
   * @summary Update certificate
   * @param {CertificateCommandDTO} command.body.required - Updated certificate data
   */
  @Put('/{certificateId}')
  @Security(SECURITY_SCHEME, ['write:certificates'])
  @SuccessResponse(204, 'Certificate updated successfully')
  async update(
    @Path() certificateId: string,
    @Body() command: CertificateCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const certificateService: CertificateService = request.services.certificateService;
    await certificateService.update(certificateId, command, request.user.id);
  }

  /**
   * Deletes a certificate by its unique identifier
   * @summary Delete certificate
   * @param {string} certificateId.path.required - Certificate ID
   */
  @Delete('/{certificateId}')
  @Security(SECURITY_SCHEME, ['write:certificates'])
  @SuccessResponse(204, 'Certificate deleted successfully')
  async delete(@Path() certificateId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const certificateService: CertificateService = request.services.certificateService;
    await certificateService.delete(certificateId, request.user.id);
  }
}

/** The purposes of a certificate imported, from a comma-separated form field: `null` when empty */
const parsePurposes = (purposes: string | undefined): Array<CertificatePurpose> | null => {
  const values = (purposes ?? '')
    .split(',')
    .map(purpose => purpose.trim())
    .filter(Boolean);
  const invalid = values.filter(value => !(CERTIFICATE_PURPOSES as ReadonlyArray<string>).includes(value));
  if (invalid.length > 0) {
    throw new OIBusValidationError(`Invalid certificate purposes: ${invalid.join(', ')}`);
  }
  return values.length > 0 ? (values as Array<CertificatePurpose>) : null;
};
