import { describe, expect, it } from 'vitest';
import { compile, sql } from './sql.js';

describe('sql', () => {
  it('turns every value into a bind parameter', () => {
    const name = "Robert'); DROP TABLE employees;--";
    expect(compile(sql`SELECT * FROM employees WHERE name = ${name} AND age > ${30}`)).toEqual({
      text: 'SELECT * FROM employees WHERE name = $1 AND age > $2',
      values: [name, 30],
    });
  });

  it('numbers parameters across nested fragments', () => {
    const filter = sql`status = ${'active'}`;
    expect(compile(sql`SELECT 1 WHERE a = ${1} AND ${filter} AND b = ${2}`)).toEqual({
      text: 'SELECT 1 WHERE a = $1 AND status = $2 AND b = $3',
      values: [1, 'active', 2],
    });
  });

  it('joins fragments', () => {
    const where = sql.join([sql`a = ${1}`, sql`b = ${2}`, sql`c = ${3}`], sql` AND `);
    expect(compile(sql`SELECT 1 WHERE ${where}`)).toEqual({
      text: 'SELECT 1 WHERE a = $1 AND b = $2 AND c = $3',
      values: [1, 2, 3],
    });
    expect(() => sql.join([])).toThrow();
  });

  it('quotes safe identifiers and rejects unsafe ones', () => {
    expect(compile(sql`SELECT ${sql.identifier('first_name')} FROM t`).text).toBe(
      'SELECT "first_name" FROM t',
    );
    for (const bad of ['Name', 'a"b', 'a;b', '1abc', '', 'a b']) {
      expect(() => sql.identifier(bad)).toThrow();
    }
  });
});
