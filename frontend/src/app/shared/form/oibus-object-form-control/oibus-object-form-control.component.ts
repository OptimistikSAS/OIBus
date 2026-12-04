import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, Directive, effect, inject, input, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { AbstractControl, ControlContainer, FormControl, FormGroup, FormGroupName, ReactiveFormsModule } from '@angular/forms';

import { TranslateDirective } from '@ngx-translate/core';
import { map } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { isEnabledOnPlatform, OIBusArrayAttribute, OIBusControlAttribute, OIBusObjectAttribute } from '@oibus/shared/connector/form.model';
import { toProxyObjectAttribute } from '@oibus/shared/connector/proxy.model';

import { EngineService } from '../../../services/engine.service';
import { BoxComponent, BoxTitleDirective } from '../../box/box.component';
import { addEnablingConditions, applyPlatformConditions } from '../dynamic-form.builder';
import { OIBusArrayFormControlComponent } from '../oibus-array-form-control/oibus-array-form-control.component';
import { OIBusBooleanFormControlComponent } from '../oibus-boolean-form-control/oibus-boolean-form-control.component';
import { OibusCertificateFormControlComponent } from '../oibus-certificate-form-control/oibus-certificate-form-control.component';
import { OIBusCodeFormControlComponent } from '../oibus-code-form-control/oibus-code-form-control.component';
import { OIBusFieldProcessFormControlComponent } from '../oibus-field-process-form-control/oibus-field-process-form-control.component';
import { OIBusInstantFormControlComponent } from '../oibus-instant-form-control/oibus-instant-form-control.component';
import { OIBusNumberFormControlComponent } from '../oibus-number-form-control/oibus-number-form-control.component';
import { OIBusScanModeFormControlComponent } from '../oibus-scan-mode-form-control/oibus-scan-mode-form-control.component';
import { OIBusSecretFormControlComponent } from '../oibus-secret-form-control/oibus-secret-form-control.component';
import { OIBusStringFormControlComponent } from '../oibus-string-form-control/oibus-string-form-control.component';
import { OIBusStringSelectFormControlComponent } from '../oibus-string-select-form-control/oibus-string-select-form-control.component';
import { OIBusTimezoneFormControlComponent } from '../oibus-timezone-form-control/oibus-timezone-form-control.component';
import { trackControl } from '../tracked-control';

/**
 * The simple attributes are laid out in rows of columns, the objects and arrays in rows of their own. A proxy shows as the
 * object of its settings, which its group enables as they apply (see `applyProxyApplicability`).
 */
interface FieldsRow {
  wrapInRow: true;
  columns: Array<{ size: number; attribute: OIBusControlAttribute }>;
}
type FormRow = FieldsRow | { wrapInRow: false; attribute: OIBusObjectAttribute | OIBusArrayAttribute };

/**
 * Provides the group of the object, bound by the `formGroupName` around the component, as the parent of the `formGroupName`
 * of a nested object.
 * A view provider of the component can't: Angular hides it from a `@Host()` lookup coming from a view of the template the
 * host itself is in, which is the case of this recursive component from the second level of nesting.
 */
@Directive({
  selector: '[oibObjectFormGroup]',
  providers: [{ provide: ControlContainer, useExisting: FormGroupName }]
})
class ObjectFormGroupDirective {}

@Component({
  selector: 'oib-oibus-object-form-control',
  templateUrl: './oibus-object-form-control.component.html',
  styleUrl: './oibus-object-form-control.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    ReactiveFormsModule,
    ObjectFormGroupDirective,
    TranslateDirective,
    BoxComponent,
    BoxTitleDirective,
    OIBusNumberFormControlComponent,
    OIBusFieldProcessFormControlComponent,
    OIBusStringFormControlComponent,
    OIBusInstantFormControlComponent,
    OIBusBooleanFormControlComponent,
    OIBusArrayFormControlComponent,
    OIBusScanModeFormControlComponent,
    OIBusSecretFormControlComponent,
    OIBusStringSelectFormControlComponent,
    OIBusTimezoneFormControlComponent,
    OibusCertificateFormControlComponent,
    OIBusCodeFormControlComponent
  ]
})
export class OIBusObjectFormControlComponent {
  private readonly platform = toSignal(
    inject(EngineService)
      .getInfo()
      .pipe(map(info => info.platform))
  );

  readonly scanModes = input.required<Array<ScanModeDTO>>();
  readonly certificates = input.required<Array<CertificateDTO>>();
  readonly group = input.required<FormGroup>();
  readonly objectAttribute = input.required<OIBusObjectAttribute>();
  /**
   * How the objects show: in boxes (as they are wrapped by their manifest), or as sections of a page that titles the root object
   * itself (e.g. a step of a modal), the nested objects being groups with a light title.
   */
  readonly layout = input<'boxes' | 'sections'>('boxes');
  /** Set on the objects nested in another one */
  readonly nested = input(false);

  private readonly trackedGroup = trackControl(() => this.group());
  /**
   * The keys of the enabled controls of the group, which are the only ones displayed.
   * They are enabled and disabled by the enabling conditions (driven by other controls) or by a parent (e.g. when patching the
   * form): the group is tracked so that this OnPush component renders these changes.
   */
  readonly enabledKeys = computed(() => {
    const group = this.trackedGroup()!;
    return new Set(Object.keys(group.controls).filter(key => group.controls[key].enabled));
  });

  readonly formRows = computed(() => {
    // The fields are laid out by their row number; an object or an array takes the next row of its own
    const rows: Array<FormRow> = [];
    // The fields of a row an object or an array already took, shown right after it rather than left out
    const displacedRows = new Map<number, FieldsRow>();
    this.objectAttribute().attributes.forEach(attribute => {
      switch (attribute.type) {
        case 'object':
        case 'array':
          rows.push({ wrapInRow: false, attribute });
          break;
        case 'proxy':
          rows.push({ wrapInRow: false, attribute: toProxyObjectAttribute(attribute) });
          break;
        case 'string':
        case 'code':
        case 'string-select':
        case 'number':
        case 'boolean':
        case 'instant':
        case 'secret':
        case 'scan-mode':
        case 'certificate':
        case 'timezone':
        case 'field-process': {
          const rowNumber = attribute.displayProperties.row;
          let row = (rows[rowNumber] ??= { wrapInRow: true, columns: [] });
          if (!row.wrapInRow) {
            row = displacedRows.get(rowNumber) ?? { wrapInRow: true, columns: [] };
            displacedRows.set(rowNumber, row);
          }
          row.columns.push({ size: attribute.displayProperties.columns, attribute });
          break;
        }
      }
    });
    // flatMap leaves out the row numbers no field uses
    return rows.flatMap((row, rowNumber) => (displacedRows.has(rowNumber) ? [row, displacedRows.get(rowNumber)!] : [row]));
  });

  constructor() {
    effect(onCleanup => {
      // Platform is read lazily (untracked) so this effect does not re-subscribe when the platform loads;
      // it lets a platform restriction keep an off-platform target disabled even if its enabling condition is met.
      const subscription = addEnablingConditions(this.group(), this.objectAttribute().enablingConditions, targetPathFromRoot =>
        untracked(() => {
          const attribute = this.objectAttribute().attributes.find(candidate => candidate.key === targetPathFromRoot);
          const platform = this.platform();
          return !attribute || !platform || isEnabledOnPlatform(attribute, platform);
        })
      );
      onCleanup(() => subscription.unsubscribe());
    });
    effect(() => {
      const platform = this.platform();
      if (platform) {
        applyPlatformConditions(this.group(), this.objectAttribute(), platform);
      }
    });
  }

  asFormGroup(abstractControl: AbstractControl): FormGroup {
    return abstractControl as FormGroup;
  }

  asFormControl(abstractControl: AbstractControl): FormControl {
    return abstractControl as FormControl;
  }
}
