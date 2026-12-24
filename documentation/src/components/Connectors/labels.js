import { translate } from '@docusaurus/Translate';

export const CATEGORY_LABELS = {
  iot: translate({ id: 'connectors.category.iot', message: 'Industrial protocols' }),
  database: translate({ id: 'connectors.category.database', message: 'Databases and historians' }),
  file: translate({ id: 'connectors.category.file', message: 'Files and storage' }),
  api: translate({ id: 'connectors.category.api', message: 'Web APIs' }),
  debug: translate({ id: 'connectors.category.debug', message: 'Diagnostics' })
};

export const MODE_LABELS = {
  polling: translate({ id: 'connectors.mode.polling', message: 'Polling' }),
  subscription: translate({ id: 'connectors.mode.subscription', message: 'Subscription' }),
  history: translate({ id: 'connectors.mode.history', message: 'History' }),
  explore: translate({ id: 'connectors.mode.explore', message: 'Exploration' }),
  windows: translate({ id: 'connectors.mode.windows', message: 'Windows only' })
};

export const DESCRIPTIONS = {
  south: {
    opcua: translate({
      id: 'connectors.south.opcua',
      message: 'Read, subscribe to and retrieve the history of the nodes of an OPC UA server'
    }),
    opc: translate({ id: 'connectors.south.opc', message: 'Read OPC DA and OPC HDA servers, on Windows' }),
    modbus: translate({ id: 'connectors.south.modbus', message: 'Read the coils and registers of PLCs, meters and sensors' }),
    s7: translate({ id: 'connectors.south.s7', message: 'Read the data blocks, inputs, outputs and markers of Siemens S7 PLCs' }),
    'ethernet-ip': translate({ id: 'connectors.south.ethernet-ip', message: 'Read the tags of ControlLogix and CompactLogix controllers' }),
    ads: translate({ id: 'connectors.south.ads', message: 'Read the variables of Beckhoff TwinCAT PLCs' }),
    bacnet: translate({ id: 'connectors.south.bacnet', message: 'Read the objects of building automation devices' }),
    mqtt: translate({ id: 'connectors.south.mqtt', message: 'Subscribe to the topics of an MQTT broker' }),
    'osisoft-pi': translate({ id: 'connectors.south.osisoft-pi', message: 'Read the values recorded by a PI Data Archive' }),
    mssql: translate({ id: 'connectors.south.mssql', message: 'Query a SQL Server database' }),
    mysql: translate({ id: 'connectors.south.mysql', message: 'Query a MySQL or MariaDB database' }),
    postgresql: translate({ id: 'connectors.south.postgresql', message: 'Query a PostgreSQL database' }),
    oracle: translate({ id: 'connectors.south.oracle', message: 'Query an Oracle database' }),
    sqlite: translate({ id: 'connectors.south.sqlite', message: 'Query a SQLite database file' }),
    odbc: translate({ id: 'connectors.south.odbc', message: 'Query any database which has an ODBC driver' }),
    oledb: translate({ id: 'connectors.south.oledb', message: 'Query any database which has an OLE DB provider' }),
    influxdb: translate({ id: 'connectors.south.influxdb', message: 'Query InfluxDB 1, 2 or 3' }),
    mongodb: translate({ id: 'connectors.south.mongodb', message: 'Query the documents of a MongoDB collection' }),
    'folder-scanner': translate({ id: 'connectors.south.folder-scanner', message: 'Collect the files of a local or shared folder' }),
    ftp: translate({ id: 'connectors.south.ftp', message: 'Download the files of an FTP or FTPS server' }),
    sftp: translate({ id: 'connectors.south.sftp', message: 'Download the files of an SFTP server' }),
    rest: translate({ id: 'connectors.south.rest', message: 'Call an HTTP API and collect its responses' }),
    oianalytics: translate({ id: 'connectors.south.oianalytics', message: 'Retrieve the time values of OIAnalytics' })
  },
  north: {
    oianalytics: translate({ id: 'connectors.north.oianalytics', message: 'Send time values and files to OIAnalytics' }),
    rest: translate({ id: 'connectors.north.rest', message: 'Send files to any HTTP endpoint' }),
    opcua: translate({ id: 'connectors.north.opcua', message: 'Write the nodes of an OPC UA server' }),
    modbus: translate({ id: 'connectors.north.modbus', message: 'Write the coils and registers of a device' }),
    mqtt: translate({ id: 'connectors.north.mqtt', message: 'Publish to the topics of an MQTT broker' }),
    mssql: translate({ id: 'connectors.north.mssql', message: 'Write rows in a SQL Server database' }),
    mysql: translate({ id: 'connectors.north.mysql', message: 'Write rows in a MySQL or MariaDB database' }),
    postgresql: translate({ id: 'connectors.north.postgresql', message: 'Write rows in a PostgreSQL database' }),
    oracle: translate({ id: 'connectors.north.oracle', message: 'Write rows in an Oracle database' }),
    sqlite: translate({ id: 'connectors.north.sqlite', message: 'Write rows in a SQLite database file' }),
    influxdb: translate({ id: 'connectors.north.influxdb', message: 'Write points in InfluxDB 1, 2 or 3' }),
    'azure-data-explorer': translate({
      id: 'connectors.north.azure-data-explorer',
      message: 'Ingest data in an Azure Data Explorer table'
    }),
    'aws-s3': translate({ id: 'connectors.north.aws-s3', message: 'Upload files to an Amazon S3 bucket' }),
    'azure-blob': translate({ id: 'connectors.north.azure-blob', message: 'Upload files to Azure Blob Storage or Data Lake' }),
    'file-writer': translate({ id: 'connectors.north.file-writer', message: 'Write files in a local or shared folder' }),
    ftp: translate({ id: 'connectors.north.ftp', message: 'Upload files to an FTP or FTPS server' }),
    sftp: translate({ id: 'connectors.north.sftp', message: 'Upload files to an SFTP server' }),
    console: translate({ id: 'connectors.north.console', message: 'Show the data in the console, to check a configuration' })
  }
};
