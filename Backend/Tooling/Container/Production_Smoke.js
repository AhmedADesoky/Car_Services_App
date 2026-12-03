const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

async function smoke() {
  const expectedVersion = process.argv[2];
  assert.match(expectedVersion ?? '', /^22\.\d+\.\d+$/, 'Expected an exact Node 22 version');
  assert.equal(process.version, `v${expectedVersion}`);
  assert.equal(process.getuid(), 1000);
  assert.equal(process.getgid(), 1000);
  assert.equal(process.env.NODE_ENV, 'production');

  for (const entrypoint of ['dist/Main.js', 'dist/Platform/Platform_Main.js']) {
    execFileSync(process.execPath, ['--check', entrypoint], { stdio: 'inherit' });
  }

  for (const devDependency of ['jest', 'ts-node', 'eslint']) {
    assert.throws(() => require.resolve(devDependency), { code: 'MODULE_NOT_FOUND' });
  }

  const argon2 = require('argon2');
  const sample = 'production smoke fixture';
  const digest = await argon2.hash(sample);
  assert.equal(await argon2.verify(digest, sample), true);
  console.log(`Production smoke passed on ${process.version}, uid=${process.getuid()}, gid=${process.getgid()}`);
}

smoke().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
