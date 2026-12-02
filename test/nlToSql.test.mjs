import test from 'node:test';
import assert from 'node:assert';
import { convertNaturalLanguageToSql } from '../client/src/nlToSql.ts';

const SCHEMA = [
  {
    schema: 'dbo',
    name: 'Customers',
    type: 'TABLE',
    columns: [
      { name: 'id', dataType: 'int', isNullable: false },
      { name: 'company_code', dataType: 'nvarchar', isNullable: false },
      { name: 'company_name', dataType: 'nvarchar', isNullable: false },
      { name: 'city_id', dataType: 'int', isNullable: true },
      { name: 'is_active', dataType: 'bit', isNullable: false },
    ],
  },
];

test('nlToSql: converts "i want company list from Customers table where name starts with acme"', () => {
  const res = convertNaturalLanguageToSql(
    'i want company list from Customers table where name starts with acme',
    SCHEMA
  );
  assert.ok(res);
  assert.match(res.sql, /SELECT TOP 100 \[company_code\], \[company_name\]/);
  assert.match(res.sql, /FROM \[dbo\]\.\[Customers\]/);
  assert.match(res.sql, /WHERE \[company_name\] LIKE N'acme%'/);
});

test('nlToSql: handles top N, distinct, numeric comparisons, and sort', () => {
  const res = convertNaturalLanguageToSql(
    'get top 20 distinct rows from Customers where city_id >= 2 and is_active = 1 order by company_name desc',
    SCHEMA
  );
  assert.ok(res);
  assert.match(res.sql, /SELECT DISTINCT TOP 20 \*/);
  assert.match(res.sql, /\[city_id\] >= 2/);
  assert.match(res.sql, /AND \[is_active\] = 1/);
  assert.match(res.sql, /ORDER BY \[company_name\] DESC;$/);
});

test('nlToSql: handles row count queries', () => {
  const res = convertNaturalLanguageToSql('how many rows in Customers where city_id is not null', SCHEMA);
  assert.ok(res);
  assert.match(res.sql, /^SELECT COUNT\(\*\) AS TotalCount/);
  assert.match(res.sql, /WHERE \[city_id\] IS NOT NULL;$/);
});

test('nlToSql: handles "which <multi word col> starts with ... from <table> table" at end', () => {
  const res = convertNaturalLanguageToSql(
    'i want all the companies here which company name starts with acme from Customers table',
    SCHEMA
  );
  assert.ok(res);
  assert.match(res.sql, /^SELECT TOP 100 \*/);
  assert.match(res.sql, /FROM \[dbo\]\.\[Customers\]/);
  assert.match(res.sql, /WHERE \[company_name\] LIKE N'acme%'/);
});
