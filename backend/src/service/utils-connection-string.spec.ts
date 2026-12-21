import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { SouthMongoDBSettings, SouthODBCSettings, SouthOLEDBSettings } from '../../shared/model/connector/south-settings.model';
import {
  getMongoDBWeakeningOptions,
  getODBCWeakeningOptions,
  parseConnectionStringOptions,
  southConnectionStringWeakensTls
} from '../../shared/model/domain/connection-string-tls.model';

describe('Connection string TLS checks', () => {
  describe('parseConnectionStringOptions', () => {
    it('should parse key=value pairs, trimming keys and values', () => {
      assert.deepStrictEqual(parseConnectionStringOptions(' Driver = SQL Server ; Server=host,1433;Database=db;'), [
        { key: 'Driver', value: 'SQL Server' },
        { key: 'Server', value: 'host,1433' },
        { key: 'Database', value: 'db' }
      ]);
    });

    it('should parse values in braces, with escaped closing braces', () => {
      assert.deepStrictEqual(parseConnectionStringOptions('Driver={ODBC Driver 18 for SQL Server};PWD={a;b}}c};Encrypt=no'), [
        { key: 'Driver', value: 'ODBC Driver 18 for SQL Server' },
        { key: 'PWD', value: 'a;b}c' },
        { key: 'Encrypt', value: 'no' }
      ]);
    });

    it('should parse values in quotes, with doubled quotes', () => {
      assert.deepStrictEqual(
        parseConnectionStringOptions(`Provider=MSOLEDBSQL;Password="a;""b";Extended Properties='Trust Server Certificate=True';x=1`),
        [
          { key: 'Provider', value: 'MSOLEDBSQL' },
          { key: 'Password', value: 'a;"b' },
          { key: 'Extended Properties', value: 'Trust Server Certificate=True' },
          { key: 'x', value: '1' }
        ]
      );
    });

    it('should skip the entries without value and an unterminated value', () => {
      assert.deepStrictEqual(parseConnectionStringOptions('DSN;;Server=host;Uid'), [{ key: 'Server', value: 'host' }]);
      assert.deepStrictEqual(parseConnectionStringOptions('PWD={abc'), [{ key: 'PWD', value: '{abc' }]);
      // a quote never closed does not enclose the value (ODBC does not enclose values in quotes)
      assert.deepStrictEqual(parseConnectionStringOptions(`PWD='secret;Encrypt=no`), [
        { key: 'PWD', value: "'secret" },
        { key: 'Encrypt', value: 'no' }
      ]);
      assert.deepStrictEqual(parseConnectionStringOptions('=value;Server=host'), [{ key: 'Server', value: 'host' }]);
      assert.deepStrictEqual(parseConnectionStringOptions(''), []);
      assert.deepStrictEqual(parseConnectionStringOptions(null), []);
      assert.deepStrictEqual(parseConnectionStringOptions(undefined), []);
    });
  });

  describe('getODBCWeakeningOptions', () => {
    const weakened: Array<[string, Array<string>]> = [
      // SQL Server, ODBC Driver 17/18
      [
        'Driver={ODBC Driver 18 for SQL Server};Server=tcp:sql,1433;Database=db;Uid=oibus;TrustServerCertificate=yes;',
        ['TrustServerCertificate=yes']
      ],
      ['Driver={ODBC Driver 18 for SQL Server};Server=sql;Encrypt=no;', ['Encrypt=no']],
      ['Driver={ODBC Driver 18 for SQL Server};Server=sql;Encrypt=Optional;', ['Encrypt=Optional']],
      ['Driver={ODBC Driver 17 for SQL Server};Server=sql;Encrypt=yes;TrustServerCertificate=YES', ['TrustServerCertificate=YES']],
      [`Driver={ODBC Driver 18 for SQL Server};PWD='secret;TrustServerCertificate=yes`, ['TrustServerCertificate=yes']],
      ['driver={sql server};server=sql;encrypt=false;trustservercertificate=true', ['encrypt=false', 'trustservercertificate=true']],
      ['Driver={ODBC Driver 18 for SQL Server};Server=sql;Encrypt=0;TrustServerCertificate=1', ['Encrypt=0', 'TrustServerCertificate=1']],
      // SQL Server, OLE DB driver (MSOLEDBSQL)
      [
        'Provider=MSOLEDBSQL19;Data Source=sql;Initial Catalog=db;Use Encryption for Data=Optional;Trust Server Certificate=True',
        ['Use Encryption for Data=Optional', 'Trust Server Certificate=True']
      ],
      ['Provider=MSOLEDBSQL;Data Source=sql;Use Encryption for Data=False', ['Use Encryption for Data=False']],
      ['Provider=SQLOLEDB;Data Source=sql;Encrypt=no;TrustServerCertificate="yes"', ['Encrypt=no', 'TrustServerCertificate=yes']],
      // PostgreSQL (psqlODBC)
      ['Driver={PostgreSQL Unicode};Server=pg;Port=5432;Database=db;Uid=oibus;SSLmode=disable;', ['SSLmode=disable']],
      ['Driver={PostgreSQL ANSI};Server=pg;sslmode=allow', ['sslmode=allow']],
      ['Driver={PostgreSQL Unicode(x64)};Server=pg;SSLMode=Prefer', ['SSLMode=Prefer']],
      ['Provider=PostgreSQL OLE DB Provider;Data Source=pg;SSL Mode=Disable', ['SSL Mode=Disable']],
      // encrypted, without validating the certificate of the server
      ['Driver={PostgreSQL Unicode};Server=pg;sslmode=require;', ['sslmode=require']],
      ['Driver={PostgreSQL Unicode};Server=pg;SSLMode=Require;sslrootcert=C:\\certs\\root.crt', ['SSLMode=Require']],
      // MySQL Connector/ODBC
      ['Driver={MySQL ODBC 8.0 Unicode Driver};Server=mysql;Database=db;SSLMODE=DISABLED;', ['SSLMODE=DISABLED']],
      ['Driver={MySQL ODBC 9.0 ANSI Driver};Server=mysql;ssl-mode=PREFERRED', ['ssl-mode=PREFERRED']],
      ['Driver={MySQL ODBC 8.0 Unicode Driver};Server=mysql;SSL_MODE=preferred', ['SSL_MODE=preferred']],
      ['Driver={MySQL ODBC 8.0 Unicode Driver};Server=mysql;SSLMODE=REQUIRED', ['SSLMODE=REQUIRED']],
      // Simba drivers
      [
        'Driver=Simba Spark ODBC Driver;Host=dbc.cloud.databricks.com;Port=443;SSL=1;AllowSelfSignedServerCert=1;AllowHostNameCNMismatch=1',
        ['AllowSelfSignedServerCert=1', 'AllowHostNameCNMismatch=1']
      ],
      ['Driver=Cloudera ODBC Driver for Impala;Host=impala;SSL=1;CAIssuedCertNamesMismatch=1', ['CAIssuedCertNamesMismatch=1']],
      // Snowflake
      ['Driver=SnowflakeDSIIDriver;Server=account.snowflakecomputing.com;insecure_mode=true', ['insecure_mode=true']],
      // Oracle, Easy Connect Plus or connect descriptor
      ['Driver={Oracle in instantclient_21_9};DBQ=tcps://ora:2484/svc?ssl_server_dn_match=false;Uid=oibus', ['SSL_SERVER_DN_MATCH=false']],
      [
        'Provider=OraOLEDB.Oracle;Data Source=(DESCRIPTION=(ADDRESS=(PROTOCOL=TCPS)(HOST=ora)(PORT=2484))(SECURITY=(SSL_SERVER_DN_MATCH=NO)));User Id=oibus',
        ['SSL_SERVER_DN_MATCH=NO']
      ]
    ];
    for (const [connectionString, options] of weakened) {
      it(`should find ${options.join(', ')} in ${connectionString}`, () => {
        assert.deepStrictEqual(getODBCWeakeningOptions(connectionString), options);
      });
    }

    const secure = [
      'Driver={ODBC Driver 18 for SQL Server};Server=tcp:sql,1433;Database=db;Uid=oibus;Encrypt=yes;TrustServerCertificate=no;',
      'Driver={ODBC Driver 18 for SQL Server};Server=sql;Encrypt=strict;',
      'Driver={ODBC Driver 18 for SQL Server};Server=sql;Encrypt=Mandatory',
      'Provider=MSOLEDBSQL19;Data Source=sql;Use Encryption for Data=Mandatory;Trust Server Certificate=False',
      'Driver={PostgreSQL Unicode};Server=pg;SSLmode=verify-full;',
      'Driver={PostgreSQL Unicode};Server=pg;sslmode=verify-ca;',
      'Driver={MySQL ODBC 8.0 Unicode Driver};Server=mysql;SSL-MODE=VERIFY_IDENTITY',
      'Driver={MySQL ODBC 8.0 Unicode Driver};Server=mysql;SSL-MODE=VERIFY_CA',
      'Driver=Simba Spark ODBC Driver;Host=dbc;SSL=1;AllowSelfSignedServerCert=0',
      'Driver={Oracle in instantclient_21_9};DBQ=tcps://ora:2484/svc?ssl_server_dn_match=true',
      // only as a parameter of its own
      'Provider=OraOLEDB.Oracle;Data Source=ora;Description=my_ssl_server_dn_match=no',
      // a password or another value containing a weakening option is not one
      'Driver={ODBC Driver 18 for SQL Server};Server=sql;PWD={TrustServerCertificate=yes};Encrypt=yes',
      'Provider=MSOLEDBSQL;Data Source=sql;Password="Encrypt=no;"',
      'Driver={ODBC Driver 18 for SQL Server};Server=sql;MyEncrypt=no;TrustServerCertificateX=yes',
      // no TLS option at all: not checked
      'DSN=MyDataSource',
      'Driver={SQL Server};Server=sql;Database=db;Trusted_Connection=yes',
      'Provider=Microsoft.ACE.OLEDB.12.0;Data Source=C:\\data\\file.accdb;',
      '',
      null,
      undefined
    ];
    for (const connectionString of secure) {
      it(`should find nothing in ${connectionString}`, () => {
        assert.deepStrictEqual(getODBCWeakeningOptions(connectionString), []);
      });
    }
  });

  describe('getMongoDBWeakeningOptions', () => {
    const weakened: Array<[string, Array<string>]> = [
      ['mongodb://host:27017/db?tls=true&tlsAllowInvalidCertificates=true', ['tlsAllowInvalidCertificates=true']],
      ['mongodb://host1,host2/db?replicaSet=rs0&tls=true&tlsAllowInvalidHostnames=true', ['tlsAllowInvalidHostnames=true']],
      ['mongodb+srv://user:pass@cluster0.example.net/db?retryWrites=true&tlsInsecure=true', ['tlsInsecure=true']],
      ['mongodb+srv://cluster0.example.net/?tls=false', ['tls=false']],
      ['mongodb://host/?ssl=false&authSource=admin', ['ssl=false']],
      [
        'mongodb://host/?TLSALLOWINVALIDCERTIFICATES=TRUE&tlsallowinvalidhostnames=true',
        ['TLSALLOWINVALIDCERTIFICATES=TRUE', 'tlsallowinvalidhostnames=true']
      ],
      ['mongodb://host/?tls=true&tls%41llowInvalidCertificates=true', ['tlsAllowInvalidCertificates=true']],
      ['mongodb://host/?tls=true&tlsInsecure=%74rue', ['tlsInsecure=true']]
    ];
    for (const [connectionString, options] of weakened) {
      it(`should find ${options.join(', ')} in ${connectionString}`, () => {
        assert.deepStrictEqual(getMongoDBWeakeningOptions(connectionString), options);
      });
    }

    const secure = [
      'mongodb://host1:27017,host2:27017,host3:27017/database?replicaSet=rs0&authSource=admin',
      'mongodb://host/?tls=true',
      'mongodb://host/?tls=true&tlsAllowInvalidCertificates=false&tlsAllowInvalidHostnames=false&tlsInsecure=false',
      'mongodb+srv://cluster0.example.net/db?retryWrites=true&w=majority',
      'mongodb://host/?ssl=true&tlsCAFile=/etc/ssl/ca.pem',
      'mongodb://host/?appName=tlsInsecure%3Dtrue',
      'mongodb://host/?tls',
      'mongodb://host/?%E0%A4%A=true',
      'mongodb://host:27017',
      '',
      null,
      undefined
    ];
    for (const connectionString of secure) {
      it(`should find nothing in ${connectionString}`, () => {
        assert.deepStrictEqual(getMongoDBWeakeningOptions(connectionString), []);
      });
    }
  });

  describe('southConnectionStringWeakensTls', () => {
    it('should check the connection string of the MongoDB, ODBC and OLE DB connectors only', () => {
      const mongodb: SouthMongoDBSettings = {
        connectionString: 'mongodb://host/?tlsInsecure=true',
        connectionTimeout: 1000,
        username: null,
        password: null
      };
      const odbc: SouthODBCSettings = {
        connectionString: 'Driver={ODBC Driver 18 for SQL Server};TrustServerCertificate=yes',
        connectionTimeout: 1000,
        password: null,
        maxParallelRun: 1
      };
      const oledb: SouthOLEDBSettings = {
        connectionString: 'Provider=MSOLEDBSQL;Use Encryption for Data=Optional',
        connectionTimeout: 1000,
        retryInterval: 1000,
        requestTimeout: 1000,
        password: null,
        maxParallelRun: 1
      };

      assert.deepStrictEqual(southConnectionStringWeakensTls('mongodb', mongodb), ['tlsInsecure=true']);
      assert.deepStrictEqual(southConnectionStringWeakensTls('odbc', odbc), ['TrustServerCertificate=yes']);
      assert.deepStrictEqual(southConnectionStringWeakensTls('oledb', oledb), ['Use Encryption for Data=Optional']);
      // the MongoDB syntax is not the ODBC one
      assert.deepStrictEqual(southConnectionStringWeakensTls('mongodb', { ...mongodb, connectionString: odbc.connectionString }), []);
      assert.deepStrictEqual(southConnectionStringWeakensTls('mssql', odbc), []);
      assert.deepStrictEqual(southConnectionStringWeakensTls('odbc', null), []);
      assert.deepStrictEqual(southConnectionStringWeakensTls('mongodb', undefined), []);
    });
  });
});
