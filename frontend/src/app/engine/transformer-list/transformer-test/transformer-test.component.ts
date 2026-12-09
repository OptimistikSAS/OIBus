import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, OnChanges, signal, SimpleChanges } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbDropdownModule } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import Papa from 'papaparse';

import { CustomTransformerCommandDTO } from '@oibus/shared/api/transformer.model';
import { createPageFromArray, Page } from '@oibus/shared/common/types';
import { OIBusObjectAttribute } from '@oibus/shared/connector/form.model';
import { TransformerTestResponse } from '@oibus/shared/internal/transformer.model';

import { TransformerService } from '../../../services/transformer.service';
import { DatetimePipe } from '../../../shared/datetime.pipe';
import { getMessageFromHttpErrorResponse } from '../../../shared/error-interceptor.service';
import { FileSizePipe } from '../../../shared/file-size.pipe';
import { addAttributeToForm, addEnablingConditions } from '../../../shared/form/dynamic-form.builder';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../../shared/form/form-validation-directives';
import { OiCodeBlockComponent } from '../../../shared/form/oi-code-block/oi-code-block.component';
import { OIBusObjectFormControlComponent } from '../../../shared/form/oibus-object-form-control/oibus-object-form-control.component';
import { trackControl } from '../../../shared/form/tracked-control';
import { PaginationComponent } from '../../../shared/pagination/pagination.component';
import { ContentDisplayMode } from '../../../south/south-items/south-item-test/item-test-result/item-test-result.component';

const PAGE_SIZE = 10;

@Component({
  selector: 'oi-transformer-test',
  templateUrl: './transformer-test.component.html',
  styleUrl: './transformer-test.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    TranslateDirective,
    TranslatePipe,
    OI_FORM_VALIDATION_DIRECTIVES,
    OiCodeBlockComponent,
    OIBusObjectFormControlComponent,
    NgbDropdownModule,
    PaginationComponent,
    FileSizePipe,
    DatetimePipe
  ]
})
export class TransformerTestComponent implements OnChanges {
  private readonly transformerService = inject(TransformerService);
  private readonly fb = inject(NonNullableFormBuilder);

  readonly transformer = input<CustomTransformerCommandDTO | null>(null);

  readonly response = signal<TransformerTestResponse | null>(null);
  readonly error = signal<string>('');
  readonly isLoading = signal<boolean>(false);

  readonly displayMode = signal<ContentDisplayMode | null>(null);
  readonly availableDisplayModes = computed((): Array<ContentDisplayMode> => {
    const r = this.response();
    if (!r) return [];
    // The first mode is the default one: the table (CSV, or JSON array), then the JSON, then the raw output
    const modes: Array<ContentDisplayMode> = [];
    let isJson = false;
    let isJsonArray = false;
    if (r.metadata.contentType === 'json') {
      try {
        isJson = true;
        isJsonArray = Array.isArray(JSON.parse(r.output));
      } catch {
        isJson = false; // output is not valid JSON
      }
    }
    if (isJsonArray || (r.metadata.contentFile.endsWith('.csv') && r.output)) {
      modes.push('table');
    }
    if (isJson) {
      modes.push('json');
    }
    modes.push('raw');
    return modes;
  });

  readonly displayModeIcons: Record<ContentDisplayMode, string> = {
    table: 'fa-table',
    raw: 'fa-file-lines',
    json: 'fa-code'
  };

  readonly outputLanguage = computed(() => (this.displayMode() === 'json' ? 'json' : 'plaintext'));

  readonly numberOfElements = computed(() => {
    const r = this.response();
    if (!r || r.metadata.contentType !== 'json') return null;
    try {
      return Array.isArray(JSON.parse(r.output)) ? r.metadata.numberOfElement : null;
    } catch {
      return null;
    }
  });

  readonly csvDelimiter = signal<string>(',');

  readonly tableHeaders = signal<Array<string>>([]);
  readonly tablePage = signal<Page<Array<string>>>({ content: [], totalElements: 0, totalPages: 0, size: PAGE_SIZE, number: 0 });

  readonly form = this.fb.group({
    inputData: ['', Validators.required],
    options: this.fb.group({})
  });
  // the input data is changed by the code editor and by the input template loading, outside of Angular events
  private readonly trackedForm = trackControl(() => this.form);
  readonly formValid = computed(() => this.trackedForm()!.valid);
  readonly outputControl = this.fb.control('');

  private prevInputType: string | null = null;
  private prevManifestJson: string | null = null;

  ngOnChanges(changes: SimpleChanges) {
    if (!changes['transformer']) return;
    const transformer = this.transformer();
    if (!transformer) {
      this.prevInputType = null;
      this.prevManifestJson = null;
      return;
    }

    if (transformer.inputType !== this.prevInputType) {
      this.prevInputType = transformer.inputType;
      this.loadInputTemplate(transformer.inputType);
    }

    const manifestJson = JSON.stringify(transformer.customManifest.attributes);
    if (manifestJson !== this.prevManifestJson) {
      this.prevManifestJson = manifestJson;
      this.createOptionsForm(transformer.customManifest);
    }
  }

  changeCsvDelimiter(delimiter: string) {
    this.csvDelimiter.set(delimiter);
    this.buildTablePage(0);
  }

  changeDisplayMode(mode: ContentDisplayMode) {
    this.displayMode.set(mode);
    const r = this.response();
    if (!r) return;
    if (mode === 'table') {
      this.buildTablePage(0);
    } else {
      this.setOutputForMode(mode, r.output);
    }
  }

  buildTablePage(pageNumber: number) {
    const r = this.response();
    if (!r) return;

    if (r.metadata.contentFile.endsWith('.csv')) {
      this.buildCsvTablePage(r.output, pageNumber);
    } else {
      this.buildJsonTablePage(r.output, pageNumber);
    }
  }

  private buildCsvTablePage(output: string, pageNumber: number) {
    const rows = Papa.parse<Array<string>>(output, { delimiter: this.csvDelimiter() }).data;
    this.tableHeaders.set(rows.shift() ?? []);
    this.tablePage.set(createPageFromArray(rows, PAGE_SIZE, pageNumber));
  }

  private buildJsonTablePage(output: string, pageNumber: number) {
    try {
      const arr = JSON.parse(output) as Array<unknown>;
      if (arr.length > 0 && typeof arr[0] === 'object' && arr[0] !== null) {
        const tableHeaders = Object.keys(arr[0] as object);
        this.tableHeaders.set(tableHeaders);
        const rows = (arr as Array<Record<string, unknown>>).map(item =>
          tableHeaders.map(h => {
            const val = item[h];
            return typeof val === 'object' ? JSON.stringify(val) : String(val ?? '');
          })
        );
        this.tablePage.set(createPageFromArray(rows, PAGE_SIZE, pageNumber));
      } else {
        this.tableHeaders.set(['value']);
        this.tablePage.set(
          createPageFromArray(
            arr.map(item => [String(item)]),
            PAGE_SIZE,
            pageNumber
          )
        );
      }
    } catch {
      this.tablePage.set({ content: [], totalElements: 0, totalPages: 0, size: PAGE_SIZE, number: 0 });
    }
  }

  private loadInputTemplate(inputType: string) {
    this.isLoading.set(true);
    this.error.set('');
    this.transformerService.getInputTemplate(inputType).subscribe({
      next: template => {
        this.form.patchValue({ inputData: template.data });
        this.isLoading.set(false);
      },
      error: err => {
        this.error.set('Failed to load input template: ' + err.message);
        this.isLoading.set(false);
      }
    });
  }

  private createOptionsForm(manifest: OIBusObjectAttribute) {
    this.form.setControl('options', this.fb.group({}));
    for (const attribute of manifest.attributes) {
      addAttributeToForm(this.fb, this.form.controls.options, attribute);
    }
    addEnablingConditions(this.form.controls.options, manifest.enablingConditions);
  }

  private setOutputForMode(mode: ContentDisplayMode, output: string) {
    if (mode === 'json') {
      try {
        this.outputControl.setValue(JSON.stringify(JSON.parse(output), null, 2));
      } catch {
        this.outputControl.setValue(output);
      }
    } else {
      this.outputControl.setValue(output);
    }
  }

  test() {
    const transformer = this.transformer();
    if (!this.form.valid || !transformer) return;

    const formValue = this.form.value;
    this.isLoading.set(true);
    this.error.set('');
    this.response.set(null);
    this.displayMode.set(null);

    this.transformerService
      .test(transformer, {
        inputData: formValue.inputData!,
        options: formValue.options || {}
      })
      .subscribe({
        next: response => {
          this.error.set('');
          this.response.set(response);
          const modes = this.availableDisplayModes();
          const initialMode = modes[0] ?? null;
          this.displayMode.set(initialMode);
          if (initialMode === 'table') {
            this.buildTablePage(0);
          } else if (initialMode) {
            this.setOutputForMode(initialMode, response.output);
          }
          this.isLoading.set(false);
        },
        error: (err: HttpErrorResponse) => {
          this.response.set(null);
          this.displayMode.set(null);
          this.error.set(getMessageFromHttpErrorResponse(err));
          this.isLoading.set(false);
        }
      });
  }
}
