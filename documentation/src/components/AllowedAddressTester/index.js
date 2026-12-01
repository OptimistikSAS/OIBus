import { useState } from 'react';
import Translate, { translate } from '@docusaurus/Translate';

const IPV4_BYTE = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4_PATTERN = new RegExp(`^${IPV4_BYTE}(?:\\.${IPV4_BYTE}){3}$`);
const HEXTET_PATTERN = /^[0-9a-fA-F]{1,4}$/;

/** The value of an IPv4 address, or null */
const parseIPv4 = address => {
  if (!IPV4_PATTERN.test(address)) return null;
  return address.split('.').reduce((value, byte) => (value << 8n) + BigInt(byte), 0n);
};

/** The value of an IPv6 address (with an embedded IPv4 address or not), or null */
const parseIPv6 = address => {
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const toGroups = half => (half === '' ? [] : half.split(':'));
  const parts = halves.map(toGroups);
  const toHextets = groups => {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.includes('.')) {
      const ipv4 = parseIPv4(last);
      if (ipv4 === null) return null;
      return [...groups.slice(0, -1), ((ipv4 >> 16n) & 0xffffn).toString(16), (ipv4 & 0xffffn).toString(16)];
    }
    return groups;
  };
  const head = toHextets(parts[0]);
  const tail = parts.length === 2 ? toHextets(parts[1]) : [];
  if (head === null || tail === null) return null;
  if (![...head, ...tail].every(group => HEXTET_PATTERN.test(group))) return null;
  const missing = 8 - head.length - tail.length;
  if (parts.length === 2 ? missing < 1 : missing !== 0) return null;
  const hextets = [...head, ...Array(missing).fill('0'), ...tail];
  return hextets.reduce((value, hextet) => (value << 16n) + BigInt(parseInt(hextet, 16)), 0n);
};

/**
 * An address as a 128-bit IPv6 value, an IPv4 address being in its IPv4-mapped form (::ffff:192.168.1.10), as OIBus
 * compares them
 */
const toIPv6Value = address => {
  const ipv4 = parseIPv4(address);
  if (ipv4 !== null) return (0xffffn << 32n) + ipv4;
  return parseIPv6(address);
};

/** The range of an allowed address (an IP address or a CIDR range), or null when it is not one */
const parseAllowedAddress = allowedAddress => {
  const [address, prefix, ...rest] = allowedAddress.split('/');
  if (rest.length > 0) return null;
  const isIPv4 = parseIPv4(address) !== null;
  const value = toIPv6Value(address);
  if (value === null) return null;
  const maxPrefix = isIPv4 ? 32 : 128;
  if (prefix !== undefined && !/^(?:0|[1-9]\d{0,2})$/.test(prefix)) return null;
  const bits = prefix === undefined ? maxPrefix : Number(prefix);
  if (bits > maxPrefix) return null;
  // an IPv4 range is the range of its IPv4-mapped form
  const ipv6Bits = isIPv4 ? bits + 96 : bits;
  const mask = ipv6Bits === 0 ? 0n : ((1n << BigInt(ipv6Bits)) - 1n) << BigInt(128 - ipv6Bits);
  return { network: value & mask, mask };
};

const LOCALHOST = ['127.0.0.1', '::1'].map(parseAllowedAddress);

/**
 * Returns { allowed: boolean, matchedRule: string | null, invalid: Array<string> }
 * matchedRule is null when the address is blocked (no allowed address matched).
 */
const testAddress = (allowedAddresses, addressToCheck) => {
  const invalid = allowedAddresses.filter(allowedAddress => parseAllowedAddress(allowedAddress) === null);
  const value = toIPv6Value(addressToCheck);
  if (value === null) {
    return { allowed: false, matchedRule: null, invalid };
  }
  const matches = range => range !== null && (value & range.mask) === range.network;
  if (LOCALHOST.some(matches)) {
    return {
      allowed: true,
      matchedRule: translate({ id: 'components.allowedAddressTester.localhostRule', message: 'local connection (always allowed)' }),
      invalid
    };
  }
  const matchedRule = allowedAddresses.find(allowedAddress => matches(parseAllowedAddress(allowedAddress)));
  return { allowed: Boolean(matchedRule), matchedRule: matchedRule ?? null, invalid };
};

// ---------------------------------------------------------------------------
// Styles (inline, using Infima CSS vars for dark-mode compatibility)
// ---------------------------------------------------------------------------

const card = {
  margin: '1.5rem 0',
  padding: '1.25rem 1.5rem',
  border: '1px solid var(--ifm-color-emphasis-300)',
  borderRadius: 'var(--ifm-global-radius)',
  backgroundColor: 'var(--ifm-background-surface-color)'
};

const fieldLabel = {
  display: 'block',
  marginBottom: '0.35rem',
  fontWeight: 600,
  fontSize: '0.875rem',
  color: 'var(--ifm-font-color-base)'
};

const fieldHint = {
  fontWeight: 400,
  fontSize: '0.8rem',
  color: 'var(--ifm-color-emphasis-600)'
};

const inputBase = {
  width: '100%',
  padding: '0.5rem 0.75rem',
  border: '1px solid var(--ifm-color-emphasis-300)',
  borderRadius: 'var(--ifm-global-radius)',
  fontFamily: 'var(--ifm-font-family-monospace)',
  fontSize: '0.875rem',
  backgroundColor: 'var(--ifm-background-color)',
  color: 'var(--ifm-font-color-base)',
  boxSizing: 'border-box',
  outline: 'none'
};

const resultStyles = allowed => ({
  padding: '0.75rem 1rem',
  borderRadius: 'var(--ifm-global-radius)',
  border: `1px solid ${allowed ? 'var(--ifm-color-success-dark)' : 'var(--ifm-color-danger-dark)'}`,
  backgroundColor: allowed ? 'var(--ifm-color-success-contrast-background)' : 'var(--ifm-color-danger-contrast-background)',
  display: 'flex',
  alignItems: 'center',
  gap: '0.6rem',
  marginTop: '1rem'
});

// ---------------------------------------------------------------------------

const AllowedAddressTester = () => {
  const [filterText, setFilterText] = useState('');
  const [ipToTest, setIpToTest] = useState('192.168.1.1');
  const [result, setResult] = useState(null);

  const runTest = () => {
    const filters = filterText
      .split('\n')
      .map(f => f.trim())
      .filter(Boolean);
    setResult(testAddress(filters, ipToTest.trim()));
  };

  const handleKeyDown = e => {
    if (e.key === 'Enter') runTest();
  };

  return (
    <div style={card}>
      {/* ── Filter Rules ── */}
      <div style={{ marginBottom: '1rem' }}>
        <label style={fieldLabel}>
          <Translate id="components.allowedAddressTester.allowedAddresses">Allowed addresses</Translate>{' '}
          <span style={fieldHint}>
            <Translate id="components.allowedAddressTester.onePerLine">(one per line)</Translate>
          </span>
        </label>
        <textarea
          value={filterText}
          onChange={e => setFilterText(e.target.value)}
          placeholder={'192.168.1.0/24\n10.0.0.5\nfd00::/8'}
          rows={4}
          style={{ ...inputBase, resize: 'vertical' }}
        />
      </div>

      {/* ── IP Address + Test button ── */}
      <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-end' }}>
        <div style={{ flex: 1 }}>
          <label style={fieldLabel}>
            <Translate id="components.allowedAddressTester.ipToTest">IP address to test</Translate>
          </label>
          <input
            type="text"
            value={ipToTest}
            onChange={e => setIpToTest(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={translate(
              { id: 'components.allowedAddressTester.ipPlaceholder', message: 'e.g. {ipv4} or {ipv6}' },
              { ipv4: '192.168.1.100', ipv6: '::ffff:10.0.0.1' }
            )}
            style={inputBase}
          />
        </div>
        <button
          onClick={runTest}
          style={{
            padding: '0.5rem 1.5rem',
            backgroundColor: 'var(--ifm-color-primary)',
            color: '#000',
            fontWeight: 700,
            fontSize: '0.875rem',
            border: 'none',
            borderRadius: 'var(--ifm-global-radius)',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
            // Align with input bottom
            height: '2.25rem'
          }}
        >
          <Translate id="components.allowedAddressTester.test">Test</Translate>
        </button>
      </div>

      {/* ── Result ── */}
      {result !== null && (
        <div style={resultStyles(result.allowed)}>
          <span style={{ fontSize: '1.15rem', lineHeight: 1 }}>{result.allowed ? '✅' : '❌'}</span>
          <div style={{ fontSize: '0.9rem' }}>
            <strong
              style={{
                color: result.allowed ? 'var(--ifm-color-success-darkest)' : 'var(--ifm-color-danger-darkest)'
              }}
            >
              {result.allowed
                ? translate({ id: 'components.allowedAddressTester.allowed', message: 'Allowed' })
                : translate({ id: 'components.allowedAddressTester.blocked', message: 'Blocked' })}
            </strong>
            {result.matchedRule ? (
              <span style={{ color: 'var(--ifm-color-emphasis-700)', marginLeft: '0.4rem' }}>
                — <Translate id="components.allowedAddressTester.matchedRule">matched</Translate>{' '}
                <code
                  style={{
                    fontSize: '0.85rem',
                    padding: '0.1rem 0.35rem',
                    borderRadius: '3px',
                    backgroundColor: 'var(--ifm-color-emphasis-200)'
                  }}
                >
                  {result.matchedRule}
                </code>
              </span>
            ) : (
              <span style={{ color: 'var(--ifm-color-emphasis-700)', marginLeft: '0.4rem' }}>
                — <Translate id="components.allowedAddressTester.noRuleMatched">no allowed address matches it</Translate>
              </span>
            )}
          </div>
        </div>
      )}
      {result !== null && result.invalid.length > 0 && (
        <div style={{ marginTop: '0.5rem', fontSize: '0.85rem', color: 'var(--ifm-color-danger-darkest)' }}>
          <Translate id="components.allowedAddressTester.invalid">Not an IP address or a CIDR range, rejected by OIBus:</Translate>{' '}
          <code>{result.invalid.join(', ')}</code>
        </div>
      )}
    </div>
  );
};

export default AllowedAddressTester;
