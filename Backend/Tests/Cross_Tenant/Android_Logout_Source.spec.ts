import { readFileSync } from 'fs';
import { resolve } from 'path';

const androidRoot = resolve(__dirname, '../../../Android_App');
const nonCode = /"""[\s\S]*?"""|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g;

function matchingDelimiter(code: string, start: number, open: string, close: string): number {
  let depth = 0;
  for (let position = start; position < code.length; position++) {
    if (code[position] === open) depth++;
    if (code[position] === close) {
      depth--;
      if (depth === 0) return position;
    }
  }
  throw new Error('Could not find the end of the Kotlin signOut declaration');
}

function readSignOut(path: string) {
  const code = readFileSync(resolve(androidRoot, path), 'utf8').replace(nonCode, ' ');
  const declaration = /\bfun\s+signOut\s*\(/.exec(code);
  if (!declaration) throw new Error('Could not find the Kotlin signOut declaration');
  const parametersStart = declaration.index + declaration[0].length - 1;
  const parametersEnd = matchingDelimiter(code, parametersStart, '(', ')');
  const bodyStart = code.indexOf('{', parametersEnd + 1);
  if (bodyStart === -1 || /\b(?:fun|val|var|class)\b/.test(code.slice(parametersEnd + 1, bodyStart))) {
    throw new Error('Could not find the Kotlin signOut body');
  }
  const bodyEnd = matchingDelimiter(code, bodyStart, '{', '}');
  return {
    code,
    parameters: code.slice(parametersStart + 1, parametersEnd),
    body: code.slice(parametersEnd + 1, bodyEnd + 1),
  };
}

describe('Android logout source contract', () => {
  it('retains the station binding while clearing the local session', () => {
    const { body } = readSignOut('Core_Security/src/main/java/com/carservices/core/security/Session_Store.kt');
    const sessionKeys = ['ACCESS', 'DISPLAY_NAME', 'REFRESH'];
    const retainedKeys = ['STATION_CODE', 'STATION_NAME', 'DEVICE_ID', 'LANGUAGE'];
    const removed = Array.from(body.matchAll(/\bremove\s*\(\s*(\w+)\s*\)/g), (match) => match[1]);
    const assigned = [
      ...body.matchAll(/\[\s*(\w+)\s*\]\s*=(?!=)/g),
      ...body.matchAll(/\bset\s*\(\s*(\w+)\s*,/g),
    ].map((match) => match[1]);

    expect(body).toMatch(/\.\s*edit\b/);
    expect(removed).toEqual(expect.arrayContaining(sessionKeys));
    expect(removed.filter((key) => retainedKeys.includes(key))).toEqual([]);
    expect(assigned.filter((key) => retainedKeys.includes(key) || sessionKeys.includes(key))).toEqual([]);
    expect(body).not.toMatch(/\b(?:clear|unbind|destroyKey)\s*\(/);
  });

  it('delegates the Home sign-out action to the local session store', () => {
    const { code, parameters, body } = readSignOut(
      'Feature_Home/src/main/java/com/carservices/feature/home/Home_View_Model.kt',
    );
    const sessionStore = /\b(\w+)\s*:\s*SessionStore\b/.exec(code)?.[1];
    const callback = /\b(\w+)\s*:\s*\(\s*\)\s*->\s*Unit\b/.exec(parameters)?.[1];
    if (!sessionStore || !callback) throw new Error('Home signOut needs a local session store and completion callback');

    const generation = new RegExp(
      `\\bval\\s+(\\w+)\\s*=\\s*${sessionStore}\\s*\\.\\s*current\\s*\\(\\s*\\)\\s*\\.\\s*generation`,
    ).exec(body)?.[1];
    if (!generation) throw new Error('Home signOut needs to capture the session generation');

    const remotePosition = body.search(
      new RegExp(`\\.\\s*logout\\s*\\(\\s*AuthRequestSession\\s*\\(\\s*${generation}\\s*\\)`),
    );
    const signOutPosition = body.search(
      new RegExp(`\\b${sessionStore}\\s*\\.\\s*signOut\\s*\\(\\s*${generation}\\s*\\)`),
    );
    const callbackPosition = body.search(new RegExp('\\b' + callback + '\\s*(?:\\.\\s*invoke\\s*)?\\(\\s*\\)'));
    expect(remotePosition).toBeGreaterThanOrEqual(0);
    expect(signOutPosition).toBeGreaterThan(remotePosition);
    expect(callbackPosition).toBeGreaterThan(signOutPosition);
  });
});
