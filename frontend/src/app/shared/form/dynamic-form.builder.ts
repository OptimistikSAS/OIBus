import { AbstractControl, FormControl, FormGroup, NonNullableFormBuilder, ValidatorFn, Validators } from '@angular/forms';

import { Subscription } from 'rxjs';

import { Instant } from '@oibus/shared/common/types';
import { FieldOperation } from '@oibus/shared/connector/field-process.model';
import {
  isEnabledOnPlatform,
  OIBusAttribute,
  OIBusAttributeValidator,
  OIBusControlAttribute,
  OIBusDisplayableAttribute,
  OIBusEnablingCondition,
  OIBusObjectAttribute
} from '@oibus/shared/connector/form.model';
import { getApplicableProxyKeys, ProxySettings, toProxyObjectAttribute } from '@oibus/shared/connector/proxy.model';

import { mqttTopicOverlapValidator, singleTrueValidator, uniqueFieldNamesValidator } from './validators';

export function addAttributeToForm(fb: NonNullableFormBuilder, formGroup: FormGroup, attribute: OIBusAttribute): boolean {
  switch (attribute.type) {
    case 'object':
      {
        const subGroup = fb.group<Record<string, AbstractControl>>({});
        attribute.attributes.forEach(attribute => {
          addAttributeToForm(fb, subGroup, attribute);
        });
        formGroup.addControl(attribute.key, subGroup);
      }
      return true;
    case 'proxy':
      formGroup.addControl(attribute.key, createProxyGroup(fb));
      return true;
    case 'array':
      formGroup.addControl(attribute.key, fb.control([], getArrayValidators(attribute.rootAttribute.attributes)));
      return true;
    case 'string':
    case 'code':
    case 'string-select':
    case 'secret':
    case 'number':
    case 'boolean':
    case 'instant':
    case 'scan-mode':
    case 'certificate':
    case 'timezone':
    case 'field-process':
      formGroup.addControl(attribute.key, createControl(fb, attribute));
      return true;
  }
}

/**
 * The group of the settings of a proxy (see `ProxySettings`), as the object of its attributes (see `toProxyObjectAttribute`):
 * only the settings that apply are enabled (see `applyProxyApplicability`)
 */
export function createProxyGroup(fb: NonNullableFormBuilder): FormGroup<Record<string, AbstractControl>> {
  const group = fb.group<Record<string, AbstractControl>>({});
  PROXY_OBJECT_ATTRIBUTE.attributes.forEach(attribute => {
    addAttributeToForm(fb, group, attribute);
  });
  applyProxyApplicability(group);
  return group;
}

/** The attributes of the settings of a proxy, whatever its key: the controls of its group do not depend on it */
const PROXY_OBJECT_ATTRIBUTE = toProxyObjectAttribute({
  type: 'proxy',
  key: 'proxy',
  translationKey: 'configuration.oibus.manifest.proxy.title',
  validators: [],
  displayProperties: { visible: true, wrapInBox: true }
});

export function createControl(fb: NonNullableFormBuilder, attribute: OIBusControlAttribute): FormControl {
  switch (attribute.type) {
    case 'boolean':
      return fb.control<boolean>(attribute.defaultValue, buildValidators(attribute.validators));
    case 'instant':
      return fb.control<Instant | null>(null, buildValidators(attribute.validators));
    case 'number':
      return fb.control<number | null>(attribute.defaultValue, buildValidators(attribute.validators));
    case 'string':
    case 'code':
    case 'string-select':
    case 'timezone':
      return fb.control<string | null>(attribute.defaultValue, buildValidators(attribute.validators));
    case 'secret':
    case 'scan-mode':
    case 'certificate':
      return fb.control<string | null>(null, buildValidators(attribute.validators));
    case 'field-process':
      return fb.control<Array<FieldOperation>>([], buildValidators(attribute.validators));
  }
}

/**
 * Wires enabling conditions on a form group.
 * `canEnableTarget` is an optional lazy guard (read at evaluation time, not setup time): when it returns false for a
 * target, the target is kept disabled even if its condition is met. Used to let platform restrictions win over
 * enabling conditions without re-subscribing when the platform loads.
 * Returns the subscription to the value changes of the referenced controls, to unsubscribe when the form outlives the caller.
 */
export function addEnablingConditions(
  form: FormGroup,
  enablingConditions: Array<OIBusEnablingCondition>,
  canEnableTarget?: (targetPathFromRoot: string) => boolean
): Subscription {
  const subscription = new Subscription();
  enablingConditions.forEach(condition => {
    const referenceControl = form.get(condition.referralPathFromRoot);
    const targetControl = form.get(condition.targetPathFromRoot);

    if (!targetControl || !referenceControl) {
      throw new Error('wrong configuration in manifest');
    }

    const applyCondition = (value: unknown) => {
      if (checkCondition(value, condition) && (!canEnableTarget || canEnableTarget(condition.targetPathFromRoot))) {
        targetControl.enable();
      } else {
        targetControl.disable();
      }
    };

    applyCondition(referenceControl.value);
    subscription.add(referenceControl.valueChanges.subscribe(applyCondition));
  });
  return subscription;
}

/**
 * Enables the settings of a proxy that apply (see `getApplicableProxyKeys`) and disables the others, which are left out of
 * its value, each time the proxy changes: the URL and the credentials once it is used, how its certificate is validated with
 * an `https://` URL, the trusted certificate with the `trusted` validation. Nothing changes while the whole proxy is disabled
 * (by an enabling condition, a platform...): enabling one of its settings would enable it.
 */
export function applyProxyApplicability(group: FormGroup): void {
  const apply = () => {
    if (group.disabled) {
      return;
    }
    const applicable = getApplicableProxyKeys(group.getRawValue() as ProxySettings);
    Object.entries(group.controls).forEach(([key, control]) => {
      if (applicable.has(key as keyof ProxySettings)) {
        if (control.disabled) {
          control.enable({ emitEvent: false });
        }
      } else if (control.enabled) {
        control.disable({ emitEvent: false });
      }
    });
  };
  apply();
  // the subscription lives as long as the group itself
  group.valueChanges.subscribe(apply);
}

/**
 * Disables the controls of attributes that are not enabled on the given platform.
 * Disabling hides the control (via the `@if (...enabled)` template gate) and strips its value from the payload.
 */
export function applyPlatformConditions(group: FormGroup, objectAttribute: OIBusObjectAttribute, platform: string): void {
  objectAttribute.attributes.forEach(attribute => {
    if (!isEnabledOnPlatform(attribute, platform)) {
      group.get(attribute.key)?.disable();
    }
  });
}

/** Whether `value`, the value of the condition's referral attribute, enables the condition's target attribute. */
export const checkCondition = (value: unknown, condition: OIBusEnablingCondition): boolean => {
  const operator = condition.operator || 'EQUALS';
  if (operator === 'CONTAINS') {
    // For CONTAINS, check if the reference value (string) contains any of the condition values
    if (typeof value === 'string') {
      return condition.values.some(conditionValue => value.includes(String(conditionValue)));
    }
    return false;
  } else if (operator === 'NOT_EQUAL') {
    return !condition.values.some(conditionValue => conditionValue === value);
  } else {
    // Default EQUALS behavior
    return condition.values.some(conditionValue => conditionValue === value);
  }
};

function buildValidators(validators: Array<OIBusAttributeValidator>): Array<ValidatorFn> {
  return validators.map(validator => {
    switch (validator.type) {
      case 'REQUIRED':
        return Validators.required;
      case 'POSITIVE_INTEGER':
        return Validators.min(0);
      case 'VALID_CRON':
        return Validators.required;
      case 'MAXIMUM':
        return Validators.max(parseInt(validator.arguments[0]));
      case 'MINIMUM':
        return Validators.min(parseInt(validator.arguments[0]));
      case 'PATTERN':
        return Validators.pattern(validator.arguments[0]);
      case 'UNIQUE':
      case 'SINGLE_TRUE':
      case 'MQTT_TOPIC_OVERLAP':
        // Note: These are handled at the array level, not individual field level
        return Validators.nullValidator;
      case 'PLATFORM':
        // Handled via isEnabledOnPlatform (enable/disable), not as a value validator
        return Validators.nullValidator;
    }
  });
}

/**
 * Create array-specific validators based on the content configuration
 */
export const getArrayValidators = (content: Array<OIBusAttribute>): Array<ValidatorFn> => {
  const validators: Array<ValidatorFn> = [];

  const uniqueFields: Array<string> = [];
  const singleTrueFields: Array<string> = [];

  content.forEach(field => {
    if (field.validators) {
      field.validators.forEach(validator => {
        if (validator.type === 'UNIQUE') {
          uniqueFields.push(field.key);
        }
        if (validator.type === 'SINGLE_TRUE') {
          singleTrueFields.push(field.key);
        }
      });
    }
  });

  uniqueFields.forEach(fieldKey => {
    validators.push(uniqueFieldNamesValidator(fieldKey));
  });

  singleTrueFields.forEach(fieldKey => {
    validators.push(singleTrueValidator(fieldKey));
  });

  return validators;
};

export const createMqttValidator = (formGroup: FormGroup, existingMqttTopics: Array<string>): void => {
  const topicControl = formGroup.get('topic');

  if (topicControl && existingMqttTopics.length > 0) {
    topicControl.addValidators(mqttTopicOverlapValidator(existingMqttTopics));
  }
};

export function isDisplayableAttribute(attribute: OIBusAttribute): attribute is OIBusDisplayableAttribute {
  switch (attribute.type) {
    case 'object':
    case 'proxy':
    case 'array':
    case 'code':
      return false;
    case 'string':
    case 'string-select':
    case 'timezone':
    case 'secret':
    case 'number':
    case 'boolean':
    case 'instant':
    case 'scan-mode':
    case 'certificate':
    case 'field-process':
      return true;
  }
}

export function asFormGroup(abstractControl: AbstractControl): FormGroup {
  return abstractControl as FormGroup;
}

/**
 * Post-processes a raw form value by replacing empty objects with undefined.
 *
 * When a FormGroup is enabled but ALL of its children are individually disabled
 * via enabling conditions, Angular reports the group's value as {} (an empty
 * object) rather than omitting the key entirely. The backend expects undefined /
 * absent key for such "not applicable" sections, not an empty object.
 *
 * This function walks the value tree recursively:
 *   - plain objects with no keys  → undefined
 *   - arrays                      → each element is processed recursively
 *   - everything else             → returned as-is
 */
export function extractFormValue<T>(value: T): T | undefined {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(item => extractFormValue(item)) as T;
  if (typeof value === 'object') {
    if (Object.keys(value as object).length === 0) return undefined;
    return Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, extractFormValue(v)])) as T;
  }
  return value;
}
