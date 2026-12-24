import { useState, useMemo } from 'react';
import cronstrue from 'cronstrue';
import 'cronstrue/locales/fr';
import 'cronstrue/locales/zh_CN';
import Translate, { translate } from '@docusaurus/Translate';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';

// Docusaurus locale → cronstrue locale
const CRONSTRUE_LOCALES = { en: 'en', fr: 'fr', zh: 'zh_CN' };

const PRESETS = [
  { label: translate({ id: 'components.cronTester.preset.everySecond', message: 'Every second' }), expr: '* * * * * *' },
  { label: translate({ id: 'components.cronTester.preset.every10Seconds', message: 'Every 10 s' }), expr: '*/10 * * * * *' },
  { label: translate({ id: 'components.cronTester.preset.everyMinute', message: 'Every minute' }), expr: '0 * * * * *' },
  { label: translate({ id: 'components.cronTester.preset.every10Minutes', message: 'Every 10 min' }), expr: '0 */10 * * * *' },
  { label: translate({ id: 'components.cronTester.preset.everyHour', message: 'Every hour' }), expr: '0 0 * * * *' },
  { label: translate({ id: 'components.cronTester.preset.every24Hours', message: 'Every 24 h' }), expr: '0 0 0 * * *' }
];

const FIELD_DEFS = [
  { label: translate({ id: 'components.cronTester.field.seconds', message: 'Seconds' }), range: '0 – 59', min: 0, max: 59 },
  { label: translate({ id: 'components.cronTester.field.minutes', message: 'Minutes' }), range: '0 – 59', min: 0, max: 59 },
  { label: translate({ id: 'components.cronTester.field.hours', message: 'Hours' }), range: '0 – 23', min: 0, max: 23 },
  { label: translate({ id: 'components.cronTester.field.day', message: 'Day' }), range: '1 – 31', min: 1, max: 31 },
  { label: translate({ id: 'components.cronTester.field.month', message: 'Month' }), range: '1 – 12', min: 1, max: 12 },
  { label: translate({ id: 'components.cronTester.field.weekday', message: 'Weekday' }), range: '0 – 7', min: 0, max: 7 }
];

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Split an expression into its six fields, as OIBus reads them: the seconds are 0 when they are left out. */
function splitFields(cronExpr) {
  const fields = cronExpr.trim().split(/\s+/);
  return fields.length === 5 ? ['0', ...fields] : fields;
}

/**
 * Parse one cron field into a Set of integers, or null for the wildcard '*'. It accepts what OIBus accepts, and throws for the
 * rest: L, W, # and ? are not supported.
 */
function parseField(field, { min, max }) {
  if (field === '*') return null;
  const withNumbers = field
    .toLowerCase()
    .replace(/[a-z]{3}/g, name => {
      if (max === 12 && MONTHS.includes(name)) return MONTHS.indexOf(name) + 1;
      if (max === 7 && WEEKDAYS.includes(name)) return WEEKDAYS.indexOf(name);
      return name;
    })
    .replace(/(^|,)\*/g, `$1${min}-${max}`);
  const values = new Set();
  for (const part of withNumbers.split(',')) {
    const match = /^(\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
    if (!match) throw new Error(`Invalid field ${field}`);
    const start = Number(match[1]);
    const step = Number(match[3] ?? 1);
    const end = match[2] !== undefined ? Number(match[2]) : match[3] !== undefined ? max : start;
    if (step === 0 || start > end || start < min || end > max) throw new Error(`Invalid field ${field}`);
    for (let i = start; i <= end; i += step) values.add(max === 7 && i === 7 ? 0 : i);
  }
  return values;
}

/** Compute the next `count` execution times of a cron expression, or null when OIBus does not accept it. */
function getNextRuns(cronExpr, count = 5) {
  const fields = splitFields(cronExpr);
  if (fields.length !== 6) return null;
  try {
    const [secsSet, minsSet, hrsSet, domsSet, monsSet, dowsSet] = FIELD_DEFS.map((def, i) => parseField(fields[i], def));

    const ok = (v, s) => s === null || s.has(v);
    // When both the day and the weekday are set, either of them is enough
    const okDay = (dom, dow) => (domsSet && dowsSet ? domsSet.has(dom) || dowsSet.has(dow) : ok(dom, domsSet) && ok(dow, dowsSet));

    const runs = [];
    let d = new Date(Date.now() + 1000);
    d.setMilliseconds(0);

    // Smart scheduler: skip entire month / day / hour / minute at a time
    // instead of iterating second-by-second, so even yearly schedules resolve fast.
    let guard = 0;
    while (runs.length < count && guard++ < 100_000) {
      const mon = d.getMonth() + 1; // 1-indexed
      const dom = d.getDate();
      const dow = d.getDay(); // 0=Sunday
      const hr = d.getHours();
      const min = d.getMinutes();
      const sec = d.getSeconds();

      if (!ok(mon, monsSet)) {
        d = new Date(d.getFullYear(), d.getMonth() + 1, 1, 0, 0, 0, 0);
        continue;
      }
      if (!okDay(dom, dow)) {
        d = new Date(d.getFullYear(), d.getMonth(), dom + 1, 0, 0, 0, 0);
        continue;
      }
      if (!ok(hr, hrsSet)) {
        d = new Date(d.getFullYear(), d.getMonth(), dom, hr + 1, 0, 0, 0);
        continue;
      }
      if (!ok(min, minsSet)) {
        d = new Date(d.getFullYear(), d.getMonth(), dom, hr, min + 1, 0, 0);
        continue;
      }
      if (!ok(sec, secsSet)) {
        d = new Date(d.getTime() + 1000);
        continue;
      }

      runs.push(new Date(d));
      d = new Date(d.getTime() + 1000);
    }
    return runs;
  } catch {
    return null;
  }
}

function formatRun(date) {
  return date.toLocaleString(undefined, {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

const CronTester = () => {
  const {
    i18n: { currentLocale }
  } = useDocusaurusContext();
  const [expr, setExpr] = useState('0 */10 * * * *');
  const [copied, setCopied] = useState(false);

  const fields = splitFields(expr);
  const is6 = fields.length === 6;
  const nextRuns = useMemo(() => getNextRuns(expr), [expr]);

  let description;
  let valid = false;
  try {
    if (!nextRuns) throw new Error('Not accepted by OIBus');
    description = cronstrue.toString(expr, { locale: CRONSTRUE_LOCALES[currentLocale] ?? 'en' });
    valid = true;
  } catch {
    description = translate({ id: 'components.cronTester.invalidExpression', message: 'Invalid cron expression' });
  }

  const handleCopy = () => {
    navigator.clipboard?.writeText(expr).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  /* ── styles ─────────────────────────────────────────────────────────────── */

  const card = {
    margin: '1.5rem 0',
    padding: '1.25rem 1.5rem',
    borderRadius: 'var(--ifm-global-radius)',
    backgroundColor: 'var(--oib-surface-sunken)'
  };

  const chip = active => ({
    padding: '0.2rem 0.6rem',
    borderRadius: '999px',
    border: `1px solid ${active ? 'var(--ifm-color-primary)' : 'var(--ifm-color-emphasis-300)'}`,
    backgroundColor: active ? 'var(--oib-accent)' : 'var(--ifm-background-surface-color)',
    color: active ? '#fff' : 'var(--ifm-font-color-base)',
    fontSize: '0.78rem',
    cursor: 'pointer',
    fontFamily: 'var(--ifm-font-family-monospace)',
    transition: 'all 0.15s',
    whiteSpace: 'nowrap'
  });

  const input = {
    flex: 1,
    padding: '0.5rem 0.75rem',
    borderRadius: '6px',
    border: `1px solid ${!expr || valid ? 'var(--ifm-color-emphasis-300)' : 'var(--ifm-color-danger)'}`,
    backgroundColor: 'var(--ifm-background-surface-color)',
    color: 'var(--ifm-font-color-base)',
    fontFamily: 'var(--ifm-font-family-monospace)',
    fontSize: '1rem'
  };

  const copyBtn = {
    padding: '0.5rem 0.75rem',
    borderRadius: '6px',
    border: '1px solid var(--ifm-color-emphasis-300)',
    backgroundColor: 'transparent',
    color: 'var(--ifm-font-color-base)',
    cursor: 'pointer',
    fontSize: '0.82rem',
    whiteSpace: 'nowrap'
  };

  const fieldBox = {
    textAlign: 'center',
    padding: '0.45rem 0.2rem',
    borderRadius: '6px',
    border: '1px solid var(--ifm-color-emphasis-200)',
    backgroundColor: 'var(--ifm-color-emphasis-100)'
  };

  const descBox = {
    padding: '0.55rem 0.9rem',
    borderRadius: '6px',
    backgroundColor: valid ? 'var(--oib-success-tint)' : 'var(--oib-danger-tint)',
    fontSize: '0.9rem',
    color: 'var(--ifm-font-color-base)'
  };

  const sectionLabel = {
    fontSize: '0.72rem',
    fontWeight: 700,
    color: 'var(--ifm-color-emphasis-700)',
    textTransform: 'uppercase',
    letterSpacing: '0.06em',
    marginBottom: '0.4rem'
  };

  /* ── render ─────────────────────────────────────────────────────────────── */

  return (
    <div style={card}>
      {/* ── presets ── */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginBottom: '0.85rem' }}>
        {PRESETS.map(p => (
          <button key={p.expr} onClick={() => setExpr(p.expr)} style={chip(expr === p.expr)}>
            {p.label}
          </button>
        ))}
      </div>

      {/* ── input ── */}
      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '0.9rem' }}>
        <input
          type="text"
          value={expr}
          onChange={e => setExpr(e.target.value)}
          placeholder={translate(
            { id: 'components.cronTester.inputPlaceholder', message: 'e.g. {example}' },
            { example: '0 */10 * * * *' }
          )}
          spellCheck={false}
          style={input}
        />
        <button
          onClick={handleCopy}
          style={copyBtn}
          title={translate({ id: 'components.cronTester.copyTitle', message: 'Copy expression' })}
        >
          {copied
            ? translate({ id: 'components.cronTester.copied', message: 'Copied' })
            : translate({ id: 'components.cronTester.copy', message: 'Copy' })}
        </button>
      </div>

      {/* ── field breakdown ── */}
      {is6 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(6, 1fr)',
            gap: '0.4rem',
            marginBottom: '0.9rem'
          }}
        >
          {FIELD_DEFS.map((def, i) => (
            <div key={def.label} style={fieldBox}>
              <div
                style={{
                  fontFamily: 'var(--ifm-font-family-monospace)',
                  fontWeight: 700,
                  fontSize: '1rem',
                  color: 'var(--ifm-color-primary)',
                  marginBottom: '0.15rem',
                  wordBreak: 'break-all'
                }}
              >
                {fields[i] ?? '?'}
              </div>
              <div style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--ifm-font-color-base)' }}>{def.label}</div>
              <div style={{ fontSize: '0.62rem', color: 'var(--ifm-color-emphasis-700)' }}>{def.range}</div>
            </div>
          ))}
        </div>
      )}

      {/* ── description ── */}
      {expr && (
        <div style={{ ...descBox, marginBottom: '0.9rem' }}>
          <strong>
            <Translate id="components.cronTester.schedule">Schedule:</Translate>{' '}
          </strong>
          {description}
        </div>
      )}

      {/* ── next runs ── */}
      {valid && nextRuns && nextRuns.length > 0 && (
        <div>
          <div style={sectionLabel}>
            <Translate id="components.cronTester.nextExecutions" values={{ count: nextRuns.length }}>
              {'Next {count} executions'}
            </Translate>
          </div>
          <ol style={{ margin: 0, paddingLeft: '1.3rem' }}>
            {nextRuns.map((run, i) => (
              <li
                key={i}
                style={{
                  fontFamily: 'var(--ifm-font-family-monospace)',
                  fontSize: '0.85rem',
                  padding: '0.18rem 0',
                  color: 'var(--ifm-font-color-base)'
                }}
              >
                {formatRun(run)}
              </li>
            ))}
          </ol>
          <div style={{ marginTop: '0.4rem', fontSize: '0.8rem', color: 'var(--ifm-color-emphasis-700)' }}>
            <Translate id="components.cronTester.timezone">
              In the timezone of your browser. OIBus uses the timezone of its machine.
            </Translate>
          </div>
        </div>
      )}

      {/* ── no runs warning ── */}
      {valid && nextRuns && nextRuns.length === 0 && (
        <div style={{ fontSize: '0.85rem', color: 'var(--ifm-color-warning-dark)' }}>
          <Translate id="components.cronTester.noExecutions">
            No executions found within the search window. Check your expression.
          </Translate>
        </div>
      )}
    </div>
  );
};

export default CronTester;
