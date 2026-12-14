/** The browsers told apart, the first matching one winning: Edge and Opera also describe themselves as Chrome and Safari */
const BROWSERS: Array<[RegExp, string]> = [
  [/Edg(e|A|iOS)?\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari']
];

/** The operating systems told apart, the first matching one winning: iOS also describes itself as Mac OS X */
const OPERATING_SYSTEMS: Array<[RegExp, string]> = [
  [/iPhone|iPad|iPod/, 'iOS'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/CrOS/, 'ChromeOS'],
  [/Linux/, 'Linux']
];

/**
 * A short description of the browser a session started from, from its user agent: "Firefox on Windows", or the user
 * agent itself when neither the browser nor the operating system is known (a script, for instance)
 */
export function describeUserAgent(userAgent: string): string {
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const os = OPERATING_SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  if (browser && os) {
    return `${browser} · ${os}`;
  }
  return browser ?? os ?? userAgent;
}
