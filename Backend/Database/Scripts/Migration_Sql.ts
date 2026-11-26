const TRANSACTION_COMMANDS = new Set(['ABORT', 'BEGIN', 'COMMIT', 'END', 'RELEASE', 'ROLLBACK', 'SAVEPOINT', 'START']);
const IDENTIFIER = /[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_$\u0080-\uFFFF]*/y;
const DOLLAR_DELIMITER = /\$(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF]*)?\$/y;

function skipComment(sql: string, start: number): number {
  let depth = 1;
  let position = start + 2;
  while (position < sql.length) {
    if (sql.startsWith('/*', position)) {
      depth++;
      position += 2;
    } else if (sql.startsWith('*/', position)) {
      depth--;
      position += 2;
      if (depth === 0) return position;
    } else {
      position++;
    }
  }
  throw new Error('Unterminated SQL comment');
}

function skipQuoted(sql: string, start: number, escapeString = false): number {
  const quote = sql[start];
  let position = start + 1;
  while (position < sql.length) {
    if (sql[position] === quote) {
      if (sql[position + 1] !== quote) return position + 1;
      position += 2;
    } else if (quote === "'" && sql[position] === '\\') {
      if (!escapeString) throw new Error('Use explicit E strings or dollar quotes for backslash escapes');
      position += 2;
    } else {
      position++;
    }
  }
  throw new Error('Unterminated SQL quote');
}

/** Accept SQL that can be executed inside the migration runner's own transaction. */
export function assertTransactionalSql(sql: string): void {
  if (sql.includes('\0')) throw new Error('SQL cannot contain a null byte');

  const head: string[] = [];
  let previousWord = '';
  let position = 0;

  function readToken(word: string): void {
    if (previousWord === 'BEGIN' && word === 'ATOMIC') {
      throw new Error('Use a quoted function body instead of a SQL BEGIN ATOMIC body');
    }
    previousWord = word;
    if (head.length >= 3) return;
    head.push(word);
    const [first, second, third] = head;
    if (TRANSACTION_COMMANDS.has(first)
      || (first === 'PREPARE' && second === 'TRANSACTION')
      || (first === 'SET' && (second === 'TRANSACTION'
        || ((second === 'SESSION' || second === 'LOCAL')
          && (third === 'TRANSACTION' || third === 'CHARACTERISTICS'))))) {
      throw new Error('Transaction control is not allowed in migrations');
    }
  }

  while (position < sql.length) {
    const character = sql[position];
    if (/[\t\n\v\f\r ]/.test(character)) {
      position++;
      continue;
    }
    if (sql.startsWith('--', position)) {
      while (position < sql.length && sql[position] !== '\n' && sql[position] !== '\r') position++;
      continue;
    }
    if (sql.startsWith('/*', position)) {
      position = skipComment(sql, position);
      continue;
    }
    if (character === ';') {
      head.length = 0;
      previousWord = '';
      position++;
      continue;
    }
    if (character === "'" || character === '"') {
      readToken('');
      position = skipQuoted(sql, position);
      continue;
    }
    if (character === '$') {
      DOLLAR_DELIMITER.lastIndex = position;
      const delimiter = DOLLAR_DELIMITER.exec(sql)?.[0];
      if (delimiter) {
        readToken('');
        const end = sql.indexOf(delimiter, position + delimiter.length);
        if (end === -1) throw new Error('Unterminated dollar quote');
        position = end + delimiter.length;
        continue;
      }
    }
    IDENTIFIER.lastIndex = position;
    const identifier = IDENTIFIER.exec(sql)?.[0];
    if (identifier) {
      position += identifier.length;
      const word = identifier.toUpperCase();
      if (word === 'E' && sql[position] === "'") {
        readToken('');
        position = skipQuoted(sql, position, true);
      } else {
        if (word === 'U' && sql[position] === '&' && (sql[position + 1] === "'" || sql[position + 1] === '"')) {
          throw new Error('Unicode SQL escape prefixes are not supported in migrations');
        }
        readToken(word);
      }
      continue;
    }
    if (character === '\\') throw new Error('Unsupported SQL character');
    readToken('');
    position++;
  }
}
