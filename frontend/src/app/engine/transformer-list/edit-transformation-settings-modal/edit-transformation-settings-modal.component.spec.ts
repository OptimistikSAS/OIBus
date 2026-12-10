import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import { buildEngineSettings } from '../../../../test/builders';
import { catchUnhandledErrors } from '../../../../test/unhandled-errors';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { EngineService } from '../../../services/engine.service';
import { DefaultValidationErrorsComponent } from '../../../shared/default-validation-errors/default-validation-errors.component';
import { NotificationService } from '../../../shared/notification.service';
import { EditTransformationSettingsModalComponent } from './edit-transformation-settings-modal.component';

class EditTransformationSettingsModalTester {
  readonly fixture = TestBed.createComponent(EditTransformationSettingsModalComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { name: 'Run limits' });
  readonly largeFileSize = this.root.getByLabelText('Large file size');
  readonly maxConcurrentLargeFiles = this.root.getByLabelText('Large files transformed at once');
  readonly maxConcurrentCustomTransformers = this.root.getByLabelText('Custom transformers running at once');
  readonly customTransformerMemory = this.root.getByLabelText('Custom transformer memory');
  readonly saveButton = this.root.getByRole('button', { name: 'Save' });
  readonly cancelButton = this.root.getByRole('button', { name: 'Cancel' });

  constructor() {
    this.fixture.componentInstance.initialize(
      buildEngineSettings({
        transformation: { largeFileSize: 32, maxConcurrentLargeFiles: 4, maxConcurrentCustomTransformers: 6, customTransformerMemory: 512 }
      })
    );
  }
}

describe('EditTransformationSettingsModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;
  let engineService: MockObject<EngineService>;
  let notificationService: MockObject<NotificationService>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    engineService = createMock(EngineService);
    notificationService = createMock(NotificationService);

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: EngineService, useValue: engineService },
        { provide: NotificationService, useValue: notificationService }
      ]
    });

    TestBed.createComponent(DefaultValidationErrorsComponent).detectChanges();
  });

  test('should initialize the form with the transformation settings', async () => {
    const tester = new EditTransformationSettingsModalTester();

    await expect.element(tester.title).toBeInTheDocument();
    await expect.element(tester.largeFileSize).toHaveValue(32);
    await expect.element(tester.maxConcurrentLargeFiles).toHaveValue(4);
    await expect.element(tester.maxConcurrentCustomTransformers).toHaveValue(6);
    await expect.element(tester.customTransformerMemory).toHaveValue(512);
  });

  test('should save the transformation settings and close the modal', async () => {
    engineService.updateEngineTransformation.mockReturnValue(of(undefined));
    const tester = new EditTransformationSettingsModalTester();

    await tester.largeFileSize.fill('8');
    await tester.maxConcurrentLargeFiles.fill('1');
    await tester.maxConcurrentCustomTransformers.fill('2');
    await tester.customTransformerMemory.fill('128');
    await tester.saveButton.click();

    expect(engineService.updateEngineTransformation).toHaveBeenCalledWith({
      largeFileSize: 8,
      maxConcurrentLargeFiles: 1,
      maxConcurrentCustomTransformers: 2,
      customTransformerMemory: 128
    });
    expect(notificationService.success).toHaveBeenCalledWith('engine.transformation-settings.updated');
    expect(activeModal.close).toHaveBeenCalled();
  });

  test.each([
    ['largeFileSize', '', 'This field is required'],
    ['largeFileSize', '1.5', 'The number must be a positive integer'],
    ['maxConcurrentLargeFiles', '65', 'This field must be at most 64'],
    ['maxConcurrentCustomTransformers', '2.5', 'The number must be a positive integer'],
    ['customTransformerMemory', '16', 'This field must be at least 32']
  ] as const)('should not save when %s is %j', async (field, value, error) => {
    const tester = new EditTransformationSettingsModalTester();

    await tester[field].fill(value);
    await tester.saveButton.click();

    await expect.element(tester.root.getByText(error)).toBeInTheDocument();
    expect(engineService.updateEngineTransformation).not.toHaveBeenCalled();
  });

  test('should keep the modal open when the save fails', async () => {
    const unhandledError = catchUnhandledErrors();
    engineService.updateEngineTransformation.mockReturnValue(throwError(() => new Error('boom')));
    const tester = new EditTransformationSettingsModalTester();

    await tester.saveButton.click();

    await vi.waitFor(() => expect(unhandledError).toHaveBeenCalledWith(new Error('boom')));
    expect(notificationService.success).not.toHaveBeenCalled();
    expect(activeModal.close).not.toHaveBeenCalled();
  });

  test('should dismiss the modal on cancel', async () => {
    const tester = new EditTransformationSettingsModalTester();

    await tester.cancelButton.click();

    expect(engineService.updateEngineTransformation).not.toHaveBeenCalled();
    expect(activeModal.dismiss).toHaveBeenCalled();
  });
});
