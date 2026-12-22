import path from 'node:path';

/** The servers of `docker-compose.yml`: their addresses and accounts, for the connectors and for the clients of the tests */
export const COMPOSE_FILE = path.resolve(__dirname, '../docker-compose.yml');

const HOST = '127.0.0.1';
const USERNAME = 'oibus';
const PASSWORD = 'pass';

export const POSTGRESQL = { host: HOST, port: 25432, database: 'oibus', username: USERNAME, password: PASSWORD };
export const MQTT = { url: `mqtt://${HOST}:21883`, username: USERNAME, password: PASSWORD };
export const MODBUS = { host: HOST, port: 25020 };
export const OPCUA = { url: 'opc.tcp://localhost:25000/', username: USERNAME, password: PASSWORD };
/** The only folder the account can write in */
export const SFTP = { host: HOST, port: 25022, username: USERNAME, password: PASSWORD, folder: '/upload' };
