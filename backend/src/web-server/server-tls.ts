import type tls from 'node:tls';

/**
 * The TLS options of the servers of OIBus serving HTTPS (its web server and its proxy server), set whatever the defaults of
 * Node.js, which its options can lower (`--tls-min-v1.0`, `--tls-cipher-list` in `NODE_OPTIONS`):
 * - TLS 1.2 at least (TLS 1.3 too);
 * - TLS 1.3: its three suites, as Node.js offers them;
 * - TLS 1.2: only the suites with forward secrecy (ECDHE) and authenticated encryption (AES-GCM, ChaCha20-Poly1305), for
 *   RSA and EC certificates, without the RSA key exchange and the CBC suites Node.js also accepts.
 * The order of the server is preferred over the order of the client.
 */
export const SERVER_TLS_OPTIONS: Readonly<Pick<tls.TlsOptions, 'minVersion' | 'ciphers' | 'honorCipherOrder'>> = Object.freeze({
  minVersion: 'TLSv1.2',
  ciphers: [
    'TLS_AES_256_GCM_SHA384',
    'TLS_CHACHA20_POLY1305_SHA256',
    'TLS_AES_128_GCM_SHA256',
    'ECDHE-ECDSA-AES128-GCM-SHA256',
    'ECDHE-RSA-AES128-GCM-SHA256',
    'ECDHE-ECDSA-AES256-GCM-SHA384',
    'ECDHE-RSA-AES256-GCM-SHA384',
    'ECDHE-ECDSA-CHACHA20-POLY1305',
    'ECDHE-RSA-CHACHA20-POLY1305'
  ].join(':'),
  honorCipherOrder: true
});
