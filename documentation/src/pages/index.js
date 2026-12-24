import Head from '@docusaurus/Head';
import Link from '@docusaurus/Link';
import Translate, { translate } from '@docusaurus/Translate';
import Layout from '@theme/Layout';

import { ConnectorList } from '@site/src/components/Connectors';
import { NORTH_CONNECTORS, SOUTH_CONNECTORS } from '@site/src/data/connectors';

import styles from './index.module.css';

const COUNTS = { south: SOUTH_CONNECTORS.length, north: NORTH_CONNECTORS.length };

const ENGINE_STEPS = [
  translate({ id: 'home.engine.schedule', message: 'Schedule the collection, or subscribe to changes' }),
  translate({ id: 'home.engine.transform', message: 'Convert the data to the format of its destination' }),
  translate({ id: 'home.engine.store', message: 'Store it on disk until it is received' }),
  translate({ id: 'home.engine.monitor', message: 'Monitor, log and audit everything' })
];

const CAPABILITIES = [
  {
    title: translate({ id: 'home.capability.noCode.title', message: 'Configure without code' }),
    text: translate({
      id: 'home.capability.noCode.text',
      message:
        'Explore a data source, pick the tags, tables or files to collect, and test each setting from the web interface before saving it.'
    }),
    to: '/docs/guide/getting-started/first-data-flow'
  },
  {
    title: translate({ id: 'home.capability.store.title', message: 'Keep the data when the network fails' }),
    text: translate({
      id: 'home.capability.store.text',
      message:
        'Each North connector caches its data on disk, retries, and catches up when its destination answers again: this is store and forward.'
    }),
    to: '/docs/guide/concepts/data-flow#cache'
  },
  {
    title: translate({ id: 'home.capability.history.title', message: 'Retrieve the past' }),
    text: translate({
      id: 'home.capability.history.text',
      message:
        'A history query replays months of data from a historian or a database, in intervals, without disturbing the live collection.'
    }),
    to: '/docs/guide/data-flow/history-queries'
  },
  {
    title: translate({ id: 'home.capability.transform.title', message: 'Shape the data' }),
    text: translate({
      id: 'home.capability.transform.text',
      message:
        'Transformers turn records into CSV, JSON, SQL rows, MQTT messages or registers. Write your own in JavaScript or TypeScript when needed.'
    }),
    to: '/docs/guide/data-flow/transformers'
  },
  {
    title: translate({ id: 'home.capability.fleet.title', message: 'Manage one site or a hundred' }),
    text: translate({
      id: 'home.capability.fleet.text',
      message:
        'Install silently with an init file, export and import configurations, script with the REST API, or manage every OIBus from OIAnalytics.'
    }),
    to: '/docs/guide/administration/mass-deployment'
  },
  {
    title: translate({ id: 'home.capability.security.title', message: 'Fit the rules of your IT and OT teams' }),
    text: translate({
      id: 'home.capability.security.text',
      message:
        'Outbound connections, proxies, TLS with your own certificates, encrypted secrets, allowed addresses, scoped API tokens and an audit trail.'
    }),
    to: '/docs/guide/security/overview'
  }
];

const USE_CASES = [
  {
    label: translate({ id: 'home.useCase.opcua', message: 'Send the values of an OPC UA server to OIAnalytics' }),
    to: '/docs/use-cases/use-case-opcua'
  },
  {
    label: translate({ id: 'home.useCase.modbus', message: 'Record Modbus registers in CSV files' }),
    to: '/docs/use-cases/use-case-modbus'
  },
  {
    label: translate({ id: 'home.useCase.mssql', message: 'Export a SQL Server table to Azure Blob Storage' }),
    to: '/docs/use-cases/use-case-mssql'
  },
  {
    label: translate({ id: 'home.useCase.ip21', message: 'Send the history of an Aspen IP.21 historian to Amazon S3' }),
    to: '/docs/use-cases/use-case-ip21'
  }
];

const FAQ = [
  {
    question: translate({ id: 'home.faq.what.question', message: 'What is OIBus?' }),
    answer: translate({
      id: 'home.faq.what.answer',
      message:
        'OIBus is an open source industrial data collection software. Installed close to the machines, it collects data from PLCs, OPC servers, historians, databases, files and APIs, and sends it to the cloud, to databases, to brokers or to industrial systems.'
    })
  },
  {
    question: translate({ id: 'home.faq.free.question', message: 'Is OIBus free?' }),
    answer: translate({
      id: 'home.faq.free.answer',
      message:
        'Yes. OIBus is free of charge, with no limit on the number of connectors, items or installations. Its source code is published on GitHub under the European Union Public Licence (EUPL) and maintained by Optimistik.'
    })
  },
  {
    question: translate({ id: 'home.faq.oianalytics.question', message: 'Do I need OIAnalytics to use OIBus?' }),
    answer: translate({
      id: 'home.faq.oianalytics.answer',
      message:
        'No. OIAnalytics, the industrial data analytics application of Optimistik, is one of the destinations of OIBus and can manage it remotely. OIBus works on its own with every other connector.'
    })
  },
  {
    question: translate({ id: 'home.faq.network.question', message: 'What happens when the network or a destination is down?' }),
    answer: translate({
      id: 'home.faq.network.answer',
      message:
        'OIBus keeps collecting. The data waits on the disk of the OIBus machine, within the cache size you choose, and is sent as soon as the destination answers again.'
    })
  },
  {
    question: translate({ id: 'home.faq.plc.question', message: 'Which PLCs can OIBus read?' }),
    answer: translate({
      id: 'home.faq.plc.answer',
      message:
        'OIBus reads Siemens S7, Rockwell ControlLogix and CompactLogix, and Beckhoff TwinCAT PLCs natively, any device speaking Modbus TCP or BACnet/IP, and any other PLC exposed by an OPC UA or OPC Classic server.'
    })
  },
  {
    question: translate({ id: 'home.faq.where.question', message: 'Where does OIBus run?' }),
    answer: translate({
      id: 'home.faq.where.answer',
      message:
        'On a server, a virtual machine or an industrial PC, under Windows, Linux or macOS, or in a Docker container. It does not need an internet connection, except to reach destinations on the internet.'
    })
  }
];

const faqStructuredData = JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: FAQ.map(({ question, answer }) => ({
    '@type': 'Question',
    name: question,
    acceptedAnswer: { '@type': 'Answer', text: answer }
  }))
});

const Hero = () => (
  <header className={styles.hero}>
    <div className="container">
      <h1 className={styles.title}>
        <Translate id="home.title">Open source industrial data collection</Translate>
      </h1>
      <p className={styles.lead}>
        <Translate id="home.lead">
          OIBus collects data from your PLCs, OPC servers, historians, databases and files, and sends it reliably to the cloud, to your
          databases or to your applications. It runs close to your machines and is configured without code.
        </Translate>
      </p>
      <div className={styles.actions}>
        <Link className="button button--primary button--lg" to="/docs/guide/getting-started/installation">
          <Translate id="home.action.install">Install OIBus</Translate>
        </Link>
        <Link className={`button button--lg ${styles.secondaryAction}`} to="/docs/guide/">
          <Translate id="home.action.discover">Discover OIBus</Translate>
        </Link>
      </div>
      <p className={`meta-label ${styles.facts}`}>
        <Translate id="home.facts">Windows, Linux, macOS, Docker · EUPL licence</Translate>
      </p>
    </div>
  </header>
);

const DataFlow = () => (
  <section className={styles.section}>
    <h2>
      <Translate id="home.flow.title">From any source to any destination</Translate>
    </h2>
    <div className={styles.flow}>
      <div className={styles.block}>
        <h3>
          <Translate id="home.flow.south" values={{ count: COUNTS.south }}>
            {'Collect: {count} South connectors'}
          </Translate>
        </h3>
        <ConnectorList direction="south" />
      </div>
      <div className={`${styles.block} ${styles.engine}`}>
        <h3>OIBus</h3>
        <ol>
          {ENGINE_STEPS.map(step => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <Link to="/docs/guide/concepts/data-flow">
          <Translate id="home.flow.more">How OIBus works</Translate>
        </Link>
      </div>
      <div className={styles.block}>
        <h3>
          <Translate id="home.flow.north" values={{ count: COUNTS.north }}>
            {'Send: {count} North connectors'}
          </Translate>
        </h3>
        <ConnectorList direction="north" />
      </div>
    </div>
  </section>
);

const Capabilities = () => (
  <section className={styles.section}>
    <h2>
      <Translate id="home.capabilities.title">What OIBus does for you</Translate>
    </h2>
    <div className={styles.grid}>
      {CAPABILITIES.map(({ title, text, to }) => (
        <div key={to} className={styles.block}>
          <h3>
            <Link to={to}>{title}</Link>
          </h3>
          <p>{text}</p>
        </div>
      ))}
    </div>
  </section>
);

const UseCasesAndFaq = () => (
  <section className={`${styles.section} ${styles.columns}`}>
    <div>
      <h2>
        <Translate id="home.useCases.title">Start from a use case</Translate>
      </h2>
      <ul className={styles.links}>
        {USE_CASES.map(({ label, to }) => (
          <li key={to}>
            <Link to={to}>{label}</Link>
          </li>
        ))}
        <li>
          <Link to="/docs/use-cases/">
            <Translate id="home.useCases.all">All the use cases</Translate>
          </Link>
        </li>
      </ul>
    </div>
    <div>
      <h2>
        <Translate id="home.faq.title">Frequently asked questions</Translate>
      </h2>
      <div className={styles.faq}>
        {FAQ.map(({ question, answer }) => (
          <details key={question}>
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
    </div>
  </section>
);

export default function Home() {
  return (
    <Layout
      title={translate({ id: 'home.meta.title', message: 'Open source industrial data collection software' })}
      description={translate({
        id: 'home.meta.description',
        message:
          'OIBus is a free, open source software collecting industrial data from OPC UA, Modbus, Siemens S7, SQL databases, MQTT and files, and sending it to the cloud, databases and applications.'
      })}
    >
      <Head>
        <script type="application/ld+json">{faqStructuredData}</script>
      </Head>
      <Hero />
      <main className="container">
        <DataFlow />
        <Capabilities />
        <UseCasesAndFaq />
      </main>
    </Layout>
  );
}
