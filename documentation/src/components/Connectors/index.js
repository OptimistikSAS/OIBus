import Link from '@docusaurus/Link';

import { CATEGORIES, NORTH_CONNECTORS, SOUTH_CONNECTORS } from '@site/src/data/connectors';

import { CATEGORY_LABELS, DESCRIPTIONS, MODE_LABELS } from './labels';
import styles from './styles.module.css';

const CONNECTORS = { south: SOUTH_CONNECTORS, north: NORTH_CONNECTORS };

const byCategory = direction =>
  CATEGORIES.map(category => ({
    category,
    connectors: CONNECTORS[direction].filter(connector => connector.category === category)
  })).filter(({ connectors }) => connectors.length > 0);

const pageOf = (direction, connector) => `/docs/guide/${direction}-connectors/${connector.id}`;

/** What a South connector can do, in the order of the labels. */
const capabilitiesOf = ({ modes = [], explore, windows }) => [...modes, ...(explore ? ['explore'] : []), ...(windows ? ['windows'] : [])];

/** Every connector of a direction, with its description: the connectors page. */
export const ConnectorCatalogue = ({ direction }) => (
  <div className={styles.catalogue}>
    {byCategory(direction).map(({ category, connectors }) => (
      <section key={category}>
        <p className={`meta-label ${styles.category}`}>{CATEGORY_LABELS[category]}</p>
        <ul className={styles.cards}>
          {connectors.map(connector => (
            <li key={connector.id}>
              <Link className={styles.card} to={pageOf(direction, connector)}>
                <span className={styles.name}>{connector.name}</span>
                <span className={styles.description}>{DESCRIPTIONS[direction][connector.id]}</span>
                {capabilitiesOf(connector).length > 0 && (
                  <span className={styles.capabilities}>
                    {capabilitiesOf(connector).map(capability => (
                      <span key={capability} className={styles.capability}>
                        {MODE_LABELS[capability]}
                      </span>
                    ))}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    ))}
  </div>
);

/** The names of the connectors of a direction: the home page. */
export const ConnectorList = ({ direction }) => (
  <dl className={styles.list}>
    {byCategory(direction).map(({ category, connectors }) => (
      <div key={category}>
        <dt className="meta-label">{CATEGORY_LABELS[category]}</dt>
        <dd>
          {connectors.map(connector => (
            <Link key={connector.id} className={styles.chip} to={pageOf(direction, connector)}>
              {connector.name}
            </Link>
          ))}
        </dd>
      </div>
    ))}
  </dl>
);
