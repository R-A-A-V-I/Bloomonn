/**
 * Tagged-template SQL builder. Every interpolated value becomes a bind parameter. The only way to
 * put text into a statement is `sql.identifier`, which accepts lowercase snake_case names only.
 */
const FRAGMENT = Symbol('SqlFragment');

export interface SqlFragment {
  readonly [FRAGMENT]: true;
  readonly strings: readonly string[];
  readonly values: readonly unknown[];
}

export interface CompiledQuery {
  readonly text: string;
  readonly values: unknown[];
}

function isFragment(value: unknown): value is SqlFragment {
  return typeof value === 'object' && value !== null && FRAGMENT in value;
}

function fragment(strings: readonly string[], values: readonly unknown[]): SqlFragment {
  return { [FRAGMENT]: true, strings, values };
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

export function sql(strings: TemplateStringsArray, ...values: unknown[]): SqlFragment {
  return fragment([...strings], values);
}

/** A table or column name, quoted. Throws on anything but lowercase snake_case. */
sql.identifier = (name: string): SqlFragment => {
  if (!IDENTIFIER.test(name)) {
    throw new Error(`Unsafe SQL identifier: ${JSON.stringify(name)}`);
  }
  return fragment([`"${name}"`], []);
};

/** Joins fragments with a separator, for dynamic column lists or WHERE clauses. */
sql.join = (parts: readonly SqlFragment[], separator: SqlFragment = sql`, `): SqlFragment => {
  if (parts.length === 0) {
    throw new Error('sql.join needs at least one fragment');
  }
  const values: unknown[] = [];
  parts.forEach((part, index) => {
    if (index > 0) values.push(separator);
    values.push(part);
  });
  return fragment(new Array<string>(values.length + 1).fill(''), values);
};

/** Compiles a fragment into PostgreSQL text with $1..$n placeholders. */
export function compile(query: SqlFragment): CompiledQuery {
  const values: unknown[] = [];
  const walk = (node: SqlFragment): string => {
    let text = node.strings[0] ?? '';
    node.values.forEach((value, index) => {
      if (isFragment(value)) {
        text += walk(value);
      } else {
        values.push(value);
        text += `$${values.length}`;
      }
      text += node.strings[index + 1] ?? '';
    });
    return text;
  };
  return { text: walk(query), values };
}
