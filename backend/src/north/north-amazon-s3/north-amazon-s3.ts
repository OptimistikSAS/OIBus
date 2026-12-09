import type { Readable } from 'node:stream';

import { HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';

import type { NorthAmazonS3Settings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';

import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import { encryptionService } from '../../service/encryption.service';
import { createProxyAgent } from '../../service/proxy.utils';
import NorthConnector from '../north-connector';

/**
 * Class NorthAmazonS3 - sends files to Amazon AWS S3
 */
export default class NorthAmazonS3 extends NorthConnector<NorthAmazonS3Settings> {
  private s3: S3Client | undefined;

  private readonly certificateService: CertificateService;

  constructor(connector: NorthConnectorEntity<NorthAmazonS3Settings>, cacheService: CacheService, certificateService: CertificateService) {
    super(connector, cacheService);
    this.certificateService = certificateService;
  }

  supportedTypes(): Array<string> {
    return ['file'];
  }

  async start(): Promise<void> {
    await super.start();
    this.prepareConnection(this.connector.settings);
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    this.prepareConnection(this.connector.settings);

    try {
      await this.s3!.send(
        new HeadBucketCommand({
          Bucket: this.connector.settings.bucket
        })
      );
      this.logger.info(`Access to bucket "${this.connector.settings.bucket}" allowed`);
    } catch (error: unknown) {
      throw new Error(`Error testing Amazon S3 connection: ${(error as Error).message}`);
    }
    return {
      items: [
        { key: 'Bucket', value: this.connector.settings.bucket },
        { key: 'Region', value: this.connector.settings.region }
      ]
    };
  }

  override async handleContent(contentStream: Readable, cacheMetadata: CacheMetadata): Promise<void> {
    const params = {
      Bucket: this.connector.settings.bucket,
      Body: contentStream,
      Key: `${this.connector.settings.folder}/${cacheMetadata.contentFile}`
    };
    await this.s3!.send(new PutObjectCommand(params));
  }

  prepareConnection(settings: NorthAmazonS3Settings): void {
    const proxyAgent = createProxyAgent(settings.proxy, this.certificateService);

    this.s3 = new S3Client({
      region: settings.region,
      credentials: {
        accessKeyId: settings.accessKey,
        secretAccessKey: encryptionService.decryptText(settings.secretKey)
      },
      requestHandler: proxyAgent
        ? new NodeHttpHandler({
            httpsAgent: proxyAgent
          })
        : undefined
    });
  }
}
