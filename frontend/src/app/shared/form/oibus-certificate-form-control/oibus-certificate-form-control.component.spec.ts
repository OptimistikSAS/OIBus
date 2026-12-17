import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl } from '@angular/forms';

import { of } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { OIBusCertificateAttribute } from '@oibus/shared/connector/form.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { CertificateCreator } from '../../../certificates/certificate-creator.service';
import { OIBusFormControlTester, renderOIBusFormControl } from '../oibus-form-control.testing';
import { chooseSelectOrCreateEntry, selectOrCreateEntryNames } from '../select-or-create/select-or-create.testing';
import { OibusCertificateFormControlComponent } from './oibus-certificate-form-control.component';

describe('OibusCertificateFormControlComponent', () => {
  const certificateAttribute: OIBusCertificateAttribute = {
    type: 'certificate',
    key: 'fieldName',
    translationKey: 'configuration.oibus.manifest.south.items.mssql.tracking-instant.field-name',
    purpose: 'client-authentication',
    validators: [],
    displayProperties: { row: 0, columns: 4, displayInViewMode: true }
  };
  const certificates: Array<CertificateDTO> = [
    ...testData.certificates.list,
    { ...testData.certificates.list[0], id: 'trusted', name: 'Trusted CA', kind: 'trusted', purposes: ['trust'] },
    // never offered: revoked, of another purpose or of another format
    { ...testData.certificates.list[0], id: 'revoked', name: 'Revoked', status: 'revoked' },
    { ...testData.certificates.list[0], id: 'web-server', name: 'Web server', purposes: ['server-authentication'] },
    { ...testData.certificates.list[0], id: 'ssh', name: 'SSH host key', kind: 'trusted', format: 'ssh', purposes: ['trust'] }
  ];
  let control: FormControl<string | null>;
  let tester: OIBusFormControlTester<OibusCertificateFormControlComponent>;

  let certificateCreator: MockObject<CertificateCreator>;
  let createdCertificates: WritableSignal<Array<CertificateDTO>>;

  beforeEach(() => {
    createdCertificates = signal([]);
    certificateCreator = createMock(CertificateCreator, { created: createdCertificates });
    // the creator of a field is the real one, adding through the mocked add flow
    certificateCreator.creatorFor.mockImplementation(CertificateCreator.prototype.creatorFor.bind(certificateCreator));
    TestBed.configureTestingModule({
      providers: [provideI18nTesting(), { provide: CertificateCreator, useValue: certificateCreator }]
    });
    control = new FormControl<string | null>(null);
  });

  describe('with a certificate trusted by OIBus', () => {
    beforeEach(async () => {
      tester = await renderOIBusFormControl(
        OibusCertificateFormControlComponent,
        { certificateAttribute: { ...certificateAttribute, purpose: 'trust' }, certificates },
        'fieldName',
        control
      );
    });

    test('should offer only the trusted certificates, and to import one', async () => {
      expect(await selectOrCreateEntryNames(tester.root.getByLabelText('Field name'))).toEqual([
        'No certificate',
        'Trusted CA',
        'Import a trusted certificate...'
      ]);
    });

    test('should select an imported trusted certificate', async () => {
      const imported: CertificateDTO = { ...certificates[2], id: 'imported', name: 'Imported CA' };
      certificateCreator.add.mockReturnValue(of(imported));

      await chooseSelectOrCreateEntry(tester.root.getByLabelText('Field name'), 'Import a trusted certificate...');

      expect(control.value).toBe('imported');
      expect(certificateCreator.add).toHaveBeenCalledWith({ purpose: 'trust', format: undefined, keyTypes: undefined });
    });
  });

  describe('with the host key of an SSH server', () => {
    beforeEach(async () => {
      tester = await renderOIBusFormControl(
        OibusCertificateFormControlComponent,
        { certificateAttribute: { ...certificateAttribute, purpose: 'trust', format: 'ssh' }, certificates },
        'fieldName',
        control
      );
    });

    test('should offer only the SSH host keys, and to add one', async () => {
      expect(await selectOrCreateEntryNames(tester.root.getByLabelText('Field name'))).toEqual([
        'No certificate',
        'SSH host key',
        'Add an SSH host key...'
      ]);
    });

    test('should select an SSH host key added', async () => {
      certificateCreator.add.mockReturnValue(of({ ...certificates[5], id: 'added', name: 'Added host key' }));

      await chooseSelectOrCreateEntry(tester.root.getByLabelText('Field name'), 'Add an SSH host key...');

      expect(control.value).toBe('added');
      expect(certificateCreator.add).toHaveBeenCalledWith({ purpose: 'trust', format: 'ssh', keyTypes: undefined });
    });
  });

  describe('with a certificate presented by OIBus', () => {
    beforeEach(async () => {
      // a trusted certificate has no private key: it is not offered where OIBus presents its certificate
      tester = await renderOIBusFormControl(
        OibusCertificateFormControlComponent,
        { certificateAttribute, certificates },
        'fieldName',
        control
      );
    });

    test('should offer no certificate, each certificate, and to create one', async () => {
      expect(await selectOrCreateEntryNames(tester.root.getByLabelText('Field name'))).toEqual([
        'No certificate',
        'Certificate 1',
        'Certificate 2',
        'Create a new certificate...'
      ]);
    });

    test('should update the control with the id of the selected certificate', async () => {
      await chooseSelectOrCreateEntry(tester.root.getByLabelText('Field name'), 'Certificate 2');

      expect(control.value).toBe(testData.certificates.list[1].id);
    });

    test('should select a created certificate', async () => {
      const created: CertificateDTO = { ...testData.certificates.list[0], id: 'created', name: 'Created certificate' };
      certificateCreator.add.mockReturnValue(of(created));

      await chooseSelectOrCreateEntry(tester.root.getByLabelText('Field name'), 'Create a new certificate...');

      expect(control.value).toBe('created');
      expect(certificateCreator.add).toHaveBeenCalledWith({ purpose: 'client-authentication', format: undefined, keyTypes: undefined });
    });

    test('should keep offering the certificate selected once revoked or not meant for this use, marked', async () => {
      control.setValue('revoked');

      await expect.element(tester.root.getByLabelText('Field name')).toHaveTextContent('Revoked (revoked)');
      expect(await selectOrCreateEntryNames(tester.root.getByLabelText('Field name'))).toEqual([
        'No certificate',
        'Certificate 1',
        'Certificate 2',
        'Revoked (revoked)',
        'Create a new certificate...'
      ]);

      control.setValue('web-server');
      await expect.element(tester.root.getByLabelText('Field name')).toHaveTextContent('Web server (not meant for this use)');
    });

    test('should display a value patched from outside', async () => {
      control.setValue(testData.certificates.list[0].id);

      await expect.element(tester.root.getByLabelText('Field name')).toHaveTextContent('Certificate 1');
    });
  });

  describe('with a certificate presented by OIBus of some key types', () => {
    const ecCertificate: CertificateDTO = { ...testData.certificates.list[1], keyType: 'ec', keySize: 256, keyCurve: 'P-256' };

    beforeEach(async () => {
      createdCertificates.set([
        { ...testData.certificates.list[0], id: 'created-rsa', name: 'Created RSA' },
        { ...ecCertificate, id: 'created-ec', name: 'Created EC' }
      ]);
      tester = await renderOIBusFormControl(
        OibusCertificateFormControlComponent,
        {
          certificateAttribute: { ...certificateAttribute, keyTypes: ['rsa'] },
          certificates: [
            testData.certificates.list[0],
            ecCertificate,
            { ...testData.certificates.list[0], id: 'unknown', name: 'Unreadable', keyType: null }
          ]
        },
        'fieldName',
        control
      );
    });

    test('should offer only the certificates, created ones included, of the key types the attribute accepts', async () => {
      expect(await selectOrCreateEntryNames(tester.root.getByLabelText('Field name'))).toEqual([
        'No certificate',
        'Certificate 1',
        'Created RSA',
        'Create a new certificate...'
      ]);
    });

    test('should create a certificate of the key types the attribute accepts', async () => {
      certificateCreator.add.mockReturnValue(of({ ...testData.certificates.list[0], id: 'created', name: 'Created certificate' }));

      await chooseSelectOrCreateEntry(tester.root.getByLabelText('Field name'), 'Create a new certificate...');

      expect(certificateCreator.add).toHaveBeenCalledWith({ purpose: 'client-authentication', format: undefined, keyTypes: ['rsa'] });
      expect(control.value).toBe('created');
    });
  });

  describe('with a certificate the form warns about when none is selected', () => {
    beforeEach(async () => {
      tester = await renderOIBusFormControl(
        OibusCertificateFormControlComponent,
        {
          certificateAttribute: {
            ...certificateAttribute,
            translationKey: 'configuration.oibus.manifest.south.opcua.certificate-id',
            warnedWhenEmpty: true
          },
          certificates
        },
        'fieldName',
        control
      );
    });

    test('should warn while no certificate is selected', async () => {
      const warning = tester.root.getByRole('status');
      await expect
        .element(warning)
        .toHaveTextContent(
          'No certificate selected: OIBus presents one generated at each of its starts, and the server refuses it after each ' +
            'restart until it trusts the new one. Select or create a certificate, and have the server trust it.'
        );

      await chooseSelectOrCreateEntry(tester.root.getByLabelText('OIBus client certificate'), 'Certificate 2');
      await expect.element(warning).not.toBeInTheDocument();

      // patched from outside, like the settings loaded in the form
      control.setValue(null);
      await expect.element(warning).toBeInTheDocument();
    });

    test('should not warn while the control is disabled, as its value is not used', async () => {
      // disabled by its enabling condition: the security mode None
      control.disable();
      await expect.element(tester.root.getByRole('status')).not.toBeInTheDocument();

      control.enable();
      await expect.element(tester.root.getByRole('status')).toBeInTheDocument();
    });
  });

  test('should not warn about no certificate selected when the attribute does not', async () => {
    tester = await renderOIBusFormControl(
      OibusCertificateFormControlComponent,
      { certificateAttribute, certificates },
      'fieldName',
      control
    );
    await expect.element(tester.root.getByLabelText('Field name')).toBeInTheDocument();
    await expect.element(tester.root.getByRole('status')).not.toBeInTheDocument();
  });
});
