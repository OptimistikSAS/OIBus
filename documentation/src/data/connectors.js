// The catalogue of connectors: the sidebar, the connectors page and the home page are built from it. `id` is the type of the
// connector and the name of its page. The categories are the ones of the web interface; what a South connector can do comes
// from its manifest (`modes` and `explore` in backend/src/south/south-<type>/manifest.ts).

export const CATEGORIES = ['iot', 'database', 'file', 'api', 'debug'];

export const SOUTH_CONNECTORS = [
  { id: 'opcua', name: 'OPC UA®', category: 'iot', modes: ['polling', 'subscription', 'history'], explore: true },
  { id: 'opc', name: 'OPC Classic', category: 'iot', modes: ['polling', 'history'], explore: true, windows: true },
  { id: 'modbus', name: 'Modbus', category: 'iot', modes: ['polling'] },
  { id: 's7', name: 'Siemens® S7', category: 'iot', modes: ['polling'] },
  { id: 'ethernet-ip', name: 'Rockwell® EtherNet/IP™', category: 'iot', modes: ['polling'], explore: true },
  { id: 'ads', name: 'Beckhoff TwinCAT® ADS', category: 'iot', modes: ['polling'] },
  { id: 'bacnet', name: 'BACnet®/IP', category: 'iot', modes: ['polling', 'subscription', 'history'], explore: true },
  { id: 'mqtt', name: 'MQTT', category: 'iot', modes: ['subscription'] },
  { id: 'osisoft-pi', name: 'OSIsoft PI System™', category: 'database', modes: ['history'], explore: true, windows: true },
  { id: 'mssql', name: 'Microsoft SQL Server™', category: 'database', modes: ['history'], explore: true },
  { id: 'mysql', name: 'MySQL® / MariaDB™', category: 'database', modes: ['history'], explore: true },
  { id: 'postgresql', name: 'PostgreSQL', category: 'database', modes: ['history'], explore: true },
  { id: 'oracle', name: 'Oracle Database™', category: 'database', modes: ['history'], explore: true },
  { id: 'sqlite', name: 'SQLite™', category: 'database', modes: ['history'], explore: true },
  { id: 'odbc', name: 'ODBC', category: 'database', modes: ['history'] },
  { id: 'oledb', name: 'OLE DB', category: 'database', modes: ['history'], explore: true, windows: true },
  { id: 'influxdb', name: 'InfluxDB', category: 'database', modes: ['history'] },
  { id: 'mongodb', name: 'MongoDB', category: 'database', modes: ['history'] },
  { id: 'folder-scanner', name: 'Folder scanner', category: 'file', modes: ['polling'], explore: true },
  { id: 'ftp', name: 'FTP / FTPS', category: 'file', modes: ['polling'] },
  { id: 'sftp', name: 'SFTP', category: 'file', modes: ['polling'] },
  { id: 'rest', name: 'REST API', category: 'api', modes: ['history'] },
  { id: 'oianalytics', name: 'OIAnalytics®', category: 'api', modes: ['history'] }
];

export const NORTH_CONNECTORS = [
  { id: 'oianalytics', name: 'OIAnalytics®', category: 'api' },
  { id: 'rest', name: 'REST API', category: 'api' },
  { id: 'opcua', name: 'OPC UA®', category: 'iot' },
  { id: 'modbus', name: 'Modbus', category: 'iot' },
  { id: 'mqtt', name: 'MQTT', category: 'iot' },
  { id: 'mssql', name: 'Microsoft SQL Server™', category: 'database' },
  { id: 'mysql', name: 'MySQL® / MariaDB™', category: 'database' },
  { id: 'postgresql', name: 'PostgreSQL', category: 'database' },
  { id: 'oracle', name: 'Oracle Database™', category: 'database' },
  { id: 'sqlite', name: 'SQLite™', category: 'database' },
  { id: 'influxdb', name: 'InfluxDB', category: 'database' },
  { id: 'azure-data-explorer', name: 'Azure Data Explorer™', category: 'database' },
  { id: 'aws-s3', name: 'Amazon S3™', category: 'file' },
  { id: 'azure-blob', name: 'Azure Blob Storage™', category: 'file' },
  { id: 'file-writer', name: 'File writer', category: 'file' },
  { id: 'ftp', name: 'FTP / FTPS', category: 'file' },
  { id: 'sftp', name: 'SFTP', category: 'file' },
  { id: 'console', name: 'Console', category: 'debug' }
];
