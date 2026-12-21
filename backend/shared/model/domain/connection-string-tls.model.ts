import type { SouthMongoDBSettings, SouthODBCSettings, SouthOLEDBSettings, SouthSettings } from '../connector/south-settings.model';

/** An option of a connection string: its key and its value as written, without the quotes or braces around the value */
export interface ConnectionStringOption {
  key: string;
  value: string;
}

const TRUE_VALUES = ['true', 'yes', '1', 'on'];
const FALSE_VALUES = ['false', 'no', '0', 'off'];

/** A key compared whatever its case, spaces, hyphens and underscores (`Trust Server Certificate`, `SSL-MODE`) */
const normalizeKey = (key: string): string => key.replace(/[\s_-]/g, '').toLowerCase();

/**
 * The options of an ODBC or OLE DB connection string, `key=value` pairs separated by `;`, in their order. A value may be
 * enclosed in braces (ODBC: `{a;b}`, `}}` stands for `}`) or in quotes (OLE DB: `"a;b"` or `'a;b'`, a doubled quote stands
 * for the quote). A brace or a quote never closed does not enclose the value, which stops at the next `;`. An entry
 * without `=` is skipped.
 */
export const parseConnectionStringOptions = (connectionString: string | null | undefined): Array<ConnectionStringOption> => {
  const options: Array<ConnectionStringOption> = [];
  const text = connectionString ?? '';
  let index = 0;
  while (index < text.length) {
    const equal = text.indexOf('=', index);
    const semicolon = text.indexOf(';', index);
    if (equal === -1) {
      break;
    }
    if (semicolon !== -1 && semicolon < equal) {
      // an entry without value
      index = semicolon + 1;
      continue;
    }
    const key = text.slice(index, equal).trim();
    index = equal + 1;
    while (index < text.length && /\s/.test(text[index])) {
      index++;
    }
    let value = '';
    const opening = text[index];
    const closing = opening === '{' ? '}' : opening === '"' || opening === "'" ? opening : null;
    let closed = false;
    if (closing) {
      let position = index + 1;
      while (position < text.length) {
        if (text[position] === closing) {
          if (text[position + 1] === closing) {
            value += closing;
            position += 2;
            continue;
          }
          closed = true;
          position++;
          break;
        }
        value += text[position++];
      }
      if (closed) {
        // what follows the closing brace or quote, up to the next `;`, is not part of the value
        const next = text.indexOf(';', position);
        index = next === -1 ? text.length : next + 1;
      }
    }
    if (!closed) {
      // not enclosed, or never closed (ODBC does not enclose values in quotes): the value stops at the next `;`
      const next = text.indexOf(';', index);
      value = text.slice(index, next === -1 ? text.length : next).trim();
      index = next === -1 ? text.length : next + 1;
    }
    if (key) {
      options.push({ key, value });
    }
  }
  return options;
};

/**
 * Whether an option of an ODBC or OLE DB connection string turns off the validation of the certificate of the server or
 * the encryption, whatever the case, spaces, hyphens and underscores of its key and the case of its value:
 * - `TrustServerCertificate` / `Trust Server Certificate` (SQL Server) set to yes, true or 1
 * - `Encrypt` (SQL Server) or `Use Encryption for Data` (SQL Server OLE DB) set to no, false, optional or 0
 * - `SSLMode` / `sslmode` / `SSL Mode` / `SSL-MODE` (PostgreSQL, MySQL) set to disable(d), allow, prefer(red) or
 *   require(d): `require` encrypts without validating the certificate of the server (unless a root certificate is
 *   installed for PostgreSQL, which then checks its authority but not its name), `verify-ca` / `verify-full` validate it
 * - `AllowSelfSignedServerCert`, `AllowHostNameCNMismatch`, `CAIssuedCertNamesMismatch` (Simba drivers: Databricks,
 *   Spark, Hive, Impala...) and `insecure_mode` (Snowflake) set to 1 or true
 */
const weakensTls = ({ key, value }: ConnectionStringOption): boolean => {
  const normalizedValue = value.trim().toLowerCase();
  switch (normalizeKey(key)) {
    case 'trustservercertificate':
    case 'allowselfsignedservercert':
    case 'allowhostnamecnmismatch':
    case 'caissuedcertnamesmismatch':
    case 'insecuremode':
      return TRUE_VALUES.includes(normalizedValue);
    case 'encrypt':
    case 'useencryptionfordata':
      return [...FALSE_VALUES, 'optional'].includes(normalizedValue);
    case 'sslmode':
      return ['disable', 'disabled', 'allow', 'prefer', 'preferred', 'require', 'required'].includes(normalizedValue);
    default:
      return false;
  }
};

/**
 * `SSL_SERVER_DN_MATCH=no` in an Oracle connect descriptor (`(SECURITY=(SSL_SERVER_DN_MATCH=NO))`) or Easy Connect string
 * (`?ssl_server_dn_match=false`), anywhere in the connection string but only as a parameter of its own
 */
const ORACLE_DN_MATCH_OFF = /(?:^|[\s;(?&])ssl_server_dn_match\s*=\s*['"]?(no|false|off)\b/i;

/**
 * The options of an ODBC or OLE DB connection string turning off the validation of the certificate of the server, or the
 * encryption, as written in it (`TrustServerCertificate=yes`): see `weakensTls`, plus `SSL_SERVER_DN_MATCH=no` (Oracle)
 * anywhere in the string. A connection string without any of these options is not checked further: the driver, or a
 * data source (`DSN=`) it names, may still connect without TLS, which this check does not tell.
 */
export const getODBCWeakeningOptions = (connectionString: string | null | undefined): Array<string> => {
  const found = parseConnectionStringOptions(connectionString)
    .filter(option => weakensTls(option))
    .map(option => `${option.key}=${option.value}`);
  const oracleMatch = ORACLE_DN_MATCH_OFF.exec(connectionString ?? '');
  if (oracleMatch) {
    found.push(`SSL_SERVER_DN_MATCH=${oracleMatch[1]}`);
  }
  return found;
};

/**
 * The options of a MongoDB connection string (`mongodb://` or `mongodb+srv://`) turning off the validation of the
 * certificate of the server, or TLS, as written in it (`tlsAllowInvalidCertificates=true`): `tlsAllowInvalidCertificates`,
 * `tlsAllowInvalidHostnames` or `tlsInsecure` set to true, `tls` or `ssl` (its legacy alias) set to false. The keys are
 * compared whatever their case, like the driver does. A connection string without any of these options is not checked
 * further: a `mongodb://` connection string without `tls=true` connects without TLS, which this check does not tell.
 */
export const getMongoDBWeakeningOptions = (connectionString: string | null | undefined): Array<string> => {
  const found: Array<string> = [];
  for (const { key, value } of parseMongoDBOptions(connectionString)) {
    const normalizedValue = value.trim().toLowerCase();
    switch (key.trim().toLowerCase()) {
      case 'tlsallowinvalidcertificates':
      case 'tlsallowinvalidhostnames':
      case 'tlsinsecure':
        if (normalizedValue === 'true') {
          found.push(`${key}=${value}`);
        }
        break;
      case 'tls':
      case 'ssl':
        if (normalizedValue === 'false') {
          found.push(`${key}=${value}`);
        }
        break;
    }
  }
  return found;
};

/**
 * The options of a MongoDB connection string (`mongodb://` or `mongodb+srv://`), the parameters of its query, in their
 * order: their key and value decoded, as written otherwise. A parameter without `=` is skipped.
 */
export const parseMongoDBOptions = (connectionString: string | null | undefined): Array<ConnectionStringOption> => {
  const text = connectionString ?? '';
  const query = text.indexOf('?');
  if (query === -1) {
    return [];
  }
  const options: Array<ConnectionStringOption> = [];
  for (const parameter of text.slice(query + 1).split('&')) {
    const equal = parameter.indexOf('=');
    if (equal !== -1) {
      options.push({ key: decode(parameter.slice(0, equal)), value: decode(parameter.slice(equal + 1)) });
    }
  }
  return options;
};

/** A component of a URL query decoded, `+` standing for a space, or kept as is when it is not valid */
const decode = (component: string): string => {
  try {
    return decodeURIComponent(component.replace(/\+/g, ' '));
  } catch {
    return component;
  }
};

/**
 * The options of the connection string of a South connector (MongoDB, ODBC or OLE DB) turning off the validation of the
 * certificate of the server, or the encryption, as written in it (see `getMongoDBWeakeningOptions` and
 * `getODBCWeakeningOptions`): empty for the other types, or when the connection string has none.
 */
export const southConnectionStringWeakensTls = (type: string, settings: SouthSettings | null | undefined): Array<string> => {
  if (!settings) {
    return [];
  }
  switch (type) {
    case 'mongodb':
      return getMongoDBWeakeningOptions((settings as SouthMongoDBSettings).connectionString);
    case 'odbc':
    case 'oledb':
      return getODBCWeakeningOptions((settings as SouthODBCSettings | SouthOLEDBSettings).connectionString);
    default:
      return [];
  }
};
