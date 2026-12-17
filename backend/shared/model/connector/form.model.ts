/**
 * List of available attribute types for OIBus form elements.
 * These types define how form fields are rendered and validated.
 */
export const OIBUS_ATTRIBUTE_TYPES = [
  'string', // Text input field
  'number', // Numeric input field
  'instant', // Date/time picker
  'string-select', // Dropdown select with predefined string options
  'secret', // Password/secret input field (masked)
  'code', // Code editor field
  'boolean', // Checkbox or toggle switch
  'scan-mode', // Special field for scan mode selection
  'transformer-array', // Array of transformer configurations
  'certificate', // Certificate upload/selection field
  'timezone', // Timezone selection field
  'field-process', // Operations processing the values of a field (upper case, substring, date time conversion...)
  'proxy', // The proxy the requests go through (URL, credentials, validation of the certificate of an https:// proxy)
  'array', // Array of objects
  'object' // Group of related attributes
] as const;

/**
 * Type representing the possible attribute types for OIBus form elements.
 *
 * @example 'string'
 */
export type OIBusAttributeType = (typeof OIBUS_ATTRIBUTE_TYPES)[number];

/**
 * List of platforms on which an attribute can be enabled.
 * Values match the normalized platform exposed on OIBusInfo.platform.
 */
export const OIBUS_PLATFORMS = ['windows', 'linux', 'macos'] as const;

/**
 * Type representing the possible platforms for OS-specific attributes.
 *
 * @example 'windows'
 */
export type OIBusPlatform = (typeof OIBUS_PLATFORMS)[number];

/**
 * List of available validator types for OIBus form attributes.
 * These validators are used to enforce data constraints.
 */
export const OIBUS_ATTRIBUTE_VALIDATOR_TYPES = [
  'REQUIRED', // Field must have a value
  'MINIMUM', // Minimum value (for numbers)
  'MAXIMUM', // Maximum value (for numbers)
  'POSITIVE_INTEGER', // Value must be a positive integer
  'VALID_CRON', // Value must be a valid cron expression
  'PATTERN', // Value must match a specific regex pattern
  'UNIQUE', // Value must be unique within a collection
  'SINGLE_TRUE', // Only one field in a group can be true
  'MQTT_TOPIC_OVERLAP', // MQTT topics must not overlap
  'PLATFORM' // Field is only enabled/validated on the listed platforms (arguments), see OIBUS_PLATFORMS
] as const;

/**
 * Type representing the possible validator types for OIBus form attributes.
 *
 * @example 'REQUIRED'
 */
export type OIBusAttributeValidatorType = (typeof OIBUS_ATTRIBUTE_VALIDATOR_TYPES)[number];

/**
 * Validator configuration for OIBus form attributes.
 * Defines validation rules and their parameters.
 */
export interface OIBusAttributeValidator {
  /**
   * The type of validator to apply.
   *
   * @example 'REQUIRED'
   */
  type: OIBusAttributeValidatorType;

  /**
   * Arguments for the validator.
   * For example, for MINIMUM validator: ["10"] would set minimum value to 10.
   *
   * @example []
   */
  arguments: Array<string>;
}

/**
 * Display properties for individual form attributes.
 * Controls layout and visibility in form view.
 */
interface OIBusAttributeDisplayProperties {
  /**
   * The row position in the form layout (1-based index).
   *
   * @example 1
   */
  row: number;

  /**
   * The number of columns this attribute should span.
   *
   * @example 6
   */
  columns: number;

  /**
   * Whether this attribute should be displayed in view mode.
   *
   * @example true
   */
  displayInViewMode: boolean;
}

/**
 * Display properties for object-type form attributes.
 * Controls visibility and styling of object containers.
 */
interface OIBusObjectDisplayProperties {
  /**
   * Whether this object should be visible in the form.
   *
   * @example true
   */
  visible: boolean;

  /**
   * Whether this object should be wrapped in a visual box/container.
   *
   * @example true
   */
  wrapInBox: boolean;
}

/**
 * Condition that determines when an attribute should be enabled/disabled.
 * Used for dynamic form behavior based on other field values.
 */
export interface OIBusEnablingCondition {
  /**
   * Path to the attribute that should be enabled/disabled.
   *
   * @example "protocol"
   */
  targetPathFromRoot: string;

  /**
   * Path to the attribute whose value determines the enabling condition.
   *
   * @example "connection.type"
   */
  referralPathFromRoot: string;

  /**
   * Values of the referral attribute that will enable the target attribute. `null` matches an attribute
   * left empty, e.g. to enable a fallback setting only while an optional one is not set.
   *
   * @example ["MQTT"]
   */
  values: Array<string | number | boolean | null>;

  /**
   * Operator to use for the condition.
   * EQUALS: The referral attribute value must be equal to one of the values.
   * CONTAINS: The referral attribute value must contain one of the values (string only).
   *
   * @example "EQUALS"
   */
  operator?: 'EQUALS' | 'CONTAINS' | 'NOT_EQUAL';
}

/**
 * Base interface for all OIBus form attributes.
 * Contains common properties for all attribute types.
 */
interface BaseOIBusAttribute {
  /**
   * The type of this attribute.
   *
   * @example "string"
   */
  type: OIBusAttributeType;

  /**
   * The unique key/identifier for this attribute.
   *
   * @example "serverUrl"
   */
  key: string;

  /**
   * Translation key for internationalization.
   *
   * @example "connection.serverUrl"
   */
  translationKey: string;

  /**
   * Validators to apply to this attribute.
   */
  validators: Array<OIBusAttributeValidator>;
}

/**
 * Base interface for displayable OIBus form attributes.
 * Extends BaseOIBusAttribute with display properties.
 */
export interface BaseOIBusDisplayableAttribute extends BaseOIBusAttribute {
  /**
   * Display properties for this attribute.
   */
  displayProperties: OIBusAttributeDisplayProperties;
}

/**
 * Object-type attribute that groups related attributes.
 * Used to create nested form structures.
 */
export interface OIBusObjectAttribute extends BaseOIBusAttribute {
  /**
   * The type of this attribute (always "object").
   */
  type: 'object';

  /**
   * Child attributes contained within this object.
   */
  attributes: Array<OIBusAttribute>;

  /**
   * Conditions that determine when this object should be enabled.
   */
  enablingConditions: Array<OIBusEnablingCondition>;

  /**
   * Display properties for this object.
   */
  displayProperties: OIBusObjectDisplayProperties;
}

/**
 * Numeric input attribute.
 */
export interface OIBusNumberAttribute extends BaseOIBusDisplayableAttribute {
  /**
   * The type of this attribute (always "number").
   */
  type: 'number';

  /**
   * Default value for this attribute.
   *
   * @example 1883
   */
  defaultValue: number | null;

  /**
   * Unit of measurement for this number (e.g., "ms", "kb").
   * Displayed next to the input field.
   *
   * @example "ms"
   */
  unit: string | null;
}

/**
 * Secret/password input attribute.
 * Value is masked in the UI.
 */
export interface OIBusSecretAttribute extends BaseOIBusDisplayableAttribute {
  /**
   * The type of this attribute (always "secret").
   */
  type: 'secret';
}

/**
 * Text input attribute.
 */
export interface OIBusStringAttribute extends BaseOIBusDisplayableAttribute {
  /**
   * The type of this attribute (always "string").
   */
  type: 'string';

  /**
   * Default value for this attribute.
   *
   * @example "oibus-client"
   */
  defaultValue: string | null;
}

/**
 * Code editor attribute for SQL or JSON content.
 */
export interface OIBusCodeAttribute extends BaseOIBusDisplayableAttribute {
  /**
   * The type of this attribute (always "code").
   */
  type: 'code';

  /**
   * Type of content for syntax highlighting.
   *
   * @example "sql"
   */
  contentType: 'sql' | 'json';

  /**
   * Default value for this attribute.
   *
   * @example "SELECT * FROM table"
   */
  defaultValue: string | null;
}

/**
 * Dropdown select attribute with predefined string options.
 */
export interface OIBusStringSelectAttribute extends BaseOIBusDisplayableAttribute {
  /**
   * The type of this attribute (always "string-select").
   */
  type: 'string-select';

  /**
   * Available options for selection.
   *
   * @example ["MQTT", "AMQP", "HTTP"]
   */
  selectableValues: Array<string>;

  /**
   * Default selected value.
   *
   * @example "MQTT"
   */
  defaultValue: string | null;

  /**
   * The selectable values the form warns about when one is selected (a security risk, a deprecated option): the warning
   * is the translation `<translationKey>.<value>-warning`. Absent when no value is warned about.
   *
   * @example ["none"]
   */
  warnedValues?: Array<string>;
}

/**
 * Boolean (checkbox/toggle) attribute.
 */
export interface OIBusBooleanAttribute extends BaseOIBusDisplayableAttribute {
  /**
   * The type of this attribute (always "boolean").
   */
  type: 'boolean';

  /**
   * Default value for this attribute.
   *
   * @example false
   */
  defaultValue: boolean;
}

/**
 * Date/time picker attribute.
 */
export interface OIBusInstantAttribute extends BaseOIBusDisplayableAttribute {
  /**
   * The type of this attribute (always "instant").
   */
  type: 'instant';
}

/**
 * Scan mode selection attribute.
 * Used for configuring how often data should be collected.
 */
export interface OIBusScanModeAttribute extends BaseOIBusDisplayableAttribute {
  /**
   * The type of this attribute (always "scan-mode").
   */
  type: 'scan-mode';

  /**
   * What types of scan modes are acceptable.
   * POLL: Regular interval polling
   * SUBSCRIPTION: Real-time subscription
   * SUBSCRIPTION_AND_POLL: Both real-time and polling
   *
   * @example "POLL"
   */
  acceptableType: 'POLL' | 'SUBSCRIPTION_AND_POLL' | 'SUBSCRIPTION';
}

/**
 * Certificate upload/selection attribute.
 */
export interface OIBusCertificateAttribute extends BaseOIBusDisplayableAttribute {
  /**
   * The type of this attribute (always "certificate").
   */
  type: 'certificate';

  /**
   * What the certificate selected is used for: only the certificates of the store with this purpose are offered.
   * - `trust`: a certificate OIBus trusts (a certification authority, the certificate of a server, or the host key of an
   *   SSH server), without private key
   * - `client-authentication`: a certificate OIBus presents as a client, with its private key
   * - `server-authentication`: a certificate OIBus presents as a server, with its private key
   * @example "trust"
   */
  purpose: 'trust' | 'server-authentication' | 'client-authentication';

  /**
   * The format of the entries of the store selected: X.509 certificates when omitted, or the host keys of SSH servers
   * (`ssh`, to trust).
   * @example "ssh"
   */
  format?: 'x509' | 'ssh';

  /**
   * The types of key of the certificates OIBus presents that the attribute accepts (`rsa`, `ec`): all of them when omitted.
   * OPC UA and the Azure authentication only accept RSA.
   * @example ["rsa"]
   */
  keyTypes?: Array<'rsa' | 'ec'>;

  /**
   * Whether the form warns while the attribute is enabled and selects no certificate, when it is not required but should
   * be selected (OPC UA presents a certificate generated at each start of OIBus instead, which the server no longer trusts
   * after a restart): the warning is the translation `<translationKey>-missing-warning`. Absent when the form does not warn.
   *
   * @example true
   */
  warnedWhenEmpty?: boolean;
}

/**
 * Array attribute for managing collections of objects.
 * Used for repeatable sections in forms.
 */
export interface OIBusArrayAttribute extends BaseOIBusAttribute {
  /**
   * The type of this attribute (always "array").
   */
  type: 'array';

  /**
   * Whether to paginate the array elements.
   *
   * @example true
   */
  paginate: boolean;

  /**
   * Number of elements to display per page when paginated.
   *
   * @example 5
   */
  numberOfElementPerPage: number;

  /**
   * The object attribute that defines the structure of each array element.
   */
  rootAttribute: OIBusObjectAttribute;
}

/**
 * Timezone selection attribute.
 */
export interface OIBusTimezoneAttribute extends BaseOIBusDisplayableAttribute {
  /**
   * The type of this attribute (always "timezone").
   */
  type: 'timezone';

  /**
   * Default timezone value.
   *
   * @example "UTC"
   */
  defaultValue: string | null;
}

/**
 * The operations processing the values of a field of the records (upper case, substring, date time conversion...), applied
 * in order: an `Array<FieldOperation>`, empty for none. Set up in a modal, where they are tested on values of the field.
 */
export interface OIBusFieldProcessAttribute extends BaseOIBusDisplayableAttribute {
  /**
   * The type of this attribute (always "field-process").
   */
  type: 'field-process';

  /**
   * The key of the sibling attribute holding the name of the processed field, whose values the operations are tested on.
   *
   * @example "valueField"
   */
  fieldKey: string;
}

/**
 * The proxy the requests of a connector go through: a `ProxySettings` (see `proxy.model.ts`), with whether it is used, its
 * URL, its credentials, and how the certificate of an `https://` proxy is validated. Shown as a group of its own.
 */
export interface OIBusProxyAttribute extends BaseOIBusAttribute {
  /**
   * The type of this attribute (always "proxy").
   */
  type: 'proxy';

  /**
   * Display properties of the group.
   */
  displayProperties: OIBusObjectDisplayProperties;
}

/**
 * Union type representing all possible OIBus form attributes.
 * Includes both displayable attributes and array/object containers.
 */
export type OIBusAttribute =
  | OIBusObjectAttribute
  | OIBusStringAttribute
  | OIBusCodeAttribute
  | OIBusStringSelectAttribute
  | OIBusSecretAttribute
  | OIBusNumberAttribute
  | OIBusBooleanAttribute
  | OIBusInstantAttribute
  | OIBusScanModeAttribute
  | OIBusCertificateAttribute
  | OIBusTimezoneAttribute
  | OIBusFieldProcessAttribute
  | OIBusProxyAttribute
  | OIBusArrayAttribute;

/**
 * Union type representing OIBus form attributes that can be used as controls.
 * Excludes object and array types which are containers rather than controls.
 */
export type OIBusControlAttribute =
  | OIBusStringAttribute
  | OIBusCodeAttribute
  | OIBusStringSelectAttribute
  | OIBusSecretAttribute
  | OIBusNumberAttribute
  | OIBusBooleanAttribute
  | OIBusInstantAttribute
  | OIBusScanModeAttribute
  | OIBusTimezoneAttribute
  | OIBusFieldProcessAttribute
  | OIBusCertificateAttribute;

/**
 * Union type representing OIBus form attributes that can be displayed directly.
 * Excludes array type which is a container for displayable attributes.
 */
export type OIBusDisplayableAttribute =
  | OIBusStringAttribute
  | OIBusCodeAttribute
  | OIBusStringSelectAttribute
  | OIBusSecretAttribute
  | OIBusNumberAttribute
  | OIBusBooleanAttribute
  | OIBusInstantAttribute
  | OIBusScanModeAttribute
  | OIBusCertificateAttribute
  | OIBusTimezoneAttribute
  | OIBusFieldProcessAttribute;

/**
 * Whether an attribute is enabled on the given platform.
 * An attribute with no `PLATFORM` validator is enabled on all platforms.
 * Shared by the backend validator and the frontend dynamic form so both agree on the rule.
 */
export function isEnabledOnPlatform(attribute: OIBusAttribute, platform: string): boolean {
  const platformValidator = attribute.validators?.find(validator => validator.type === 'PLATFORM');
  return !platformValidator || platformValidator.arguments.includes(platform);
}

/**
 * Manifest for a connector, describing its properties and configuration.
 */
export interface ConnectorManifest {
  /**
   * The unique identifier of the connector.
   * @example "console"
   */
  id: string;

  /**
   * The category of the connector.
   * @example "debug"
   */
  category: string;

  /**
   * The name of the connector.
   * @example "Debug Connector"
   */
  name: string;

  /**
   * A description of the connector.
   * @example "Connector for debugging"
   */
  description: string;

  /**
   * The settings schema for the connector.
   */
  settings: OIBusObjectAttribute;
}
